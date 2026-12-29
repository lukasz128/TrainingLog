import { InjectionToken } from '@angular/core';

export interface Environment {
  production: boolean;
  backendMock: boolean;
  /**
   * Base URL of the API including the `/api` prefix, without a trailing slash.
   * A relative URL only works in the browser behind `proxy.conf.json`; the
   * bundled iOS and Android apps need an absolute one.
   */
  apiUrl: string;
}

export const ENVIRONMENT_CONFIG = new InjectionToken<Environment>(
  'Environment config',
);
