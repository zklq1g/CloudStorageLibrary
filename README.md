# cloud-storage-lib

A lightweight, provider-independent cloud file storage library for Node.js and TypeScript. Applications interact exclusively with a unified `StorageProvider` contract, allowing storage backends (local mock, Microsoft OneDrive, or future Dropbox / AWS S3 adapters) to be swapped via configuration with zero changes to application code.

- **Runtime:** Node.js 24+ (native TypeScript execution via `--experimental-strip-types`)
- **Dependencies:** Zero runtime dependencies (uses built-in `node:crypto`, `node:fs`, `node:http`, and `fetch`)
- **Architecture:** Adapter Pattern + pluggable OAuth 2.0 `TokenStore`

---

## Table of Contents

- [Overview & Key Features](#overview--key-features)
- [Architecture](#architecture)
- [Requirements & Installation](#requirements--installation)
- [Configuration](#configuration)
- [Quick Start](#quick-start)
- [Usage & API Reference](#usage--api-reference)
- [Error Handling](#error-handling)
- [Implementing a Custom Adapter](#implementing-a-custom-adapter)
- [Security Model](#security-model)
- [Project Structure](#project-structure)
- [Scripts](#scripts)

---

## Overview & Key Features

`cloud-storage-lib` decouples business applications from vendor-specific storage SDKs and raw API responses:

- **Unified 7-method contract (`StorageProvider`):** `uploadFile`, `downloadFile`, `getFileMetadata`, `deleteFile`, `replaceFile`, `listFiles`, and `checkConnection`.
- **Provider-neutral models:** Returns normalized `FileMetadata` objects; raw Microsoft Graph responses and public sharing links are never exposed.
- **Managed OAuth 2.0 + PKCE (`TokenManager`):** Keeps short-lived `access_token` values in RAM, persists `refresh_token` via `TokenStore`, performs single-flight silent refresh prior to expiry, and retries once automatically on `401 Unauthorized`.
- **OneDrive Graph API v1.0 Adapter:** Scoped to the isolated application folder (`approot`), using single-request `PUT` for files ≤ 4 MB and resumable upload sessions for files > 4 MB.
- **Collision-safe naming:** Prefixes stored filenames with UUIDs and normalizes paths to prevent accidental overwrites and path traversal.
- **Local Mock Adapter:** Full in-process filesystem implementation for offline development and automated test suites.

---

## Architecture

```text
+-------------------------------------------------------------------+
|                      Consuming Application                        |
|          (Candidate Registration, Invoice Uploader, etc.)         |
+---------------------------------+---------------------------------+
                                  |
                                  v
+-------------------------------------------------------------------+
|                   createStorageProvider(overrides?, env?)         |
|                     returns StorageProvider                       |
+---------------------------------+---------------------------------+
                                  |
            +---------------------+---------------------+
            |                                           |
            v                                           v
+------------------------+                 +------------------------+
|    LocalMockAdapter    |                 | OneDriveStorageAdapter |
|   (Local Filesystem)   |                 | (Microsoft Graph v1.0) |
+------------------------+                 +-----------+------------+
                                                       |
                                                       v
                                           +------------------------+
                                           |      TokenManager      |
                                           | (RAM access_token +    |
                                           |  pluggable TokenStore) |
                                           +-----------+------------+
                                                       |
                                                       v
                                           +------------------------+
                                           |   Microsoft OneDrive   |
                                           |  Isolated App Folder   |
                                           +------------------------+
```

---

## Requirements & Installation

- **Node.js:** v24.0.0 or higher (for native TypeScript type-stripping and built-in `fetch`)
- **npm:** v10+

Clone the repository and install development dependencies (`typescript` and `@types/node`):

```bash
git clone https://github.com/zklq1g/CloudStorageLibrary.git
cd CloudStorageLibrary
npm install
npm run typecheck
```

---

## Configuration

Copy `.env.example` to `.env` and configure the target provider.

```bash
cp .env.example .env
```

| Variable | Required | Default | Description |
|---|---|---|---|
| `STORAGE_PROVIDER` | No | `mock` | Active storage adapter: `mock` or `onedrive`. |
| `MOCK_STORAGE_DIR` | No | `./mock-storage` | Directory used by `LocalMockAdapter` when `STORAGE_PROVIDER=mock`. |
| `ONEDRIVE_CLIENT_ID` | If `onedrive` | — | Application (client) ID from Microsoft Entra ID. |
| `ONEDRIVE_CLIENT_SECRET` | No | `undefined` | Optional client secret (for confidential web app registrations). |
| `ONEDRIVE_REDIRECT_URI` | No | `http://localhost:3000/auth/callback` | OAuth 2.0 redirect URI registered in Entra ID. |
| `ONEDRIVE_TENANT` | No | `consumers` | Entra ID tenant (`consumers` for personal accounts, or tenant ID / `common`). |
| `ONEDRIVE_APP_FOLDER` | No | `approot` | Root folder mode in Microsoft Graph (`approot` for isolated App Folder). |
| `TOKEN_STORE_PATH` | No | `./.tokens/onedrive.tokens.json` | Local path where `FileTokenStore` persists the OAuth `refresh_token`. |

---

## Quick Start

### 1. Local Mock Mode (No Cloud Account Required)

Run the full mock adapter and `TokenManager` unit test suite:

```bash
npm run test:mock
```

### 2. Microsoft OneDrive Mode

1. Register an application in the **Microsoft Entra ID** (Azure Portal):
   - Set supported account types to include **Personal Microsoft accounts** (or your target tenant).
   - Add a **Web** or **Mobile and desktop** redirect URI matching `ONEDRIVE_REDIRECT_URI` (default `http://localhost:3000/auth/callback`).
   - Grant delegated permissions: `Files.ReadWrite.AppFolder` and `offline_access`.
2. Populate `.env` with `STORAGE_PROVIDER=onedrive` and your `ONEDRIVE_CLIENT_ID`.
3. Run the one-time owner authorization helper:

```bash
npm run auth:onedrive
```

4. Open the printed Microsoft authorization URL, sign in, and grant consent. The local callback listener captures the authorization code, exchanges it via PKCE, and writes the `refresh_token` to `TOKEN_STORE_PATH`.
5. Run the live integration smoke test across all 7 `StorageProvider` methods:

```bash
npm run test:onedrive
```

---

## Usage & API Reference

### Factory: `createStorageProvider(overrides?, env?)`

Instantiates the configured `StorageProvider` from `process.env` (or an explicit config override object).

```ts
import { createStorageProvider } from "./src/index.ts";

// Reads STORAGE_PROVIDER and provider settings from environment variables
const storage = createStorageProvider();

// Or override configuration programmatically
const customStorage = createStorageProvider({
  provider: "mock",
  mock: { storageDir: "./custom-mock-dir" },
});
```

### `StorageProvider` Methods

| Method | Signature | Description |
|---|---|---|
| `uploadFile` | `(input: UploadFileInput) => Promise<FileMetadata>` | Uploads a buffer into the app folder (or optional `folder` subfolder) with a collision-safe UUID prefix. |
| `downloadFile` | `(providerFileId: string) => Promise<DownloadFileResult>` | Downloads the raw file `Buffer` and normalized `FileMetadata`. Never returns a public sharing URL. |
| `getFileMetadata` | `(providerFileId: string) => Promise<FileMetadata>` | Retrieves normalized metadata without downloading file bytes. |
| `replaceFile` | `(input: ReplaceFileInput) => Promise<FileMetadata>` | Replaces the contents of an existing file identified by `providerFileId`. |
| `deleteFile` | `(providerFileId: string) => Promise<void>` | Permanently deletes a file from the storage provider. |
| `listFiles` | `(folder?: string) => Promise<FileMetadata[]>` | Lists files in the app folder or a specified subfolder. |
| `checkConnection` | `() => Promise<ConnectionStatus>` | Verifies credentials and connectivity to the configured backend. |

#### Example

```ts
import { createStorageProvider } from "./src/index.ts";

const storage = createStorageProvider();

// Verify connectivity
const status = await storage.checkConnection();
if (!status.ok) throw new Error(status.message);

// Upload a file from memory
const uploaded = await storage.uploadFile({
  fileName: "resume.pdf",
  content: Buffer.from("%PDF-1.4\n..."),
  mimeType: "application/pdf",
  folder: "resumes",
});

// Download bytes and metadata
const { content, metadata } = await storage.downloadFile(uploaded.providerFileId);

// Replace existing content
const updated = await storage.replaceFile({
  providerFileId: uploaded.providerFileId,
  content: Buffer.from("%PDF-1.4\n...updated"),
  mimeType: "application/pdf",
});

// List files in subfolder
const files = await storage.listFiles("resumes");

// Delete file
await storage.deleteFile(updated.providerFileId);
```

### Core Types (`src/types/storage.ts`)

- **`UploadFileInput`**: `{ fileName: string; content: Buffer; mimeType: string; folder?: string }`
- **`ReplaceFileInput`**: `{ providerFileId: string; content: Buffer; mimeType: string; fileName?: string }`
- **`FileMetadata`**: `{ providerFileId: string; storagePath: string; fileName: string; size: number; mimeType: string; updatedAt: string; provider: string }`
- **`DownloadFileResult`**: `{ content: Buffer; metadata: FileMetadata }`
- **`ConnectionStatus`**: `{ ok: boolean; provider: string; message: string; checkedAt: string }`

---

## Error Handling

All adapters normalize provider-specific HTTP/SDK failures into standard error classes exported from `src/index.ts`:

| Error Class | Code | Typical Status | Meaning |
|---|---|---|---|
| `StorageError` | `STORAGE_ERROR` | Varies | Base error class for transient/API/network failures (e.g., `429` rate limits). |
| `ConfigError` | `CONFIG_ERROR` | — | Missing or invalid configuration (`STORAGE_PROVIDER`, `ONEDRIVE_CLIENT_ID`). |
| `AuthError` | `AUTH_ERROR` | `401` | Invalid, expired, or revoked OAuth credentials/refresh token. |
| `NotFoundError` | `NOT_FOUND` | `404` | Target `providerFileId` does not exist in storage. |
| `QuotaExceededError` | `QUOTA_EXCEEDED` | `507` | Provider storage quota has been exhausted. |

```ts
import { AuthError, NotFoundError, QuotaExceededError } from "./src/index.ts";

try {
  await storage.downloadFile(fileId);
} catch (err) {
  if (err instanceof NotFoundError) {
    // Handle missing file (404)
  } else if (err instanceof AuthError) {
    // Handle revoked/expired owner consent (401)
  } else if (err instanceof QuotaExceededError) {
    // Handle storage full (507)
  }
  throw err;
}
```

---

## Implementing a Custom Adapter

To add a new backend (e.g., Dropbox or AWS S3), implement `StorageProvider` and register it in `createStorageProvider()` (`src/index.ts`) and `loadStorageConfig()` (`src/config/config.ts`):

```ts
import type {
  ConnectionStatus,
  DownloadFileResult,
  FileMetadata,
  ReplaceFileInput,
  StorageProvider,
  UploadFileInput,
} from "./src/index.ts";

export class S3StorageAdapter implements StorageProvider {
  public readonly name = "s3";

  async uploadFile(input: UploadFileInput): Promise<FileMetadata> { /* ... */ }
  async downloadFile(providerFileId: string): Promise<DownloadFileResult> { /* ... */ }
  async getFileMetadata(providerFileId: string): Promise<FileMetadata> { /* ... */ }
  async deleteFile(providerFileId: string): Promise<void> { /* ... */ }
  async replaceFile(input: ReplaceFileInput): Promise<FileMetadata> { /* ... */ }
  async listFiles(folder?: string): Promise<FileMetadata[]> { /* ... */ }
  async checkConnection(): Promise<ConnectionStatus> { /* ... */ }
}
```

---

## Security Model

- **Delegated OAuth 2.0 + PKCE:** End users never authenticate against Microsoft. Only the storage owner performs one-time consent.
- **In-memory `access_token`:** Short-lived access tokens remain in RAM inside `TokenManager` and are never written to disk or exposed to clients.
- **Pluggable `TokenStore`:** `FileTokenStore` is provided for local development; production deployments should implement `TokenStore` backed by an encrypted database column or secret manager (AWS Secrets Manager, Azure Key Vault, etc.).
- **Isolated App Folder (`approot`):** Access is scoped to the application's dedicated OneDrive folder rather than the owner's full drive.
- **No public links & no secret logging:** Files are streamed through backend endpoints; `Authorization` headers, tokens, and secrets are never logged.
- **Git hygiene:** `.env`, `.tokens/`, `mock-storage/`, and `dist/` are excluded in `.gitignore`.

---

## Project Structure

```text
cloud-storage-lib/
├── scripts/
│   └── onedrive-auth.ts              # One-time OAuth 2.0 + PKCE CLI helper
├── src/
│   ├── adapters/
│   │   ├── localMockAdapter.ts       # Local filesystem StorageProvider
│   │   ├── onedriveAuth.ts           # PKCE & Microsoft OAuth helpers
│   │   └── oneDriveStorageAdapter.ts # Microsoft Graph v1.0 StorageProvider
│   ├── auth/
│   │   └── tokenManager.ts           # Single-flight token refresh & TokenStore
│   ├── config/
│   │   └── config.ts                 # Environment & override config loader
│   ├── errors/
│   │   └── storageErrors.ts          # Standardized error hierarchy
│   ├── types/
│   │   └── storage.ts                # Provider-neutral interfaces & DTOs
│   └── index.ts                      # Public exports & createStorageProvider()
├── .env.example
├── .gitignore
├── package.json
├── test-mock.ts                      # Mock adapter & TokenManager tests
├── test-onedrive.ts                  # Live OneDrive integration smoke test
└── tsconfig.json
```

---

## Scripts

| Command | Purpose |
|---|---|
| `npm run typecheck` | Run TypeScript type checking (`tsc --noEmit`). |
| `npm run build` | Compile TypeScript to `dist/`. |
| `npm run test:mock` | Run unit tests for `LocalMockAdapter`, `TokenManager`, and config loader. |
| `npm run auth:onedrive` | Run the interactive one-time OneDrive OAuth 2.0 + PKCE setup. |
| `npm run test:onedrive` | Run live integration tests against Microsoft Graph (requires `.env` + token). |
