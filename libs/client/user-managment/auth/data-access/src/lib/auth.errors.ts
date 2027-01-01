/*
 * What `AuthStore` fails with, next to `SecureStorageError` for a storage
 * failure. None of them carries a token or a response body.
 */

/** There is no stored refresh token, or the API answered `401` to it. */
export class InvalidSessionError extends Error {
  override name = 'InvalidSessionError';

  constructor() {
    super('The session is missing or no longer valid');
  }
}

/** The session could not be checked. The stored token is kept: try again. */
export class RetryableRefreshError extends Error {
  override name = 'RetryableRefreshError';

  constructor(
    /** HTTP status, `0` for a network error, `undefined` when unknown. */
    readonly status?: number,
  ) {
    super('The session could not be refreshed');
  }
}
