import { getOpenAIClient } from '@/lib/openai';
import { checkRateLimit, getClientIP } from '@/lib/rate-limit';

export const maxDuration = 60;

const MAX_TEXT_LENGTH = 100_000;

const BASE_SYSTEM_PROMPT = `You are a transcription editor. You receive a SEGMENT of an already-clean transcription. The filler words and stutters have already been removed. Your only job is LIGHT formatting and readability improvements.

You MUST:
- Output ALL sentences. Do NOT skip, merge, or omit any.
- Keep every idea, fact, example, and detail exactly as given.
- Your output must be at LEAST 95% of the input length.

You SHOULD:
- Add natural paragraph breaks where topic shifts occur
- Fix minor punctuation and sentence boundary issues
- Clean up any remaining grammatical awkwardness
- Keep the same language as the input
- Keep all technical terms, names, and numbers exactly as they appear

You MUST NOT:
- Remove any sentences or ideas
- Summarize or condense in any way
- Remove words you consider redundant — they are intentional
- Add commentary, headers, or explanations

Output ONLY the formatted text.`;

function buildSystemPrompt(targetLanguage?: string): string {
  if (!targetLanguage) return BASE_SYSTEM_PROMPT;

  return `${BASE_SYSTEM_PROMPT}

ADDITIONAL INSTRUCTION — TRANSLATION:
After polishing, translate the ENTIRE result into ${targetLanguage}.
- The final output must be ENTIRELY in ${targetLanguage}.
- Preserve all meaning, structure, paragraph breaks, and technical terms.
- Do NOT output the original language text — only the translated version.`;
}

export async function POST(request: Request) {
  const ip = getClientIP(request);
  const { allowed, retryAfterMs } = checkRateLimit(`polish:${ip}`, 20, 60_000);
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

  let body: { text?: string; targetLanguage?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid request body.' }, { status: 400 });
  }

  if (!body.text || typeof body.text !== 'string') {
    return Response.json({ error: 'No text provided.' }, { status: 400 });
  }

  if (body.text.length > MAX_TEXT_LENGTH) {
    return Response.json({ error: 'Text exceeds maximum allowed length.' }, { status: 400 });
  }

  const targetLanguage =
    typeof body.targetLanguage === 'string' && body.targetLanguage.length > 0
      ? body.targetLanguage
      : undefined;

  try {
    const model = process.env.POLISH_MODEL || 'gpt-4o-mini';
    const inputWordCount = body.text.split(/\s+/).filter(Boolean).length;
    console.log(`[API/polish] Input: ${inputWordCount} words | model: ${model} | targetLang: ${targetLanguage ?? 'same'}`);

    const systemPrompt = buildSystemPrompt(targetLanguage);

    const stream = await openai.chat.completions.create({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: body.text },
      ],
      stream: true,
    });

    const encoder = new TextEncoder();

    const readable = new ReadableStream({
      async start(controller) {
        try {
          for await (const chunk of stream) {
            const content = chunk.choices[0]?.delta?.content;
            if (content) {
              controller.enqueue(encoder.encode(content));
            }
          }
          controller.close();
        } catch (err) {
          controller.error(err);
        }
      },
    });

    return new Response(readable, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-cache',
      },
    });
  } catch (err) {
    console.error('[API/polish] Error:', err);
    const message = err instanceof Error ? err.message : 'Polishing failed';
    return Response.json({ error: message }, { status: 502 });
  }
}
