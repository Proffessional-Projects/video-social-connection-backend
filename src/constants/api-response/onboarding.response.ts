/* eslint-disable prettier/prettier */
export enum ONBOARDING_SUCCESS {
  NICHES_SAVED = 'Content niches saved successfully.',
  NICHES_FETCHED = 'Content niches fetched successfully.',
  CONNECTIONS_FETCHED = 'Social media connection status fetched successfully.',
}

export enum ONBOARDING_ERRORS {
  INVALID_NICHE = 'Invalid content niche selected.',
  FETCH_FAILED = 'Failed to fetch onboarding data.',
  SAVE_FAILED = 'Failed to save onboarding data.',
  STATUS_FETCH_FAILED = 'Failed to fetch onboarding status.',
  NO_SOCIAL_CONNECTIONS = 'No social media connections found.',
}
