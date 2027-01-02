/** They work without an access token, and a `401` from them isn't about one. */
const PUBLIC_AUTH_ENDPOINTS = ['login', 'register', 'refresh', 'logout'];

/**
 * Whether a request goes to the API and may carry the access token. Compares
 * parsed URLs, so that `http://api.com.evil.com` doesn't pass as
 * `http://api.com`. `baseUrl` is what relative URLs are resolved against.
 */
export function usesAccessToken(
  requestUrl: string,
  apiUrl: string,
  baseUrl: URL,
): boolean {
  const request = new URL(requestUrl, baseUrl);
  const api = new URL(apiUrl, baseUrl);

  return (
    request.origin === api.origin &&
    !PUBLIC_AUTH_ENDPOINTS.some(
      (endpoint) => request.pathname === `${api.pathname}/auth/${endpoint}`,
    )
  );
}
