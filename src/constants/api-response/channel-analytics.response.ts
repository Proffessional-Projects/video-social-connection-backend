export enum CHANNEL_ANALYTICS_SUCCESS {
  CHANNEL_ANALYZED = 'Channel analyzed successfully.',
  ANALYSIS_FETCHED = 'Channel analysis fetched successfully.',
  COMPETITORS_FOUND = 'Competitors found successfully.',
}

export enum CHANNEL_ANALYTICS_ERRORS {
  ANALYSIS_FAILED = 'Failed to analyze channel.',
  INVALID_URL = 'Invalid YouTube channel URL.',
  CHANNEL_NOT_FOUND = 'Channel not found.',
  API_ERROR = 'YouTube API error occurred.',
  NO_SHORTS_FOUND = 'No shorts found for this channel.',
  COMPETITOR_SEARCH_FAILED = 'Failed to find competitors.',
}
