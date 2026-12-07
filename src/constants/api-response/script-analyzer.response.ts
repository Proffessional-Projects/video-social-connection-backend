export enum SCRIPT_ANALYZER_SUCCESS {
  SCRIPT_ANALYZED = 'Script analyzed successfully.',
  SCRIPT_SAVED = 'Script saved successfully.',
  SAVED_SCRIPTS_FETCHED = 'Saved scripts fetched successfully.',
}

export enum SCRIPT_ANALYZER_ERRORS {
  ANALYSIS_FAILED = 'Failed to analyze script.',
  SCRIPT_TOO_SHORT = 'Script is too short to analyze.',
  SCRIPT_TOO_LONG = 'Script exceeds maximum length.',
  SAVE_FAILED = 'Failed to save script.',
  SCRIPT_NOT_FOUND = 'Script not found.',
  AI_ERROR = 'AI service error occurred.',
}
