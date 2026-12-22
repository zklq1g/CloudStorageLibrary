import { createHash, randomBytes } from "node:crypto";
import type { RefreshTokenFn, TokenPair } from "../auth/tokenManager.ts";
import type { OneDriveProviderConfig } from "../config/config.ts";
import { AuthError, StorageError } from "../errors/storageErrors.ts";

/**
 * Shared OAuth 2.0 + PKCE helpers for Microsoft identity platform.
 *
 * Notice: NEVER log clientSecret, codeVerifier, access_token, or refresh_token.
 */

export const ONEDRIVE_SCOPES = [
  "Files.ReadWrite.AppFolder",
  "offline_access",
];

/** Generates a random PKCE code_verifier and its SHA-256 S256 code_challenge. */
export function generatePkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

function getOAuthBaseUrl(tenant: string): string {
  return `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0`;
}

/** Builds the Microsoft browser sign-in / consent URL for one-time owner login. */
export function buildAuthorizeUrl(
  config: OneDriveProviderConfig,
  codeChallenge: string,
  state: string
): string {
  const url = new URL(`${getOAuthBaseUrl(config.tenant)}/authorize`);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_mode", "query");
  url.searchParams.set("scope", ONEDRIVE_SCOPES.join(" "));
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  return url.toString();
}

interface RawTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

async function postTokenForm(
  config: OneDriveProviderConfig,
  params: URLSearchParams
): Promise<TokenPair> {
  const tokenUrl = `${getOAuthBaseUrl(config.tenant)}/token`;
  if (config.clientSecret) {
    params.set("client_secret", config.clientSecret);
  }

  let response: Response;
  try {
    response = await fetch(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    });
  } catch {
    throw new StorageError("Network error while contacting Microsoft token endpoint.");
  }

  const data = (await response.json().catch(() => ({}))) as RawTokenResponse;

  if (!response.ok) {
    const detail = data.error ?? `HTTP ${response.status}`;
    throw new AuthError(
      `Microsoft OAuth token request failed (${detail}).`,
      response.status
    );
  }

  if (!data.access_token) {
    throw new AuthError("Microsoft token endpoint did not return an access_token.");
  }

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresInSeconds: data.expires_in ?? 3600,
  };
}

/** Trades a one-time authorization code + PKCE verifier for access & refresh tokens. */
export async function exchangeCodeForTokens(
  config: OneDriveProviderConfig,
  code: string,
  codeVerifier: string
): Promise<TokenPair> {
  const params = new URLSearchParams({
    client_id: config.clientId,
    grant_type: "authorization_code",
    code,
    redirect_uri: config.redirectUri,
    code_verifier: codeVerifier,
    scope: ONEDRIVE_SCOPES.join(" "),
  });
  return postTokenForm(config, params);
}

/**
 * Returns a RefreshTokenFn compatible with TokenManager.
 * TokenManager calls this whenever the in-memory access_token is expired or hits 401.
 */
export function createOneDriveRefreshFn(
  config: OneDriveProviderConfig
): RefreshTokenFn {
  return async (refreshToken: string): Promise<TokenPair> => {
    const params = new URLSearchParams({
      client_id: config.clientId,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      scope: ONEDRIVE_SCOPES.join(" "),
    });
    return postTokenForm(config, params);
  };
}
