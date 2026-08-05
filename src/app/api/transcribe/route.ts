import { getOpenAIClient } from '@/lib/openai';
import { checkRateLimit, getClientIP, transcribeLimit } from '@/lib/rate-limit';
import {
  DEFAULT_TRANSCRIPTION_MODEL,
  getTranscriptionSpec,
} from '@/lib/models';

export const maxDuration = 300;

const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25 MB — the API's own per-file limit.
const MAX_KEYWORDS = 100;

/** Shape returned by `response_format: 'diarized_json'`. */
interface DiarizedSegment {
  text: string;
  speaker?: string;
  start?: number;
  end?: number;
}

/**
 * Render diarized segments as speaker-prefixed lines, collapsing consecutive
 * segments from the same speaker so a long turn reads as one paragraph rather
 * than a stutter of one-line labels.
 */
function renderDiarized(segments: DiarizedSegment[]): string {
  const lines: string[] = [];
  let currentSpeaker: string | null = null;
  let buffer: string[] = [];

  const flush = () => {
    if (buffer.length === 0) return;
    const label = currentSpeaker ? `Speaker ${currentSpeaker}: ` : '';
    lines.push(label + buffer.join(' ').replace(/\s+/g, ' ').trim());
    buffer = [];
  };

  for (const seg of segments) {
    const speaker = seg.speaker ?? null;
    if (speaker !== currentSpeaker) {
      flush();
      currentSpeaker = speaker;
    }
    if (seg.text) buffer.push(seg.text.trim());
  }
  flush();

  return lines.join('\n\n');
}

export async function POST(request: Request) {
  const ip = getClientIP(request);
  const { allowed, retryAfterMs } = checkRateLimit(`transcribe:${ip}`, transcribeLimit(), 60_000);
  if (!allowed) {
    return Response.json(
      { error: 'Too many requests. Please try again shortly.' },
      { status: 429, headers: { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) } },
    );
  }

  const openai = getOpenAIClient();
  if (!openai) {
    return Response.json(
      { error: 'Server misconfiguration: OPENAI_API_KEY is not set.' },
      { status: 500 },
    );
  }

  const formData = await request.formData();
  const audioFile = formData.get('audio');

  if (!audioFile || !(audioFile instanceof File)) {
    return Response.json({ error: 'No audio file provided.' }, { status: 400 });
  }

  if (audioFile.size > MAX_FILE_SIZE) {
    return Response.json(
      {
        error: `File too large (${(audioFile.size / 1024 / 1024).toFixed(1)} MB). Maximum is 25 MB.`,
      },
      { status: 400 },
    );
  }

  const requestedModel =
    (formData.get('model') as string | null) ||
    process.env.TRANSCRIPTION_MODEL ||
    DEFAULT_TRANSCRIPTION_MODEL;
  const spec = getTranscriptionSpec(requestedModel);

  const language = formData.get('language');
  const context = formData.get('context');
  const keywordsRaw = formData.getAll('keywords').filter((k): k is string => typeof k === 'string');

  // Build the request model-first: only send parameters this model accepts,
  // because unsupported fields are hard 400s rather than ignored.
  const params: Record<string, unknown> = {
    model: spec.id,
    file: audioFile,
  };

  if (spec.responseFormat) {
    params.response_format = spec.responseFormat;
    // Let the service pick segment boundaries for diarization.
    params.chunking_strategy = 'auto';
  }

  if (spec.supportsPrompt && typeof context === 'string' && context.trim()) {
    params.prompt = context.trim().slice(0, 2000);
  }

  if (spec.supportsKeywords && keywordsRaw.length > 0) {
    params.keywords = keywordsRaw
      .map((k) => k.trim())
      .filter(Boolean)
      .slice(0, MAX_KEYWORDS);
  }

  if (typeof language === 'string' && language.length > 0) {
    if (spec.languageParam === 'languages') {
      params.languages = [language];
    } else if (spec.languageParam === 'language') {
      params.language = language;
    }
  }

  try {
    console.log(
      `[API/transcribe] ${audioFile.name} | ${(audioFile.size / 1024).toFixed(0)} KB | ` +
        `model: ${spec.id} | lang: ${typeof language === 'string' && language ? language : 'auto'} | ` +
        `keywords: ${Array.isArray(params.keywords) ? (params.keywords as string[]).length : 0} | ` +
        `context: ${params.prompt ? 'yes' : 'no'}`,
    );

    // The SDK's types trail the API — `keywords` and `languages` are accepted by
    // gpt-transcribe but are not in the published definitions yet.
    type CreateParams = Parameters<typeof openai.audio.transcriptions.create>[0];
    const result = (await openai.audio.transcriptions.create(
      params as unknown as CreateParams,
    )) as unknown as {
      text?: string;
      segments?: DiarizedSegment[];
    };

    let text: string;
    let speakers: string[] = [];

    if (spec.diarizes && Array.isArray(result.segments) && result.segments.length > 0) {
      text = renderDiarized(result.segments);
      speakers = [
        ...new Set(
          result.segments
            .map((s) => s.speaker)
            .filter((s): s is string => typeof s === 'string' && s.length > 0),
        ),
      ].sort();
    } else {
      text = typeof result === 'string' ? result : (result.text ?? '');
    }

    const wordCount = text.split(/\s+/).filter(Boolean).length;
    console.log(
      `[API/transcribe] Result: ${wordCount} words | ${text.length} chars` +
        (speakers.length ? ` | speakers: ${speakers.join(', ')}` : ''),
    );

    return Response.json({ text, speakers });
  } catch (err) {
    console.error('[API/transcribe] Error:', err);
    const message = err instanceof Error ? err.message : 'Transcription failed';
    // Surface the upstream status so the client can decide whether to retry.
    const status =
      typeof (err as { status?: number }).status === 'number'
        ? (err as { status: number }).status
        : 502;
    return Response.json({ error: message }, { status: status === 429 ? 429 : 502 });
  }
}
