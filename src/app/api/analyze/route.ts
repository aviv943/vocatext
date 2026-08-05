import { getOpenAIClient } from '@/lib/openai';
import { checkRateLimit, getClientIP, polishLimit } from '@/lib/rate-limit';
import {
  DEFAULT_ANALYZE_MODEL,
  DEFAULT_ANALYZE_EFFORT,
  buildChatParams,
  effortFromEnv,
} from '@/lib/models';

export const maxDuration = 300;

const MAX_TEXT_LENGTH = 400_000;

/**
 * This prompt frames the job as TRIAGE, not adjudication, and that framing is
 * load-bearing.
 *
 * An earlier version said "Be strict: a passing mention is not a discussion."
 * Measured against a transcript where a manager problem was only implied — a
 * reassignment right after a heated disagreement, with no one ever using the
 * word "unfair" — that prompt was unstable: it found the match at low effort,
 * missed it at medium, and found it again at high. Raising reasoning effort
 * amplified the strictness instruction, so the model deliberated its way into
 * rejecting real matches because nothing was stated outright.
 *
 * Reframing around "would someone investigating this want to read it?" made the
 * result stable across every effort level and raised confidence, while a control
 * transcript on an unrelated subject still correctly failed to match.
 *
 * The asymmetry is the point: a missed recording is never reviewed, while a
 * false positive costs seconds. The prompt says so explicitly.
 */
const SYSTEM_PROMPT = `You are a transcript analyst helping someone work out which of their recordings are worth reviewing. They have many recordings, they do not remember what is in them, and they cannot listen to them all.

First, produce a factual index entry: what was actually discussed, in the transcript's own terms. Never invent detail that is not present.

Then, for each FOCUS TOPIC, decide: would someone investigating this topic want to read this recording?

Mark "relevant": true when the recording contains material bearing on the topic — including when it is implied, oblique, or described without ever being named. People rarely state these things plainly. A reassignment immediately after a disagreement bears on "unfair treatment" even if nobody uses that phrase. A tense exchange about workload bears on "problems with a manager" even if no complaint is made explicitly.

Mark "relevant": false only when there is genuinely nothing bearing on the topic. A single incidental phrase that happens to share a word with the topic, but carries none of its substance, is not relevant.

ERR TOWARD INCLUSION. A missed recording never gets reviewed at all. A false positive costs a few seconds of reading. When you are genuinely torn, mark it relevant with low confidence and let the evidence speak for itself.

Express your certainty through "confidence", never by flipping "relevant" to false:
- high: explicit and unambiguous
- medium: clearly implied, or stated indirectly
- low: suggestive, worth a look, but could be innocent

Always quote a short verbatim excerpt as evidence for anything marked relevant. Quote exactly; never paraphrase, and never soften wording that is blunt or critical.

Respond with ONLY a JSON object in exactly this shape:

{
  "title": "short descriptive title, max 8 words",
  "summary": "2-4 sentences on what this recording is actually about",
  "topics": ["specific topic", "another topic"],
  "speakers": "who appears to be speaking and their apparent roles, or 'unclear'",
  "keyPoints": ["notable concrete point", "another"],
  "sentiment": "neutral | tense | friendly | mixed",
  "matches": [
    {
      "focus": "the focus topic exactly as given",
      "relevant": true,
      "confidence": "high | medium | low",
      "evidence": "short verbatim quote from the transcript, or empty string"
    }
  ]
}

Include one entry in "matches" for every focus topic supplied. If none were supplied, use an empty array.`;

export async function POST(request: Request) {
  const ip = getClientIP(request);
  const { allowed, retryAfterMs } = checkRateLimit(`analyze:${ip}`, polishLimit(), 60_000);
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

  let body: { text?: string; focus?: string[]; model?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid request body.' }, { status: 400 });
  }

  if (!body.text || typeof body.text !== 'string') {
    return Response.json({ error: 'No text provided.' }, { status: 400 });
  }

  const text = body.text.slice(0, MAX_TEXT_LENGTH);
  const focus = Array.isArray(body.focus)
    ? body.focus.filter((f): f is string => typeof f === 'string' && f.trim().length > 0).slice(0, 10)
    : [];

  const model = body.model || process.env.ANALYZE_MODEL || DEFAULT_ANALYZE_MODEL;

  const userContent =
    (focus.length
      ? `FOCUS TOPICS:\n${focus.map((f) => `- ${f}`).join('\n')}\n\n`
      : 'FOCUS TOPICS: none\n\n') + `TRANSCRIPT:\n${text}`;

  const effort = effortFromEnv('ANALYZE_EFFORT', DEFAULT_ANALYZE_EFFORT);
  const chatParams = buildChatParams(model, {
    maxOutputTokens: 3000,
    deterministic: true,
    effort,
  });

  async function callModel(withJsonMode: boolean) {
    return openai!.chat.completions.create({
      model,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userContent },
      ],
      ...(withJsonMode ? { response_format: { type: 'json_object' as const } } : {}),
      ...chatParams,
    });
  }

  try {
    console.log(
      `[API/analyze] ${text.length} chars | model: ${model} | effort: ${effort} | ` +
        `focus: ${focus.length} topic(s)`,
    );

    let completion;
    try {
      completion = await callModel(true);
    } catch (err) {
      // Not every model accepts JSON mode. The prompt already demands JSON, so
      // retrying without it is a safe degradation rather than a failure.
      const msg = err instanceof Error ? err.message : '';
      if (/response_format|json/i.test(msg)) {
        console.warn('[API/analyze] JSON mode rejected, retrying without it.');
        completion = await callModel(false);
      } else {
        throw err;
      }
    }

    const choice = completion.choices[0];
    const raw = choice?.message?.content ?? '';

    if (choice?.finish_reason === 'length') {
      console.warn('[API/analyze] Response hit the token ceiling; JSON may be incomplete.');
    }

    // Models occasionally wrap JSON in a fenced block despite instructions.
    const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');

    let parsed: unknown;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      // Last resort: pull the outermost brace-delimited object out of the text.
      const start = cleaned.indexOf('{');
      const end = cleaned.lastIndexOf('}');
      if (start === -1 || end <= start) {
        console.error('[API/analyze] Could not parse model output as JSON.');
        return Response.json(
          { error: 'The model did not return valid JSON. Try a different analyze model.' },
          { status: 502 },
        );
      }
      try {
        parsed = JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return Response.json(
          { error: 'The model did not return valid JSON. Try a different analyze model.' },
          { status: 502 },
        );
      }
    }

    return Response.json({ analysis: parsed });
  } catch (err) {
    console.error('[API/analyze] Error:', err);
    const message = err instanceof Error ? err.message : 'Analysis failed';
    const status =
      typeof (err as { status?: number }).status === 'number'
        ? (err as { status: number }).status
        : 502;
    return Response.json({ error: message }, { status: status === 429 ? 429 : 502 });
  }
}
