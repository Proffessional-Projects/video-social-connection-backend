export enum VIRAL_CONTENT_SUCCESS {
  CONTENT_FETCHED = 'Viral content fetched successfully.',
  VIDEO_SAVED = 'Video saved successfully.',
  VIDEO_REMOVED = 'Video removed successfully.',
  SAVED_VIDEOS_FETCHED = 'Saved videos fetched successfully.',
  CONTENT_FETCHED_AND_SAVED = 'Viral content fetched from actors and saved to database successfully.',
  CUSTOM_SEARCH_SUCCESS = 'Custom viral content search completed successfully.',
  RATE_LIMIT_STATUS = 'Rate limit status retrieved successfully.',
}

export enum VIRAL_CONTENT_ERRORS {
  FETCH_FAILED = 'Failed to fetch viral content.',
  VIDEO_NOT_FOUND = 'Video not found.',
  ALREADY_SAVED = 'Video already saved.',
  SAVE_FAILED = 'Failed to save video.',
  REMOVE_FAILED = 'Failed to remove video.',
  INVALID_FILTERS = 'Invalid filter parameters.',
  RATE_LIMIT_EXCEEDED = 'Daily custom search limit reached.',
  CUSTOM_SEARCH_FAILED = 'Failed to search custom viral content.',
}
