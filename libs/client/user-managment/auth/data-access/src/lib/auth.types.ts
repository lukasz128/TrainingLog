export interface LoginCredentials {
  email: string;
  password: string;
}

export interface RegisterCredentials {
  email: string;
  password: string;
}

/** `GET /auth/me` response, also part of `AuthTokens`. */
export interface UserProfile {
  id: string;
  email: string;
}

/** `POST /auth/login` and `POST /auth/refresh` response. */
export interface AuthTokens {
  accessToken: string;
  /** Access-token lifetime in seconds. */
  accessTokenExpiresIn: number;
  /** Replaces the previous refresh token, which can't be used again. */
  refreshToken: string;
  user: UserProfile;
}
