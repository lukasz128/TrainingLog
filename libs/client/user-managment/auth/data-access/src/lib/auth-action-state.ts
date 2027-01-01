/** Progress of a login, logout or refresh. */
export type AuthActionState =
  | { status: 'idle' }
  | { status: 'pending' }
  | { status: 'success' }
  | { status: 'error'; error: unknown };

export const IDLE: AuthActionState = { status: 'idle' };
export const PENDING: AuthActionState = { status: 'pending' };
export const SUCCESS: AuthActionState = { status: 'success' };
