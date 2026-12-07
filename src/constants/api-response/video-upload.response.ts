export enum VIDEO_UPLOAD_SUCCESS {
  VIDEO_UPLOADED = 'Video uploaded successfully.',
  PLATFORMS_FETCHED = 'Connected platforms fetched successfully.',
  RECENT_POSTS_FETCHED = 'Recent posts fetched successfully.',
  POST_DELETED = 'Post reference deleted successfully.',
}

export enum VIDEO_UPLOAD_ERRORS {
  UPLOAD_FAILED = 'Failed to upload video.',
  NO_PLATFORMS_SELECTED = 'No platforms selected for upload.',
  PLATFORM_NOT_CONNECTED = 'Platform not connected.',
  S3_UPLOAD_FAILED = 'Failed to upload video to S3.',
  PLATFORM_UPLOAD_FAILED = 'Failed to upload video to platform.',
  INVALID_VIDEO_FORMAT = 'Invalid video format.',
  VIDEO_TOO_LARGE = 'Video file size exceeds limit.',
  POST_NOT_FOUND = 'Post not found.',
}

