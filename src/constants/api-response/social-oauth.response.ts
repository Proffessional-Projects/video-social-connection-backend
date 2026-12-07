export enum OAUTH_SUCCESS {
  PLATFORM_CONNECTED = 'Platform connected successfully.',
  PLATFORM_DISCONNECTED = 'Platform disconnected successfully.',
  TOKEN_REFRESHED = 'Token refreshed successfully.',
  CONNECTIONS_FETCHED = 'Connected platforms fetched successfully.',
  AUTHORIZATION_URL_GENERATED = 'Authorization URL generated successfully.',
}

export enum OAUTH_ERRORS {
  OAUTH_FAILED = 'Failed to connect platform.',
  INVALID_CODE = 'Invalid authorization code.',
  TOKEN_EXPIRED = 'Token has expired.',
  PLATFORM_NOT_CONNECTED = 'Platform is not connected.',
  REFRESH_FAILED = 'Failed to refresh token.',
  CONNECTION_NOT_FOUND = 'Connection not found.',
  INVALID_PLATFORM = 'Invalid platform specified.',
  DISCONNECT_FAILED = 'Failed to disconnect platform.',
  SIGNUP_ROLE_CONFLICT = 'Invalid role specified.',
}

