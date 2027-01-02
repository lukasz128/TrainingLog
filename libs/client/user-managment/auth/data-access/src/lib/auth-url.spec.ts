import { usesAccessToken } from './auth-url';

describe('usesAccessToken', () => {
  const absolute = 'http://localhost:3001/api';
  const uses = (url: string, apiUrl: string) =>
    usesAccessToken(url, apiUrl, new URL('http://app.test/'));

  it.each([
    [`${absolute}/activities/strength`, absolute, true],
    ['HTTP://LOCALHOST:3001/api/data', absolute, true],
    ['/api/data', '/api', true],
    ['http://app.test/api/data', '/api', true],
    ['//app.test/api/data', '/api', true],
    // Other origins.
    ['/api/data', absolute, false],
    ['https://api.com.evil.com/api/data', 'https://api.com/api', false],
    ['http://localhost:3001@evil.com/api/data', absolute, false],
    ['http://localhost:30011/api/data', absolute, false],
    ['https://localhost:3001/api/data', absolute, false],
    ['//evil.com/api/data', '/api', false],
    [`https://evil.com/?url=${absolute}`, absolute, false],
    // Auth endpoints.
    [`${absolute}/auth/me`, absolute, true],
    [`${absolute}/auth/login`, absolute, false],
    [`${absolute}/auth/register`, absolute, false],
    [`${absolute}/auth/refresh?a=b`, absolute, false],
    ['/api/auth/logout', '/api', false],
    ['api/auth/login', '/api', false],
    // Only look like auth endpoints.
    [`${absolute}/auth/login-history`, absolute, true],
    [`${absolute}/v2/auth/login`, absolute, true],
    [`${absolute}/data?next=/api/auth/login`, absolute, true],
  ])('%s with the API at %s: %s', (url, apiUrl, expected) => {
    expect(uses(url, apiUrl)).toBe(expected);
  });

  it('rejects a URL that cannot be requested either', () => {
    expect(() =>
      uses('http://localhost:3001.evil.com/api/data', absolute),
    ).toThrow('Invalid URL');
  });
});
