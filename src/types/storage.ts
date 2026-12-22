/**
 * Provider-neutral data models and contract for cloud-storage-lib.
 *
 * Golden rule: nothing outside a specific adapter (like OneDriveStorageAdapter)
 * should ever see raw Microsoft Graph / Dropbox / S3 JSON shapes.
 */

/** Input required to upload a new file. */
export interface UploadFileInput {
  /** Safe, unique name to store under (e.g. "<uuid>.pdf") to avoid overwrites. */
  fileName: string;
  /** File bytes in memory (keeps server disk clean). */
  content: Buffer;
  /** MIME type, e.g. "application/pdf". */
  mimeType: string;
  /** Optional subfolder inside the app's root folder (e.g. "resumes" or "invoices"). */
  folder?: string;
}

/** Input required to replace an existing file's content. */
export interface ReplaceFileInput {
  /** The provider's unique ID for the existing file. */
  providerFileId: string;
  /** New file bytes. */
  content: Buffer;
  /** MIME type of the replacement file. */
  mimeType: string;
  /** Optional new stored filename. */
  fileName?: string;
}

/** Clean, provider-neutral metadata returned for any stored file. */
export interface FileMetadata {
  /** Unique ID assigned by the storage provider (e.g. OneDrive item id or mock UUID). */
  providerFileId: string;
  /** Logical path inside the app folder (e.g. "resumes/a1b2c3.pdf"). */
  storagePath: string;
  /** Stored filename. */
  fileName: string;
  /** File size in bytes. */
  size: number;
  /** MIME type, e.g. "application/pdf". */
  mimeType: string;
  /** ISO-8601 timestamp of last modification. */
  updatedAt: string;
  /** Which adapter stored this file (e.g. "mock", "onedrive"). */
  provider: string;
}

/** Returned by downloadFile(). */
export interface DownloadFileResult {
  content: Buffer;
  metadata: FileMetadata;
}

/** Returned by checkConnection(). */
export interface ConnectionStatus {
  ok: boolean;
  provider: string;
  message: string;
  checkedAt: string;
}

/**
 * Standard contract that EVERY storage adapter must implement.
 *
 * Because consuming apps only depend on this interface, swapping
 * LocalMockAdapter -> OneDriveStorageAdapter -> DropboxAdapter -> S3Adapter
 * requires zero changes in application business logic.
 */
export interface StorageProvider {
  readonly name: string;

  /** Upload a new file and return its provider-neutral metadata. */
  uploadFile(input: UploadFileInput): Promise<FileMetadata>;

  /** Download a file's bytes + metadata (never returns a public sharing URL). */
  downloadFile(providerFileId: string): Promise<DownloadFileResult>;

  /** Fetch metadata only, without downloading file bytes. */
  getFileMetadata(providerFileId: string): Promise<FileMetadata>;

  /** Permanently delete a file from storage. */
  deleteFile(providerFileId: string): Promise<void>;

  /** Replace an existing file's content and return updated metadata. */
  replaceFile(input: ReplaceFileInput): Promise<FileMetadata>;

  /** List files inside the app folder (or an optional subfolder). */
  listFiles(folder?: string): Promise<FileMetadata[]>;

  /** Verify credentials and connectivity to the storage backend. */
  checkConnection(): Promise<ConnectionStatus>;
}
