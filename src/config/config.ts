import { ConfigError } from "../errors/storageErrors.ts";

export type ProviderName = "mock" | "onedrive";

export interface MockProviderConfig {
  storageDir: string;
}

export interface OneDriveProviderConfig {
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  tenant: string;
  appFolder: string;
  tokenStorePath: string;
}

export interface StorageConfig {
  provider: ProviderName;
  mock: MockProviderConfig;
  onedrive?: OneDriveProviderConfig;
}

/**
 * Reads configuration from an optional override object or environment variables.
 *
 * Why this exists: switching between "mock" and "onedrive" (or between two
 * different OneDrive accounts) is a single config/.env change — zero source edits.
 */
export function loadStorageConfig(
  overrides: Partial<StorageConfig> = {},
  env: NodeJS.ProcessEnv = process.env
): StorageConfig {
  const rawProvider = (
    overrides.provider ??
    env.STORAGE_PROVIDER ??
    "mock"
  ).toLowerCase();

  if (rawProvider !== "mock" && rawProvider !== "onedrive") {
    throw new ConfigError(
      `Unsupported STORAGE_PROVIDER "${rawProvider}". Expected "mock" or "onedrive".`
    );
  }

  const mock: MockProviderConfig = {
    storageDir:
      overrides.mock?.storageDir ?? env.MOCK_STORAGE_DIR ?? "./mock-storage",
  };

  if (rawProvider === "mock") {
    return { provider: "mock", mock };
  }

  const clientId = overrides.onedrive?.clientId ?? env.ONEDRIVE_CLIENT_ID;
  if (!clientId) {
    throw new ConfigError(
      "ONEDRIVE_CLIENT_ID is required when STORAGE_PROVIDER=onedrive."
    );
  }

  const onedrive: OneDriveProviderConfig = {
    clientId,
    clientSecret:
      overrides.onedrive?.clientSecret ??
      (env.ONEDRIVE_CLIENT_SECRET || undefined),
    redirectUri:
      overrides.onedrive?.redirectUri ??
      env.ONEDRIVE_REDIRECT_URI ??
      "http://localhost:3000/auth/callback",
    tenant: overrides.onedrive?.tenant ?? env.ONEDRIVE_TENANT ?? "consumers",
    appFolder:
      overrides.onedrive?.appFolder ?? env.ONEDRIVE_APP_FOLDER ?? "approot",
    tokenStorePath:
      overrides.onedrive?.tokenStorePath ??
      env.TOKEN_STORE_PATH ??
      "./.tokens/onedrive.tokens.json",
  };

  return { provider: "onedrive", mock, onedrive };
}
