export type SecureStorageOperation = 'get' | 'set' | 'clear';

/** The device's secure storage failed. This never means "no token stored". */
export class SecureStorageError extends Error {
  override name = 'SecureStorageError';

  constructor(
    readonly operation: SecureStorageOperation,
    message = `Secure storage failed on "${operation}"`,
    /** The plugin's rejection, or `undefined` when the plugin reported none. */
    readonly reason?: unknown,
  ) {
    super(message);
  }
}

/** There is no secure storage on this platform (browser or server). */
export class SecureStorageUnavailableError extends SecureStorageError {
  override name = 'SecureStorageUnavailableError';

  constructor(operation: SecureStorageOperation, platform: string) {
    super(operation, `Secure storage is not available on "${platform}"`);
  }
}
