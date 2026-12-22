import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  FileTokenStore,
  TokenManager,
  type TokenStore,
} from "../auth/tokenManager.ts";
import type { OneDriveProviderConfig } from "../config/config.ts";
import {
  AuthError,
  NotFoundError,
  QuotaExceededError,
  StorageError,
} from "../errors/storageErrors.ts";
import type {
  ConnectionStatus,
  DownloadFileResult,
  FileMetadata,
  ReplaceFileInput,
  StorageProvider,
  UploadFileInput,
} from "../types/storage.ts";
import { createOneDriveRefreshFn } from "./onedriveAuth.ts";

const GRAPH_BASE_URL = "https://graph.microsoft.com/v1.0";
// Microsoft Graph requires resumable upload sessions for files larger than 4 MB.
const SIMPLE_UPLOAD_LIMIT_BYTES = 4 * 1024 * 1024;
// Microsoft requires chunk sizes to be multiples of 320 KiB (327,680 bytes).
const UPLOAD_CHUNK_SIZE_BYTES = 327_680 * 10; // ~3.125 MB per chunk

interface GraphDriveItem {
  id: string;
  name: string;
  size?: number;
  lastModifiedDateTime?: string;
  file?: { mimeType?: string };
  folder?: Record<string, unknown>;
  parentReference?: { path?: string };
}

interface GraphListResponse {
  value?: GraphDriveItem[];
}

interface GraphUploadSession {
  uploadUrl?: string;
}

export interface OneDriveAdapterOptions {
  config: OneDriveProviderConfig;
  tokenStore?: TokenStore;
}

/**
 * Microsoft OneDrive implementation of StorageProvider using Graph API v1.0.
 *
 * - Uses the app's isolated App Folder (approot) — never touches the rest of OneDrive.
 * - Uses simple PUT for files <= 4 MB and resumable upload sessions for > 4 MB.
 * - Never generates public sharing links and never logs tokens/auth headers.
 */
export class OneDriveStorageAdapter implements StorageProvider {
  public readonly name = "onedrive";
  private readonly config: OneDriveProviderConfig;
  private readonly tokenManager: TokenManager;

  // Cached approot item ID (fixes personal OneDrive 404 quirks discovered on Day 1).
  private appRootId: string | null = null;

  constructor(options: OneDriveAdapterOptions) {
    this.config = options.config;
    const store =
      options.tokenStore ?? new FileTokenStore(options.config.tokenStorePath);

    this.tokenManager = new TokenManager({
      store,
      refreshFn: createOneDriveRefreshFn(options.config),
    });
  }

  /** Strips unsafe characters and prevents path traversal in folder/file names. */
  private sanitizeSegment(input: string): string {
    return path.basename(input).replace(/[^a-zA-Z0-9._-]/g, "_");
  }

  private encodeGraphPath(relativePath: string): string {
    return relativePath
      .split("/")
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join("/");
  }

  /** Translates Microsoft Graph HTTP status codes into our standardized errors. */
  private async throwMappedError(response: Response, context: string): Promise<never> {
    const status = response.status;
    let graphCode = "";
    try {
      const body = (await response.json()) as { error?: { code?: string } };
      graphCode = body.error?.code ? ` [${body.error.code}]` : "";
    } catch {
      // Ignore non-JSON error bodies.
    }

    if (status === 401) {
      throw new AuthError(`OneDrive unauthorized during ${context}${graphCode}.`, 401);
    }
    if (status === 403) {
      throw new AuthError(`OneDrive access denied during ${context}${graphCode}.`, 403);
    }
    if (status === 404) {
      throw new NotFoundError(`OneDrive item not found during ${context}${graphCode}.`);
    }
    if (status === 429) {
      throw new StorageError(
        `OneDrive rate limit hit during ${context}${graphCode}. Please retry.`,
        "RATE_LIMITED",
        429
      );
    }
    if (status === 507) {
      throw new QuotaExceededError(
        `OneDrive storage quota exceeded during ${context}${graphCode}.`
      );
    }
    throw new StorageError(
      `OneDrive request failed (${status}) during ${context}${graphCode}.`,
      "STORAGE_ERROR",
      status
    );
  }

  /** Executes a Graph API call with automatic silent token refresh + 1x retry on 401. */
  private async graphFetch(
    urlOrPath: string,
    init: RequestInit,
    context: string
  ): Promise<Response> {
    const fullUrl = urlOrPath.startsWith("http")
      ? urlOrPath
      : `${GRAPH_BASE_URL}${urlOrPath}`;

    return this.tokenManager.executeWithAuth(async (accessToken) => {
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${accessToken}`);

      let response: Response;
      try {
        response = await fetch(fullUrl, { ...init, headers });
      } catch {
        throw new StorageError(
          `Network error while calling OneDrive during ${context}.`,
          "NETWORK_ERROR"
        );
      }

      if (!response.ok) {
        await this.throwMappedError(response, context);
      }

      return response;
    });
  }

  /** Resolves and caches the OneDrive App Folder ID (auto-creates it if needed). */
  private async getAppRootId(): Promise<string> {
    if (this.appRootId) {
      return this.appRootId;
    }

    const res = await this.graphFetch(
      `/me/drive/special/${encodeURIComponent(this.config.appFolder)}`,
      { method: "GET" },
      "getAppRoot"
    );
    const data = (await res.json()) as GraphDriveItem;
    if (!data.id) {
      throw new StorageError("OneDrive approot response did not include an item id.");
    }
    this.appRootId = data.id;
    return data.id;
  }

  /** Maps raw Microsoft Graph item JSON to our clean, provider-neutral FileMetadata. */
  private mapDriveItem(item: GraphDriveItem, fallbackPath?: string): FileMetadata {
    const parentPath = item.parentReference?.path ?? "";
    const afterRoot = parentPath.includes(":")
      ? parentPath.split(":").slice(1).join(":").replace(/^\/+/, "")
      : "";
    const storagePath =
      fallbackPath ?? (afterRoot ? `${afterRoot}/${item.name}` : item.name);

    return {
      providerFileId: item.id,
      storagePath,
      fileName: item.name,
      size: item.size ?? 0,
      mimeType: item.file?.mimeType ?? "application/octet-stream",
      updatedAt: item.lastModifiedDateTime ?? new Date().toISOString(),
      provider: this.name,
    };
  }

  /** Uploads a large file (> 4 MB) using Microsoft Graph's resumable upload session. */
  private async uploadViaSession(
    sessionEndpoint: string,
    content: Buffer,
    context: string
  ): Promise<GraphDriveItem> {
    const createRes = await this.graphFetch(
      sessionEndpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          item: { "@microsoft.graph.conflictBehavior": "rename" },
        }),
      },
      `${context}:createSession`
    );

    const session = (await createRes.json()) as GraphUploadSession;
    if (!session.uploadUrl) {
      throw new StorageError("OneDrive did not return an uploadUrl for large file upload.");
    }

    const total = content.byteLength;
    let offset = 0;

    while (offset < total) {
      const end = Math.min(offset + UPLOAD_CHUNK_SIZE_BYTES, total);
      const chunk = content.subarray(offset, end);

      let chunkRes: Response;
      try {
        chunkRes = await fetch(session.uploadUrl, {
          method: "PUT",
          headers: {
            "Content-Length": String(chunk.byteLength),
            "Content-Range": `bytes ${offset}-${end - 1}/${total}`,
          },
          body: new Uint8Array(chunk),
        });
      } catch {
        throw new StorageError(
          `Network error during chunked upload (${context}).`,
          "NETWORK_ERROR"
        );
      }

      if (!chunkRes.ok && chunkRes.status !== 202) {
        await this.throwMappedError(chunkRes, `${context}:chunk`);
      }

      // 200 or 201 means the final chunk succeeded and Graph returned the DriveItem.
      if (chunkRes.status === 200 || chunkRes.status === 201) {
        return (await chunkRes.json()) as GraphDriveItem;
      }

      offset = end;
    }

    throw new StorageError("OneDrive upload session ended without completing.");
  }

  async uploadFile(input: UploadFileInput): Promise<FileMetadata> {
    const rootId = await this.getAppRootId();
    const safeFileName = this.sanitizeSegment(input.fileName);
    const storedName = `${randomUUID()}_${safeFileName}`;
    const safeFolder = input.folder
      ? input.folder
          .split(/[/\\]+/)
          .filter(Boolean)
          .map((seg) => this.sanitizeSegment(seg))
          .join("/")
      : "";

    const relativePath = safeFolder ? `${safeFolder}/${storedName}` : storedName;
    const encodedPath = this.encodeGraphPath(relativePath);

    let item: GraphDriveItem;
    if (input.content.byteLength <= SIMPLE_UPLOAD_LIMIT_BYTES) {
      const res = await this.graphFetch(
        `/me/drive/items/${encodeURIComponent(rootId)}:/${encodedPath}:/content`,
        {
          method: "PUT",
          headers: { "Content-Type": input.mimeType },
          body: new Uint8Array(input.content),
        },
        "uploadFile"
      );
      item = (await res.json()) as GraphDriveItem;
    } else {
      item = await this.uploadViaSession(
        `/me/drive/items/${encodeURIComponent(rootId)}:/${encodedPath}:/createUploadSession`,
        input.content,
        "uploadFile"
      );
    }

    return this.mapDriveItem(item, relativePath);
  }

  async getFileMetadata(providerFileId: string): Promise<FileMetadata> {
    const res = await this.graphFetch(
      `/me/drive/items/${encodeURIComponent(providerFileId)}`,
      { method: "GET" },
      "getFileMetadata"
    );
    const item = (await res.json()) as GraphDriveItem;
    return this.mapDriveItem(item);
  }

  async downloadFile(providerFileId: string): Promise<DownloadFileResult> {
    const metadata = await this.getFileMetadata(providerFileId);
    const res = await this.graphFetch(
      `/me/drive/items/${encodeURIComponent(providerFileId)}/content`,
      { method: "GET" },
      "downloadFile"
    );
    const arrayBuffer = await res.arrayBuffer();
    return {
      content: Buffer.from(arrayBuffer),
      metadata,
    };
  }

  async replaceFile(input: ReplaceFileInput): Promise<FileMetadata> {
    const id = encodeURIComponent(input.providerFileId);

    let item: GraphDriveItem;
    if (input.content.byteLength <= SIMPLE_UPLOAD_LIMIT_BYTES) {
      const res = await this.graphFetch(
        `/me/drive/items/${id}/content`,
        {
          method: "PUT",
          headers: { "Content-Type": input.mimeType },
          body: new Uint8Array(input.content),
        },
        "replaceFile"
      );
      item = (await res.json()) as GraphDriveItem;
    } else {
      item = await this.uploadViaSession(
        `/me/drive/items/${id}/createUploadSession`,
        input.content,
        "replaceFile"
      );
    }

    return this.mapDriveItem(item);
  }

  async deleteFile(providerFileId: string): Promise<void> {
    await this.graphFetch(
      `/me/drive/items/${encodeURIComponent(providerFileId)}`,
      { method: "DELETE" },
      "deleteFile"
    );
  }

  async listFiles(folder?: string): Promise<FileMetadata[]> {
    const rootId = await this.getAppRootId();
    const endpoint = folder
      ? `/me/drive/items/${encodeURIComponent(rootId)}:/${this.encodeGraphPath(
          folder
            .split(/[/\\]+/)
            .filter(Boolean)
            .map((seg) => this.sanitizeSegment(seg))
            .join("/")
        )}:/children`
      : `/me/drive/items/${encodeURIComponent(rootId)}/children`;

    try {
      const res = await this.graphFetch(endpoint, { method: "GET" }, "listFiles");
      const data = (await res.json()) as GraphListResponse;
      const items = data.value ?? [];
      return items
        .filter((item) => !item.folder)
        .map((item) => this.mapDriveItem(item));
    } catch (err) {
      // If a subfolder hasn't been created yet, treat it as empty rather than crashing.
      if (folder && err instanceof NotFoundError) {
        return [];
      }
      throw err;
    }
  }

  async checkConnection(): Promise<ConnectionStatus> {
    const rootId = await this.getAppRootId();
    return {
      ok: true,
      provider: this.name,
      message: `Connected to OneDrive App Folder (id: ${rootId})`,
      checkedAt: new Date().toISOString(),
    };
  }
}
