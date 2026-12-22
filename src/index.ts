import { LocalMockAdapter } from "./adapters/localMockAdapter.ts";
import { OneDriveStorageAdapter } from "./adapters/oneDriveStorageAdapter.ts";
import {
  loadStorageConfig,
  type MockProviderConfig,
  type OneDriveProviderConfig,
  type ProviderName,
  type StorageConfig,
} from "./config/config.ts";
import { ConfigError } from "./errors/storageErrors.ts";
import type { StorageProvider } from "./types/storage.ts";

/**
 * Factory function: returns a StorageProvider based on config / environment variables.
 *
 * Consuming apps call createStorageProvider() and only ever interact with the
 * StorageProvider interface — switching providers is a config change, not a code change.
 */
export function createStorageProvider(
  overrides: Partial<StorageConfig> = {},
  env: NodeJS.ProcessEnv = process.env
): StorageProvider {
  const config = loadStorageConfig(overrides, env);

  switch (config.provider) {
    case "mock":
      return new LocalMockAdapter(config.mock.storageDir);

    case "onedrive":
      if (!config.onedrive) {
        throw new ConfigError("Missing OneDrive configuration.");
      }
      return new OneDriveStorageAdapter({ config: config.onedrive });

    default:
      throw new ConfigError(`Unsupported storage provider: ${String(config.provider)}`);
  }
}

export { LocalMockAdapter } from "./adapters/localMockAdapter.ts";
export {
  OneDriveStorageAdapter,
  type OneDriveAdapterOptions,
} from "./adapters/oneDriveStorageAdapter.ts";
export {
  ONEDRIVE_SCOPES,
  buildAuthorizeUrl,
  createOneDriveRefreshFn,
  exchangeCodeForTokens,
  generatePkcePair,
} from "./adapters/onedriveAuth.ts";
export {
  FileTokenStore,
  TokenManager,
  type RefreshTokenFn,
  type TokenManagerOptions,
  type TokenPair,
  type TokenStore,
} from "./auth/tokenManager.ts";
export { loadStorageConfig } from "./config/config.ts";
export type {
  MockProviderConfig,
  OneDriveProviderConfig,
  ProviderName,
  StorageConfig,
};
export {
  AuthError,
  ConfigError,
  NotFoundError,
  QuotaExceededError,
  StorageError,
} from "./errors/storageErrors.ts";
export type {
  ConnectionStatus,
  DownloadFileResult,
  FileMetadata,
  ReplaceFileInput,
  StorageProvider,
  UploadFileInput,
} from "./types/storage.ts";
