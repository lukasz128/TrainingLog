import { Environment } from 'common';

export const environment: Environment = {
  production: false,
  backendMock: false,
  // Goes through proxy.conf.json, also with live reload on a device.
  apiUrl: '/api',
};
