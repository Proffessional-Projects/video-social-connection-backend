/**
 * Simple guard rail utility for validating script inputs
 * Protects against infinite strings and nonsensical text using heuristics
 * Jailbreak detection is handled by AI in OpenAIService.validateScriptInput()
 */

export interface ScriptValidationResult {
  isValid: boolean;
  error?: string;
}

/**
 * Validates that a script input passes basic heuristic checks
 * This should be called BEFORE the AI-based jailbreak check for efficiency
 */
export function validateScriptHeuristics(script: string): ScriptValidationResult {
  // Check for excessive repetition (same character repeated)
  const repetitionCheck = checkExcessiveRepetition(script);
  if (!repetitionCheck.isValid) {
    return repetitionCheck;
  }

  // Check for basic script structure
  const structureCheck = checkScriptStructure(script);
  if (!structureCheck.isValid) {
    return structureCheck;
  }

  return { isValid: true };
}

/**
 * Check for excessive repetition patterns that indicate invalid input
 */
function checkExcessiveRepetition(script: string): ScriptValidationResult {
  // Check for same character repeated excessively (e.g., "aaaaaaaaaa...")
  const charRepeatMatch = script.match(/(.)\1{50,}/);
  if (charRepeatMatch) {
    return {
      isValid: false,
      error: 'Invalid script: contains excessive character repetition',
    };
  }

  // Check for same word/phrase repeated excessively
  const words = script.toLowerCase().split(/\s+/);
  if (words.length > 10) {
    const wordCounts = new Map<string, number>();
    for (const word of words) {
      if (word.length > 2) {
        wordCounts.set(word, (wordCounts.get(word) || 0) + 1);
      }
    }

    // If any single word makes up more than 50% of all words, it's suspicious
    for (const [, count] of wordCounts) {
      if (count / words.length > 0.5 && count > 20) {
        return {
          isValid: false,
          error: 'Invalid script: contains excessive word repetition',
        };
      }
    }
  }

  // Check for repeating patterns (e.g., "abc abc abc abc...")
  const patternMatch = script.match(/(.{3,30})\1{10,}/);
  if (patternMatch) {
    return {
      isValid: false,
      error: 'Invalid script: contains excessive pattern repetition',
    };
  }

  return { isValid: true };
}

/**
 * Check that the input has basic script-like structure
 */
function checkScriptStructure(script: string): ScriptValidationResult {
  // Must contain at least some letters (not just numbers/symbols)
  const letterCount = (script.match(/[a-zA-Z]/g) || []).length;
  if (letterCount < script.length * 0.3) {
    return {
      isValid: false,
      error: 'Invalid script: must contain primarily text content',
    };
  }

  // Must have reasonable word variety (not just gibberish)
  const words = script.toLowerCase().match(/[a-z]{2,}/g) || [];
  if (words.length < 5) {
    return {
      isValid: false,
      error: 'Invalid script: must contain recognizable words',
    };
  }

  // Check for minimum unique words (indicates actual content vs repeated gibberish)
  const uniqueWords = new Set(words);
  if (uniqueWords.size < Math.min(10, words.length * 0.2)) {
    return {
      isValid: false,
      error: 'Invalid script: insufficient word variety for a valid script',
    };
  }

  return { isValid: true };
}
