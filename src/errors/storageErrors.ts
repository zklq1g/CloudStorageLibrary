/**
 * Standardized error classes shared across all adapters and TokenManager.
 * Consuming apps catch these instead of provider-specific HTTP codes.
 */

export class StorageError extends Error {
  public readonly code: string;
  public readonly statusCode?: number;

  constructor(message: string, code = "STORAGE_ERROR", statusCode?: number) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.statusCode = statusCode;
  }
}

/** Raised when configuration is missing or invalid (e.g. unknown provider). */
export class ConfigError extends StorageError {
  constructor(message: string) {
    super(message, "CONFIG_ERROR");
  }
}

/** Raised when authentication fails (401, revoked refresh token, missing credentials). */
export class AuthError extends StorageError {
  constructor(message: string, statusCode = 401) {
    super(message, "AUTH_ERROR", statusCode);
  }
}

/** Raised when a requested file ID does not exist (404). */
export class NotFoundError extends StorageError {
  constructor(message: string) {
    super(message, "NOT_FOUND", 404);
  }
}

/** Raised when cloud storage quota is exceeded (507). */
export class QuotaExceededError extends StorageError {
  constructor(message: string) {
    super(message, "QUOTA_EXCEEDED", 507);
  }
}
