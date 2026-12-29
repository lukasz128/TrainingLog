import { Environment } from 'common';

export const environment: Environment = {
  production: true,
  backendMock: false,
  // The iOS and Android apps bundle this build, so the URL must be absolute.
  // TODO: replace with the public https URL once the API is deployed.
  apiUrl: 'http://localhost:3001/api',
};
