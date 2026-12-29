import { Environment } from 'common';

export const environment: Environment = {
  production: false,
  backendMock: true,
  // Goes through proxy.conf.json, also with live reload on a device.
  apiUrl: '/api',
};
