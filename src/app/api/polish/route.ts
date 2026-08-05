import { getOpenAIClient } from '@/lib/openai';
import { checkRateLimit, getClientIP, polishLimit } from '@/lib/rate-limit';
import {
  DEFAULT_POLISH_MODEL,
  DEFAULT_POLISH_EFFORT,
  buildChatParams,
  effortFromEnv,
} from '@/lib/models';
import { TRUNCATION_SENTINEL } from '@/lib/constants';

export const maxDuration = 300;

const MAX_TEXT_LENGTH = 100_000;
const MAX_CONTEXT_CHARS = 1500;

/**
 * The previous version of this prompt claimed filler words had "already been
 * removed". Nothing in the pipeline does that — raw speech-to-text output still
 * contains every "um" and false start. Telling the model its input was already
 * clean discouraged it from editing while leaving the actual disfluencies in
 * place, which is the worst of both outcomes.
 */
const BASE_SYSTEM_PROMPT = `You are a transcription editor. You receive a SEGMENT of a raw, automatically generated transcript. It has NOT been cleaned: it still contains filler words, stutters, false starts, and imperfect punctuation.

Your job is to make it readable WITHOUT losing anything that was said.

You MUST:
- Preserve every statement, claim, question, example, name, number, date, and detail.
- Keep the speaker's own wording wherever it is intelligible. Do not paraphrase.
- Output the ENTIRE segment. Never stop early, never skip ahead, never merge distinct points.
- Preserve any speaker labels (for example "Speaker A:") exactly as they appear.

You SHOULD:
- Remove pure disfluencies only: "um", "uh", "er", stutters, and abandoned false starts that the speaker immediately restated.
- Add paragraph breaks where the topic shifts, and at every change of speaker.
- Fix punctuation, capitalisation, and sentence boundaries.
- Keep the same language as the input.

You MUST NOT:
- Summarise, condense, or shorten. This is the most common failure mode. Do not do it.
- Remove hedges, repetitions, digressions, or asides that carry meaning. Only pure disfluencies go.
- Soften, sanitise, neutralise, or reword statements that are blunt, emotional, critical, or negative. Record exactly what was said, in the tone it was said.
- Correct the speaker's facts, opinions, or reasoning, even if you believe they are wrong.
- Add commentary, headings, notes, or explanations of your own.

Output ONLY the edited transcript text.`;

function buildSystemPrompt(targetLanguage?: string): string {
  if (!targetLanguage) return BASE_SYSTEM_PROMPT;

  return `${BASE_SYSTEM_PROMPT}

ADDITIONAL INSTRUCTION — TRANSLATION:
After editing, translate the ENTIRE result into ${targetLanguage}.
- The final output must be ENTIRELY in ${targetLanguage}.
- Preserve all meaning, structure, paragraph breaks, speaker labels, and technical terms.
- Preserve tone precisely, including bluntness or hostility. Do not make the speaker sound more polite than they were.
- Do NOT output the original language text — only the translated version.`;
}

export async function POST(request: Request) {
  const ip = getClientIP(request);
  const { allowed, retryAfterMs } = checkRateLimit(`polish:${ip}`, polishLimit(), 60_000);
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

  let body: { text?: string; targetLanguage?: string; previousContext?: string; model?: string };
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

  const model = body.model || process.env.POLISH_MODEL || DEFAULT_POLISH_MODEL;

  try {
    const inputWordCount = body.text.split(/\s+/).filter(Boolean).length;
    console.log(
      `[API/polish] Input: ${inputWordCount} words | model: ${model} | ` +
        `targetLang: ${targetLanguage ?? 'same'} | context: ${body.previousContext ? 'yes' : 'no'}`,
    );

    const messages: { role: 'system' | 'user' | 'assistant'; content: string }[] = [
      { role: 'system', content: buildSystemPrompt(targetLanguage) },
    ];

    // Carry the tail of the previous segment so paragraph flow, terminology, and
    // (for translation) word choice stay consistent across segment boundaries.
    if (typeof body.previousContext === 'string' && body.previousContext.trim()) {
      const tail = body.previousContext.trim().slice(-MAX_CONTEXT_CHARS);
      messages.push({
        role: 'user',
        content:
          'For continuity only — this is the end of the PRECEDING segment, already edited. ' +
          'Match its style and terminology, and continue seamlessly from it. ' +
          'Do NOT repeat any of it in your output.\n\n' +
          `"""\n${tail}\n"""`,
      });
      messages.push({
        role: 'assistant',
        content: 'Understood. Send the next segment and I will continue from there without repeating it.',
      });
    }

    messages.push({ role: 'user', content: body.text });

    // Output can legitimately exceed input (translation into token-heavy
    // scripts inflates 2-3x), so budget generously off the input size.
    const estimatedTokens = Math.ceil(body.text.length / 3);
    // Polish is reformatting, not judgement. Deliberation buys nothing here and
    // costs latency on every segment of every recording.
    const chatParams = buildChatParams(model, {
      maxOutputTokens: Math.min(Math.max(estimatedTokens * 2, 2000), 32_000),
      deterministic: true,
      effort: effortFromEnv('POLISH_EFFORT', DEFAULT_POLISH_EFFORT),
    });

    const stream = await openai.chat.completions.create({
      model,
      messages,
      stream: true,
      ...chatParams,
    });

    const encoder = new TextEncoder();
    let truncated = false;
    let emitted = 0;

    const readable = new ReadableStream({
      async start(controller) {
        try {
          for await (const chunk of stream) {
            const choice = chunk.choices[0];
            const content = choice?.delta?.content;
            if (content) {
              emitted += content.length;
              controller.enqueue(encoder.encode(content));
            }
            // The last chunk carries why generation stopped. "length" means the
            // model was cut off mid-transcript — silent data loss unless we say so.
            if (choice?.finish_reason && choice.finish_reason !== 'stop') {
              if (choice.finish_reason === 'length') truncated = true;
            }
          }

          if (truncated) {
            console.warn(
              `[API/polish] TRUNCATED after ${emitted} chars — model hit the token ceiling.`,
            );
            controller.enqueue(encoder.encode(TRUNCATION_SENTINEL));
          } else {
            console.log(`[API/polish] Completed: ${emitted} chars emitted.`);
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
    const status =
      typeof (err as { status?: number }).status === 'number'
        ? (err as { status: number }).status
        : 502;
    return Response.json({ error: message }, { status: status === 429 ? 429 : 502 });
  }
}
