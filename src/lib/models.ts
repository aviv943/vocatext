/**
 * Model registry.
 *
 * Every entry here was verified against the live API rather than taken from
 * documentation, because the parameter quirks are not guessable:
 *
 *   - GPT-5.5 / 5.6 models REJECT `temperature` outright ("does not support 0
 *     with this model. Only the default (1) value is supported"), so sending it
 *     is a hard 400, not a silently ignored field.
 *   - Reasoning-capable models spend `max_completion_tokens` on internal
 *     reasoning before emitting any content. A budget that looks generous can
 *     return an empty string with finish_reason "length".
 *   - `gpt-4o-transcribe-diarize` accepts neither `prompt` nor `keywords`, and
 *     only speaks `diarized_json`.
 *   - `gpt-transcribe` takes `languages` (plural, array); the older 4o models
 *     take `language` (singular, string).
 */

/* ------------------------------------------------------------------------- */
/* Transcription                                                              */
/* ------------------------------------------------------------------------- */

export interface TranscriptionModelSpec {
  id: string;
  label: string;
  /** Short note shown in the UI picker. */
  hint: string;
  /** Accepts free-form scene/topic context. */
  supportsPrompt: boolean;
  /** Accepts literal expected terms (proper nouns, jargon). */
  supportsKeywords: boolean;
  /** Which language parameter shape this model wants, if any. */
  languageParam: 'languages' | 'language' | null;
  /** Forced response_format, when the model only speaks one. */
  responseFormat: 'diarized_json' | null;
  /** Returns per-speaker segments. */
  diarizes: boolean;
}

export const TRANSCRIPTION_MODELS: Record<string, TranscriptionModelSpec> = {
  'gpt-transcribe': {
    id: 'gpt-transcribe',
    label: 'Best accuracy',
    hint: 'Recommended. Accepts vocabulary hints, so names and jargon come out right.',
    supportsPrompt: true,
    supportsKeywords: true,
    languageParam: 'languages',
    responseFormat: null,
    diarizes: false,
  },
  'gpt-4o-transcribe-diarize': {
    id: 'gpt-4o-transcribe-diarize',
    label: 'Conversation (labels speakers)',
    hint: 'Labels who spoke. Slightly weaker on proper nouns and ignores vocabulary hints.',
    supportsPrompt: false,
    supportsKeywords: false,
    languageParam: null,
    responseFormat: 'diarized_json',
    diarizes: true,
  },
  'gpt-4o-transcribe': {
    id: 'gpt-4o-transcribe',
    label: 'Previous generation',
    hint: 'The former default. Accepts context but not keyword hints.',
    supportsPrompt: true,
    supportsKeywords: false,
    languageParam: 'language',
    responseFormat: null,
    diarizes: false,
  },
  'gpt-4o-mini-transcribe': {
    id: 'gpt-4o-mini-transcribe',
    label: 'Cheapest',
    hint: 'Lowest cost, noticeably weaker on difficult audio.',
    supportsPrompt: true,
    supportsKeywords: false,
    languageParam: 'language',
    responseFormat: null,
    diarizes: false,
  },
  'whisper-1': {
    id: 'whisper-1',
    label: 'Legacy (word timestamps)',
    hint: 'Only model with word-level timestamps and SRT/VTT output.',
    supportsPrompt: true,
    supportsKeywords: false,
    languageParam: 'language',
    responseFormat: null,
    diarizes: false,
  },
};

export const DEFAULT_TRANSCRIPTION_MODEL = 'gpt-transcribe';
export const DIARIZE_TRANSCRIPTION_MODEL = 'gpt-4o-transcribe-diarize';

export function getTranscriptionSpec(modelId: string): TranscriptionModelSpec {
  return (
    TRANSCRIPTION_MODELS[modelId] ?? {
      // Unknown model: assume the most conservative capability set so we never
      // send a parameter that 400s.
      id: modelId,
      label: modelId,
      hint: 'Custom model.',
      supportsPrompt: false,
      supportsKeywords: false,
      languageParam: null,
      responseFormat: null,
      diarizes: false,
    }
  );
}

/* ------------------------------------------------------------------------- */
/* Chat (polish, analyse, ask)                                                */
/* ------------------------------------------------------------------------- */

/**
 * How hard the model thinks before answering. Verified supported values on the
 * 5.6 tier are exactly these — `minimal` is rejected ("Supported values are:
 * 'none', 'low', 'medium', 'high'"), and older models reject the parameter
 * outright with "Unrecognized request argument".
 */
export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high';

export interface ChatModelSpec {
  id: string;
  label: string;
  hint: string;
  /** False for GPT-5.5+, which hard-reject any explicit temperature. */
  supportsTemperature: boolean;
  /** False for pre-5.x models, which 400 on `reasoning_effort`. */
  supportsReasoningEffort: boolean;
  /**
   * Reasoning models bill internal reasoning against the completion budget, so
   * they need far more headroom than the visible output suggests.
   */
  reasoning: boolean;
}

export const CHAT_MODELS: Record<string, ChatModelSpec> = {
  'gpt-5.6-terra': {
    id: 'gpt-5.6-terra',
    label: 'Balanced (recommended)',
    hint: 'Strong instruction-following at moderate cost.',
    supportsTemperature: false,
    supportsReasoningEffort: true,
    reasoning: true,
  },
  'gpt-5.6-sol': {
    id: 'gpt-5.6-sol',
    label: 'Maximum quality',
    hint: 'Best reasoning. Use when accuracy matters more than cost.',
    supportsTemperature: false,
    supportsReasoningEffort: true,
    reasoning: true,
  },
  'gpt-5.6-luna': {
    id: 'gpt-5.6-luna',
    label: 'Fast and cheap',
    hint: 'High throughput, lighter reasoning.',
    supportsTemperature: false,
    supportsReasoningEffort: true,
    reasoning: true,
  },
  'gpt-5.4-mini': {
    id: 'gpt-5.4-mini',
    label: 'Deterministic',
    hint: 'Supports temperature 0, so output is reproducible run to run.',
    supportsTemperature: true,
    supportsReasoningEffort: false,
    reasoning: false,
  },
  'gpt-4o-mini': {
    id: 'gpt-4o-mini',
    label: 'Legacy cheap',
    hint: 'Previous default. Weaker at resisting summarisation.',
    supportsTemperature: true,
    supportsReasoningEffort: false,
    reasoning: false,
  },
};

export const DEFAULT_POLISH_MODEL = 'gpt-5.6-terra';
export const DEFAULT_ANALYZE_MODEL = 'gpt-5.6-terra';
export const DEFAULT_ASK_MODEL = 'gpt-5.6-terra';

/**
 * Default reasoning effort per task, measured rather than assumed.
 *
 * Polish is reformatting — deliberation adds latency and cost without improving
 * the result, so it stays low.
 *
 * Analysis and cross-recording questions are judgement tasks where the model has
 * to notice things that are implied rather than stated. There, higher effort
 * measurably raises confidence on obliquely-worded material.
 *
 * One caveat learned the hard way: effort amplifies whatever the prompt asks
 * for. An earlier "be strict" analyze prompt got *less* reliable as effort rose,
 * because the model applied the strictness harder and rejected real matches.
 * The prompt now frames the task as triage, and effort helps as expected.
 */
export const DEFAULT_POLISH_EFFORT: ReasoningEffort = 'low';
export const DEFAULT_ANALYZE_EFFORT: ReasoningEffort = 'high';
export const DEFAULT_ASK_EFFORT: ReasoningEffort = 'high';

const VALID_EFFORTS: ReasoningEffort[] = ['none', 'low', 'medium', 'high'];

export function effortFromEnv(name: string, fallback: ReasoningEffort): ReasoningEffort {
  const raw = process.env[name]?.trim().toLowerCase();
  return VALID_EFFORTS.includes(raw as ReasoningEffort) ? (raw as ReasoningEffort) : fallback;
}

export function getChatSpec(modelId: string): ChatModelSpec {
  return (
    CHAT_MODELS[modelId] ?? {
      id: modelId,
      label: modelId,
      hint: 'Custom model.',
      // Assume the stricter contract for anything unknown: never send a
      // parameter that some models hard-400 on.
      supportsTemperature: false,
      supportsReasoningEffort: false,
      reasoning: true,
    }
  );
}

/**
 * Build the model-specific half of a chat completion request.
 *
 * Centralised so every route stays consistent and no caller has to remember
 * which models reject which fields.
 */
export function buildChatParams(
  modelId: string,
  opts: { maxOutputTokens: number; deterministic?: boolean; effort?: ReasoningEffort },
): Record<string, unknown> {
  const spec = getChatSpec(modelId);
  const params: Record<string, unknown> = {
    // Reasoning models consume this budget internally before producing any
    // visible text, so give them substantial headroom or they return "".
    max_completion_tokens: spec.reasoning
      ? Math.max(opts.maxOutputTokens * 3, 4000)
      : opts.maxOutputTokens,
  };

  if (spec.supportsTemperature && opts.deterministic) {
    params.temperature = 0;
  }

  if (spec.supportsReasoningEffort && opts.effort) {
    params.reasoning_effort = opts.effort;
  }

  return params;
}
