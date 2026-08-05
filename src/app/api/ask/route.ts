import { getOpenAIClient } from '@/lib/openai';
import { checkRateLimit, getClientIP, polishLimit } from '@/lib/rate-limit';
import {
  DEFAULT_ASK_MODEL,
  DEFAULT_ASK_EFFORT,
  buildChatParams,
  effortFromEnv,
} from '@/lib/models';

export const maxDuration = 300;

/**
 * Total transcript characters packed into one question. Generous, because the
 * whole point is asking across a dozen recordings at once, but bounded so a
 * large library cannot silently blow the context window.
 */
const MAX_TOTAL_CHARS = 600_000;

const SYSTEM_PROMPT = `You answer questions about a collection of transcribed recordings.

Rules:
- Answer ONLY from the supplied transcripts. If they do not contain the answer, say so plainly. Never fill gaps from general knowledge.
- Cite every claim with the recording title in square brackets, for example [Team sync, 12 March].
- When a question asks which recordings discuss something, list them explicitly and quote a short verbatim excerpt from each as evidence.
- Quote exactly. Do not paraphrase a quotation, and do not soften wording that is blunt, critical, or emotional.
- If the evidence is ambiguous or thin, say that rather than overstating it — but still surface it. The reader is trying to find what to review, so a weak lead flagged as weak is more useful than silence.
- If a recording is only partially included, note that your answer may be incomplete for it.

Be direct and concrete. No preamble.`;

interface Doc {
  id?: string;
  title?: string;
  text?: string;
}

export async function POST(request: Request) {
  const ip = getClientIP(request);
  const { allowed, retryAfterMs } = checkRateLimit(`ask:${ip}`, polishLimit(), 60_000);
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

  let body: { question?: string; documents?: Doc[]; model?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid request body.' }, { status: 400 });
  }

  if (!body.question || typeof body.question !== 'string' || !body.question.trim()) {
    return Response.json({ error: 'No question provided.' }, { status: 400 });
  }

  const docs = (Array.isArray(body.documents) ? body.documents : []).filter(
    (d): d is Doc => !!d && typeof d.text === 'string' && d.text.trim().length > 0,
  );

  if (docs.length === 0) {
    return Response.json({ error: 'No transcripts provided.' }, { status: 400 });
  }

  // Share the budget evenly so one enormous recording cannot crowd out the rest
  // — for a "which of these mention X" question, breadth matters more than depth.
  const perDoc = Math.floor(MAX_TOTAL_CHARS / docs.length);
  const truncated: string[] = [];

  const packed = docs
    .map((d, i) => {
      const title = (d.title || `Recording ${i + 1}`).slice(0, 120);
      const full = d.text!.trim();
      const body = full.length > perDoc ? full.slice(0, perDoc) : full;
      if (full.length > perDoc) truncated.push(title);
      return `=== RECORDING: ${title} ===\n${body}`;
    })
    .join('\n\n');

  const model = body.model || process.env.ASK_MODEL || DEFAULT_ASK_MODEL;

  try {
    console.log(
      `[API/ask] ${docs.length} recording(s) | ${packed.length} chars | model: ${model}` +
        (truncated.length ? ` | truncated: ${truncated.length}` : ''),
    );

    const notice = truncated.length
      ? `\n\nNOTE: these recordings were truncated to fit and may be incomplete: ${truncated.join('; ')}.`
      : '';

    const chatParams = buildChatParams(model, {
      maxOutputTokens: 4000,
      deterministic: true,
      effort: effortFromEnv('ASK_EFFORT', DEFAULT_ASK_EFFORT),
    });

    const stream = await openai.chat.completions.create({
      model,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: `TRANSCRIPTS:\n\n${packed}${notice}\n\n---\n\nQUESTION: ${body.question.trim()}`,
        },
      ],
      stream: true,
      ...chatParams,
    });

    const encoder = new TextEncoder();

    const readable = new ReadableStream({
      async start(controller) {
        try {
          for await (const chunk of stream) {
            const content = chunk.choices[0]?.delta?.content;
            if (content) controller.enqueue(encoder.encode(content));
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
    console.error('[API/ask] Error:', err);
    const message = err instanceof Error ? err.message : 'Question failed';
    const status =
      typeof (err as { status?: number }).status === 'number'
        ? (err as { status: number }).status
        : 502;
    return Response.json({ error: message }, { status: status === 429 ? 429 : 502 });
  }
}
