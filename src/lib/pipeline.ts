import { AudioProcessor, type ProgressCallback } from './audio-processor';
import {
  AUTO_DETECT,
  SAME_AS_SOURCE,
  TRUNCATION_SENTINEL,
  MAX_WORDS_PER_POLISH_SEGMENT,
  CONTEXT_CARRYOVER_CHARS,
} from './constants';
import { DEFAULT_TRANSCRIPTION_MODEL } from './models';

export type PipelineStep =
  | 'queued'
  | 'initializing'
  | 'processing'
  | 'transcribing'
  | 'polishing'
  | 'analyzing'
  | 'complete'
  | 'error';

export interface PipelineOptions {
  sourceLanguage: string;
  targetLanguage: string;
  transcriptionModel: string;
  /** Free-form scene/topic context. Improves proper-noun accuracy. */
  context?: string;
  /** Literal terms expected in the audio (names, jargon, product names). */
  keywords?: string[];
  /** Skip the polish pass entirely — raw transcript only, no polish cost. */
  skipPolish?: boolean;
}

export interface PipelineProgress {
  step: PipelineStep;
  progress: number;
  message: string;
  currentChunk: number;
  totalChunks: number;
}

export interface PipelineResult {
  rawText: string;
  polishedText: string;
  speakers: string[];
  /** True if any polish segment hit the model's token ceiling. */
  truncated: boolean;
}

export const DEFAULT_OPTIONS: PipelineOptions = {
  sourceLanguage: AUTO_DETECT,
  targetLanguage: SAME_AS_SOURCE,
  transcriptionModel: DEFAULT_TRANSCRIPTION_MODEL,
};

/* ------------------------------------------------------------------------- */
/* Retry                                                                      */
/* ------------------------------------------------------------------------- */

/**
 * Statuses worth retrying. Deliberately excludes 400 (our request is wrong) and
 * 500 (the deployment is misconfigured) — retrying those just wastes time and
 * money, because nothing about the next attempt will differ.
 */
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 4;

class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true },
    );
  });
}

/**
 * Fetch with exponential backoff.
 *
 * Without this, a single transient 502 partway through a two-hour recording
 * discards every chunk already transcribed — the most expensive failure the app
 * can have, in both time and money.
 */
async function fetchWithRetry(
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  onRetry?: (attempt: number, delayMs: number, reason: string) => void,
): Promise<Response> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(url, { ...init, signal });
      if (res.ok) return res;

      // A failed response is not guaranteed to be JSON (a proxy 502 is HTML),
      // so never let the error path throw its own error.
      const body = await res.json().catch(() => null);
      const message = body?.error || `Request failed (HTTP ${res.status})`;

      const retryAfterHeader = res.headers.get('Retry-After');
      const retryAfterMs = retryAfterHeader
        ? Number.parseInt(retryAfterHeader, 10) * 1000
        : undefined;

      if (!RETRYABLE_STATUSES.has(res.status) || attempt === MAX_ATTEMPTS) {
        throw new HttpError(message, res.status, retryAfterMs);
      }

      lastError = new HttpError(message, res.status, retryAfterMs);
    } catch (err) {
      if (signal.aborted) throw err;
      // A non-HttpError here is a network failure, which is worth retrying.
      if (err instanceof HttpError && !RETRYABLE_STATUSES.has(err.status)) throw err;
      if (attempt === MAX_ATTEMPTS) throw err;
      lastError = err;
    }

    const explicit = lastError instanceof HttpError ? lastError.retryAfterMs : undefined;
    // Exponential backoff with jitter, unless the server told us exactly how long.
    const backoff = explicit ?? Math.min(2 ** attempt * 1000, 30_000) + Math.random() * 500;
    const reason = lastError instanceof Error ? lastError.message : 'network error';

    console.warn(
      `[Pipeline] Attempt ${attempt}/${MAX_ATTEMPTS} failed (${reason}). ` +
        `Retrying in ${Math.round(backoff / 1000)}s.`,
    );
    onRetry?.(attempt, backoff, reason);

    await sleep(backoff, signal);
  }

  throw lastError instanceof Error ? lastError : new Error('Request failed');
}

/* ------------------------------------------------------------------------- */
/* Segmentation                                                               */
/* ------------------------------------------------------------------------- */

export function splitForPolishing(parts: string[]): string[] {
  const segments: string[] = [];
  let current = '';
  let currentWords = 0;

  for (const part of parts) {
    const partWords = part.split(/\s+/).filter(Boolean).length;

    if (currentWords > 0 && currentWords + partWords > MAX_WORDS_PER_POLISH_SEGMENT) {
      segments.push(current.trim());
      current = part;
      currentWords = partWords;
    } else {
      current += (current ? '\n\n' : '') + part;
      currentWords += partWords;
    }
  }

  if (current.trim()) segments.push(current.trim());
  return segments;
}

/* ------------------------------------------------------------------------- */
/* Pipeline                                                                   */
/* ------------------------------------------------------------------------- */

export async function runPipeline(
  file: File,
  options: PipelineOptions,
  signal: AbortSignal,
  onProgress: (p: Partial<PipelineProgress>) => void,
  onPartialPolish?: (text: string) => void,
): Promise<PipelineResult> {
  const processor = new AudioProcessor();

  try {
    onProgress({ step: 'initializing', progress: 0, message: 'Loading audio processor...' });

    const forward: ProgressCallback = ({ progress, message }) => onProgress({ progress, message });
    await processor.initialize(forward);
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

    onProgress({ step: 'processing', progress: 0, message: 'Processing audio...' });
    const chunks = await processor.process(file, forward);
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

    console.log(`[Pipeline] ${file.name}: ${chunks.length} chunk(s)`);

    onProgress({
      step: 'transcribing',
      progress: 0,
      currentChunk: 0,
      totalChunks: chunks.length,
      message: chunks.length > 1 ? `Transcribing part 1 of ${chunks.length}...` : 'Transcribing...',
    });

    const parts: string[] = [];
    const allSpeakers = new Set<string>();

    for (let i = 0; i < chunks.length; i++) {
      const formData = new FormData();
      formData.append('audio', chunks[i], `chunk_${i}.mp3`);
      formData.append('model', options.transcriptionModel);

      if (options.sourceLanguage !== AUTO_DETECT) {
        formData.append('language', options.sourceLanguage);
      }

      // Combine the user's scene context with the tail of the previous chunk.
      // The trailing transcript is what keeps names and spellings consistent
      // across a boundary — the model otherwise starts each chunk cold.
      const contextParts: string[] = [];
      if (options.context?.trim()) contextParts.push(options.context.trim());
      if (parts.length > 0) {
        contextParts.push(
          'Continuing from earlier in the same recording: ' +
            parts[parts.length - 1].slice(-CONTEXT_CARRYOVER_CHARS),
        );
      }
      if (contextParts.length > 0) {
        formData.append('context', contextParts.join('\n\n'));
      }

      for (const keyword of options.keywords ?? []) {
        if (keyword.trim()) formData.append('keywords', keyword.trim());
      }

      const res = await fetchWithRetry(
        '/api/transcribe',
        { method: 'POST', body: formData },
        signal,
        (attempt, delayMs) =>
          onProgress({
            message: `Network issue — retrying part ${i + 1} in ${Math.round(delayMs / 1000)}s (attempt ${attempt + 1})...`,
          }),
      );

      const { text, speakers } = (await res.json()) as { text: string; speakers?: string[] };
      parts.push(text);
      for (const s of speakers ?? []) allSpeakers.add(s);

      const done = i + 1;
      onProgress({
        currentChunk: done,
        progress: Math.round((done / chunks.length) * 100),
        message:
          done < chunks.length
            ? `Transcribing part ${done + 1} of ${chunks.length}...`
            : 'Transcription complete',
      });
    }

    const rawText = parts.join('\n\n');

    // Free the FFmpeg worker as soon as the audio work is done — no reason to
    // hold ~30 MB of WASM through the polish phase.
    processor.terminate();

    if (options.skipPolish) {
      onProgress({ step: 'complete', progress: 100, message: 'Done' });
      return { rawText, polishedText: rawText, speakers: [...allSpeakers], truncated: false };
    }

    const segments = splitForPolishing(parts);
    console.log(`[Pipeline] Polishing ${segments.length} segment(s)`);

    onProgress({
      step: 'polishing',
      progress: 0,
      message: `Polishing segment 1 of ${segments.length}...`,
    });

    let polishedText = '';
    let truncated = false;

    for (let s = 0; s < segments.length; s++) {
      onProgress({
        progress: Math.round((s / segments.length) * 100),
        message:
          segments.length > 1
            ? `Polishing segment ${s + 1} of ${segments.length}...`
            : 'Polishing transcription...',
      });

      const polishBody: {
        text: string;
        targetLanguage?: string;
        previousContext?: string;
      } = { text: segments[s] };

      if (options.targetLanguage !== SAME_AS_SOURCE) {
        polishBody.targetLanguage = options.targetLanguage;
      }
      if (polishedText) {
        polishBody.previousContext = polishedText.slice(-CONTEXT_CARRYOVER_CHARS);
      }

      const polishRes = await fetchWithRetry(
        '/api/polish',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(polishBody),
        },
        signal,
        (attempt, delayMs) =>
          onProgress({
            message: `Network issue — retrying segment ${s + 1} in ${Math.round(delayMs / 1000)}s (attempt ${attempt + 1})...`,
          }),
      );

      if (!polishRes.body) throw new Error('Polishing returned no response body.');

      const reader = polishRes.body.getReader();
      const decoder = new TextDecoder();

      if (s > 0) polishedText += '\n\n';
      const segmentStart = polishedText.length;

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        // `{ stream: true }` is required: a multi-byte character can straddle
        // two network chunks, and stateless decoding corrupts it.
        polishedText += decoder.decode(value, { stream: true });
        onPartialPolish?.(polishedText);
      }

      // The route appends this marker when the model hit its token ceiling.
      if (polishedText.includes(TRUNCATION_SENTINEL)) {
        truncated = true;
        polishedText = polishedText.split(TRUNCATION_SENTINEL).join('');
        console.warn(`[Pipeline] Segment ${s + 1} was truncated by the model.`);
      }

      // Guard against a segment that streamed nothing — better a loud failure
      // than a transcript that silently drops a chunk of the recording.
      if (polishedText.length === segmentStart) {
        console.warn(`[Pipeline] Segment ${s + 1} produced no output; falling back to raw text.`);
        polishedText += segments[s];
      }

      onPartialPolish?.(polishedText);
    }

    onProgress({ step: 'complete', progress: 100, message: 'Done' });
    return { rawText, polishedText, speakers: [...allSpeakers], truncated };
  } finally {
    processor.terminate();
  }
}
