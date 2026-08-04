import { getOpenAIClient } from '@/lib/openai';
import { checkRateLimit, getClientIP } from '@/lib/rate-limit';

export const maxDuration = 60;

const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25 MB — matches OpenAI Whisper limit

export async function POST(request: Request) {
  const ip = getClientIP(request);
  const { allowed, retryAfterMs } = checkRateLimit(`transcribe:${ip}`, 10, 60_000);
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
  const language = formData.get('language');

  if (!audioFile || !(audioFile instanceof File)) {
    return Response.json({ error: 'No audio file provided.' }, { status: 400 });
  }

  if (audioFile.size > MAX_FILE_SIZE) {
    return Response.json(
      { error: `File too large (${(audioFile.size / 1024 / 1024).toFixed(1)} MB). Maximum is 25 MB.` },
      { status: 400 },
    );
  }

  try {
    const model = process.env.TRANSCRIPTION_MODEL || 'gpt-4o-transcribe';
    const langHint = typeof language === 'string' && language.length > 0 ? language : undefined;

    console.log(`[API/transcribe] Received: ${audioFile.name} | ${(audioFile.size / 1024).toFixed(0)} KB | model: ${model} | lang: ${langHint ?? 'auto'}`);

    const result = await openai.audio.transcriptions.create({
      model,
      file: audioFile,
      ...(langHint ? { language: langHint } : {}),
    });

    const text = typeof result === 'string' ? result : result.text;
    const wordCount = text.split(/\s+/).filter(Boolean).length;
    console.log(`[API/transcribe] Result: ${wordCount} words | ${text.length} chars`);

    return Response.json({ text });
  } catch (err) {
    console.error('[API/transcribe] Error:', err);
    const message = err instanceof Error ? err.message : 'Transcription failed';
    return Response.json({ error: message }, { status: 502 });
  }
}
