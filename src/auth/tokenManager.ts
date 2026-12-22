import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { AuthError } from "../errors/storageErrors.ts";

/** Data returned by the OAuth provider whenever tokens are refreshed. */
export interface TokenPair {
  accessToken: string;
  /** New refresh token (providers sometimes rotate refresh tokens on each use). */
  refreshToken?: string;
  /** Lifetime of accessToken in seconds (e.g. 3600 = 1 hour). */
  expiresInSeconds: number;
}

/**
 * Pluggable persistence interface for the long-lived refresh token.
 *
 * Local dev: use FileTokenStore (below).
 * Production: pass your own store backed by a DB / Secret Manager / KMS.
 */
export interface TokenStore {
  getRefreshToken(): Promise<string | null>;
  saveRefreshToken(refreshToken: string): Promise<void>;
}

/** Simple local JSON file implementation of TokenStore (never commit this file!). */
export class FileTokenStore implements TokenStore {
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  async getRefreshToken(): Promise<string | null> {
    try {
      const raw = await readFile(this.filePath, "utf-8");
      const parsed = JSON.parse(raw) as { refreshToken?: string };
      return parsed.refreshToken ?? null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw new AuthError("Failed to read token store file.");
    }
  }

  async saveRefreshToken(refreshToken: string): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await writeFile(
      this.filePath,
      JSON.stringify({ refreshToken, updatedAt: new Date().toISOString() }, null, 2),
      "utf-8"
    );
  }
}

/** Function that trades a refresh_token for a new access_token (plugged in by the adapter). */
export type RefreshTokenFn = (refreshToken: string) => Promise<TokenPair>;

export interface TokenManagerOptions {
  store: TokenStore;
  refreshFn: RefreshTokenFn;
  /** Refresh slightly early so requests don't fail mid-flight (default: 60s). */
  expiryBufferSeconds?: number;
}

/**
 * Manages OAuth tokens without leaking secrets or hardcoding a provider:
 * - Keeps the short-lived accessToken + expiry timestamp IN MEMORY ONLY.
 * - Persists the long-lived refreshToken via the pluggable TokenStore.
 * - Refreshes slightly before expiry.
 * - Deduplicates concurrent refreshes (only 1 refresh call runs at a time).
 * - Retries once on 401 via executeWithAuth().
 */
export class TokenManager {
  private readonly store: TokenStore;
  private readonly refreshFn: RefreshTokenFn;
  private readonly expiryBufferMs: number;

  // Short-lived access token lives ONLY in RAM — never written to disk.
  private accessToken: string | null = null;
  private expiresAtMs = 0;

  // Tracks an in-progress refresh so parallel uploads don't stampede /token.
  private refreshInFlight: Promise<string> | null = null;

  constructor(options: TokenManagerOptions) {
    this.store = options.store;
    this.refreshFn = options.refreshFn;
    this.expiryBufferMs = (options.expiryBufferSeconds ?? 60) * 1000;
  }

  /** Optionally seed an initial access token (e.g. right after login). */
  setAccessToken(accessToken: string, expiresInSeconds: number): void {
    this.accessToken = accessToken;
    this.expiresAtMs = Date.now() + expiresInSeconds * 1000;
  }

  /** Clear the in-memory access token (useful for testing forced refresh / AC09). */
  clearAccessToken(): void {
    this.accessToken = null;
    this.expiresAtMs = 0;
  }

  /** Returns a valid access token, refreshing silently if missing or near expiry. */
  async getAccessToken(): Promise<string> {
    const isValid =
      this.accessToken !== null &&
      Date.now() < this.expiresAtMs - this.expiryBufferMs;

    if (isValid && this.accessToken) {
      return this.accessToken;
    }

    return this.refreshAccessToken();
  }

  /** Forces a refresh using the persisted refresh token (single-flight safe). */
  async refreshAccessToken(): Promise<string> {
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }

    this.refreshInFlight = (async () => {
      const refreshToken = await this.store.getRefreshToken();
      if (!refreshToken) {
        throw new AuthError(
          "No refresh token available. Complete the one-time OAuth setup first."
        );
      }

      const next = await this.refreshFn(refreshToken);
      if (!next.accessToken) {
        throw new AuthError("Token refresh succeeded without returning an access token.");
      }

      this.setAccessToken(next.accessToken, next.expiresInSeconds);

      // Save the new refresh token if the provider rotated it.
      if (next.refreshToken && next.refreshToken !== refreshToken) {
        await this.store.saveRefreshToken(next.refreshToken);
      }

      return next.accessToken;
    })().finally(() => {
      this.refreshInFlight = null;
    });

    return this.refreshInFlight;
  }

  /**
   * Runs an authenticated operation. If the operation throws an AuthError (401),
   * it forces ONE silent token refresh and retries the operation once.
   */
  async executeWithAuth<T>(operation: (accessToken: string) => Promise<T>): Promise<T> {
    const token = await this.getAccessToken();
    try {
      return await operation(token);
    } catch (err) {
      if (err instanceof AuthError && err.statusCode === 401) {
        const freshToken = await this.refreshAccessToken();
        return operation(freshToken);
      }
      throw err;
    }
  }
}
