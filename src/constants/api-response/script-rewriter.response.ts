export enum SCRIPT_REWRITER_SUCCESS {
  SCRIPT_REWRITTEN = 'Script rewritten successfully.',
  CHANNEL_STYLE_EXTRACTED = 'Channel style extracted successfully.',
}

export enum SCRIPT_REWRITER_ERRORS {
  REWRITE_FAILED = 'Failed to rewrite script.',
  INVALID_CHANNEL_URL = 'Invalid YouTube channel URL.',
  CHANNEL_NOT_FOUND = 'Channel not found.',
  NO_VIDEOS_FOUND = 'No videos found for style extraction.',
  TRANSCRIPT_UNAVAILABLE = 'Video transcripts unavailable.',
  AI_ERROR = 'AI service error occurred.',
}

