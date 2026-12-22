import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { NotFoundError, StorageError } from "../errors/storageErrors.ts";
import type {
  ConnectionStatus,
  DownloadFileResult,
  FileMetadata,
  ReplaceFileInput,
  StorageProvider,
  UploadFileInput,
} from "../types/storage.ts";

/**
 * Local disk implementation of StorageProvider for development and testing.
 *
 * Stores file bytes under `<storageDir>/<storagePath>` and tracks metadata in
 * `<storageDir>/.metadata.json` so lookups by providerFileId behave just like
 * a real cloud API (OneDrive / Dropbox / S3).
 */
export class LocalMockAdapter implements StorageProvider {
  public readonly name = "mock";
  private readonly rootDir: string;
  private readonly indexPath: string;

  constructor(storageDir: string) {
    this.rootDir = path.resolve(storageDir);
    this.indexPath = path.join(this.rootDir, ".metadata.json");
  }

  private async ensureReady(): Promise<void> {
    await mkdir(this.rootDir, { recursive: true });
  }

  private async readIndex(): Promise<Record<string, FileMetadata>> {
    await this.ensureReady();
    try {
      const raw = await readFile(this.indexPath, "utf-8");
      return JSON.parse(raw) as Record<string, FileMetadata>;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return {};
      }
      throw new StorageError("Failed to read mock storage metadata index.");
    }
  }

  private async writeIndex(index: Record<string, FileMetadata>): Promise<void> {
    await this.ensureReady();
    await writeFile(this.indexPath, JSON.stringify(index, null, 2), "utf-8");
  }

  /** Strips unsafe path segments so nothing can escape rootDir. */
  private sanitizeSegment(input: string): string {
    return path.basename(input).replace(/[^a-zA-Z0-9._-]/g, "_");
  }

  private resolveSafePath(storagePath: string): string {
    const resolved = path.resolve(this.rootDir, storagePath);
    if (!resolved.startsWith(this.rootDir + path.sep)) {
      throw new StorageError("Invalid storage path outside root directory.");
    }
    return resolved;
  }

  async uploadFile(input: UploadFileInput): Promise<FileMetadata> {
    await this.ensureReady();

    const providerFileId = randomUUID();
    const safeFileName = this.sanitizeSegment(input.fileName);
    const storedName = `${providerFileId}_${safeFileName}`;
    const safeFolder = input.folder
      ? input.folder
          .split(/[/\\]+/)
          .filter(Boolean)
          .map((seg) => this.sanitizeSegment(seg))
          .join("/")
      : "";

    const storagePath = safeFolder ? `${safeFolder}/${storedName}` : storedName;
    const diskPath = this.resolveSafePath(storagePath);

    await mkdir(path.dirname(diskPath), { recursive: true });
    await writeFile(diskPath, input.content);

    const metadata: FileMetadata = {
      providerFileId,
      storagePath,
      fileName: safeFileName,
      size: input.content.byteLength,
      mimeType: input.mimeType,
      updatedAt: new Date().toISOString(),
      provider: this.name,
    };

    const index = await this.readIndex();
    index[providerFileId] = metadata;
    await this.writeIndex(index);

    return metadata;
  }

  async getFileMetadata(providerFileId: string): Promise<FileMetadata> {
    const index = await this.readIndex();
    const metadata = index[providerFileId];
    if (!metadata) {
      throw new NotFoundError(`File not found: ${providerFileId}`);
    }
    return { ...metadata };
  }

  async downloadFile(providerFileId: string): Promise<DownloadFileResult> {
    const metadata = await this.getFileMetadata(providerFileId);
    const diskPath = this.resolveSafePath(metadata.storagePath);

    try {
      const content = await readFile(diskPath);
      return { content, metadata };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        throw new NotFoundError(`Stored bytes missing for file: ${providerFileId}`);
      }
      throw new StorageError(`Failed to read file bytes: ${providerFileId}`);
    }
  }

  async replaceFile(input: ReplaceFileInput): Promise<FileMetadata> {
    const index = await this.readIndex();
    const existing = index[input.providerFileId];
    if (!existing) {
      throw new NotFoundError(`Cannot replace missing file: ${input.providerFileId}`);
    }

    const diskPath = this.resolveSafePath(existing.storagePath);
    await mkdir(path.dirname(diskPath), { recursive: true });
    await writeFile(diskPath, input.content);

    const updated: FileMetadata = {
      ...existing,
      fileName: input.fileName
        ? this.sanitizeSegment(input.fileName)
        : existing.fileName,
      size: input.content.byteLength,
      mimeType: input.mimeType,
      updatedAt: new Date().toISOString(),
    };

    index[input.providerFileId] = updated;
    await this.writeIndex(index);

    return { ...updated };
  }

  async deleteFile(providerFileId: string): Promise<void> {
    const index = await this.readIndex();
    const existing = index[providerFileId];
    if (!existing) {
      throw new NotFoundError(`Cannot delete missing file: ${providerFileId}`);
    }

    const diskPath = this.resolveSafePath(existing.storagePath);
    await rm(diskPath, { force: true });

    delete index[providerFileId];
    await this.writeIndex(index);
  }

  async listFiles(folder?: string): Promise<FileMetadata[]> {
    const index = await this.readIndex();
    const all = Object.values(index);
    if (!folder) {
      return all.map((m) => ({ ...m }));
    }

    const prefix =
      folder
        .split(/[/\\]+/)
        .filter(Boolean)
        .map((seg) => this.sanitizeSegment(seg))
        .join("/") + "/";

    return all
      .filter((m) => m.storagePath.startsWith(prefix))
      .map((m) => ({ ...m }));
  }

  async checkConnection(): Promise<ConnectionStatus> {
    await this.ensureReady();
    return {
      ok: true,
      provider: this.name,
      message: `Local mock storage ready at ${this.rootDir}`,
      checkedAt: new Date().toISOString(),
    };
  }
}
