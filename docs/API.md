# API reference

VocaText exposes four HTTP endpoints. The browser UI is just one consumer of them —
you can call them directly from a script, a CLI, or another service.

Base URL is your deployment origin (`http://localhost:3000` in development).

- [Conventions](#conventions)
- [POST /api/transcribe](#post-apitranscribe)
- [POST /api/polish](#post-apipolish)
- [POST /api/analyze](#post-apianalyze)
- [POST /api/ask](#post-apiask)
- [Rate limiting](#rate-limiting)
- [Error reference](#error-reference)
- [End-to-end example](#end-to-end-example)

---

## Conventions

**Authentication.** There is none. These routes are open to anyone who can reach the
deployment. The OpenAI key lives server-side and is never exposed, but that also means
anyone hitting your endpoint spends your credits. If you deploy publicly, put auth in
front of it — see
[DEPLOYMENT.md](DEPLOYMENT.md#before-you-expose-this-publicly).

**Errors.** Every failure except a mid-stream polish failure returns JSON:

```json
{ "error": "Human-readable description of what went wrong" }
```

**Status codes.**

| Code | Meaning |
|---|---|
| `200` | Success |
| `400` | Your request is malformed or exceeds an input limit |
| `429` | Rate limited — see the `Retry-After` header |
| `500` | The server is misconfigured (almost always a missing `OPENAI_API_KEY`) |
| `502` | The upstream OpenAI call failed |

The 500/502 split is deliberate: 500 is *your deployment's* problem, 502 is
*OpenAI's*. They need different responses.

**Timeouts.** All routes declare `maxDuration = 300`, so a single request has five
minutes to complete. Serverless tiers usually enforce a lower cap; running locally there is none.

---

## POST /api/transcribe

Transcribes one audio file to text.

### Request

`Content-Type: multipart/form-data`

| Field | Type | Required | Description |
|---|---|---|---|
| `audio` | File | **Yes** | The audio file. Max **25 MB**. |
| `model` | string | No | Overrides `TRANSCRIPTION_MODEL`. See the table below. |
| `language` | string | No | ISO 639-1 code (`en`, `he`, `ja`, …). Omit for auto-detect. |
| `context` | string | No | Free-form description of the recording. Improves ambiguous audio. |
| `keywords` | string (repeated) | No | Expected names and jargon. Repeat the field per term, up to 100. |

The `audio` field must be an actual file part — a string value is rejected with 400.

**Parameters are filtered by model.** Each model accepts a different set, and sending
an unsupported one is a hard 400, so the route drops anything the chosen model cannot
take rather than forwarding it:

| Model | `context` | `keywords` | Language field | Speaker labels |
|---|---|---|---|---|
| `gpt-transcribe` *(default)* | ✅ | ✅ | `languages` (array) | ✗ |
| `gpt-4o-transcribe-diarize` | ✗ | ✗ | — | ✅ |
| `gpt-4o-transcribe` | ✅ | ✗ | `language` | ✗ |
| `gpt-4o-mini-transcribe` | ✅ | ✗ | `language` | ✗ |
| `whisper-1` | ✅ | ✗ | `language` | ✗ |

An unrecognised model falls back to the most conservative set — it will work, just
without hints. Capabilities live in [`src/lib/models.ts`](../src/lib/models.ts).

The 25 MB ceiling matches OpenAI's own per-file limit. VocaText's browser pipeline
targets 10 MB chunks (~42 minutes), well under it; if you are calling this route
directly with larger files, split them yourself.

Supplying `language` measurably improves accuracy on short clips, heavily accented
speech, and audio that opens with silence or music — auto-detect only has the first
few seconds to work with. Valid codes are the `code` values in
[`src/lib/constants.ts`](../src/lib/constants.ts) (99 of them).

### Response

`200 OK`

```json
{ "text": "The full transcription of the submitted audio.", "speakers": [] }
```

With a diarizing model, `text` is rendered as labelled turns and `speakers` lists the
labels found. Consecutive segments from one speaker are merged, so a long turn reads
as a paragraph rather than a stutter of one-line labels:

```json
{
  "text": "Speaker A: So how did the migration go?\n\nSpeaker B: It slipped, and I flagged it twice.",
  "speakers": ["A", "B"]
}
```

### Example

```bash
curl -X POST http://localhost:3000/api/transcribe \
  -F "audio=@meeting.mp3" \
  -F "language=en"
```

Auto-detect — just omit the field:

```bash
curl -X POST http://localhost:3000/api/transcribe -F "audio=@interview.m4a"
```

```js
const form = new FormData();
form.append('audio', audioBlob, 'chunk_0.mp3');
form.append('language', 'en');           // optional

const res = await fetch('/api/transcribe', { method: 'POST', body: form });
if (!res.ok) throw new Error((await res.json()).error);
const { text } = await res.json();
```

### Errors

| Code | `error` message | Cause |
|---|---|---|
| `400` | `No audio file provided.` | `audio` missing, or not a file part |
| `400` | `File too large (N MB). Maximum is 25 MB.` | Over the size cap |
| `429` | `Too many requests. Please try again shortly.` | Over the per-minute limit |
| `500` | `Server misconfiguration: OPENAI_API_KEY is not set.` | No API key on the server |
| `502` | *(message forwarded from OpenAI)* | Upstream failure |

---

## POST /api/polish

Cleans up transcript text — paragraph breaks, punctuation, minor grammar — and
optionally translates it. **The response is a stream, not JSON.**

### Request

`Content-Type: application/json`

| Field | Type | Required | Description |
|---|---|---|---|
| `text` | string | **Yes** | Text to polish. Max **100,000 characters**. |
| `targetLanguage` | string | No | Translate the result into this language. A human-readable name (`"Spanish"`, `"Hebrew"`) works best, since it goes into the prompt verbatim. |
| `previousContext` | string | No | Tail of the preceding polished segment. Keeps style and terminology consistent across a seam; the model is told not to repeat it. |
| `model` | string | No | Overrides `POLISH_MODEL`. |

### Response

`200 OK`, `Content-Type: text/plain; charset=utf-8`, `Cache-Control: no-cache`

The body is the polished text streamed as it is generated. There is no JSON envelope
and no SSE framing — just raw UTF-8 text arriving in chunks.

> **Decode with `{ stream: true }`.** A multi-byte character can be split across two
> network chunks. `new TextDecoder().decode(value)` without the streaming flag will
> corrupt it — which you will hit immediately with any non-Latin `targetLanguage`.

### What the polish pass will and will not do

The system prompt is intentionally strict, because models asked to "clean up" text
tend to quietly summarise it.

It **will** remove pure disfluencies ("um", "uh", stutters, abandoned false starts),
add paragraph breaks at topic shifts and speaker changes, fix punctuation and sentence
boundaries, and preserve technical terms, names, numbers, and speaker labels verbatim.

It **will not** remove sentences or ideas, summarise or condense, drop hedges or
repetitions that carry meaning, or add commentary. It is also explicitly forbidden
from **softening or sanitising blunt, critical, or emotional statements**, and from
"correcting" the speaker's facts or reasoning — the record should say what was said.

**A truncation marker may be appended.** If the model stops because it hit its token
ceiling, the route appends `\n\n<<<VOCATEXT_TRUNCATED>>>` to the stream. Strip it and
treat the segment as incomplete; without this, truncation reads as a finished result.

The full prompt is in [`src/app/api/polish/route.ts`](../src/app/api/polish/route.ts)
and is worth reading before you change it.

### Example

```bash
curl -N -X POST http://localhost:3000/api/polish \
  -H "Content-Type: application/json" \
  -d '{"text":"so um today we are going to talk about uh three things first"}'
```

(`-N` disables curl's buffering so you see the stream arrive.)

With translation:

```bash
curl -N -X POST http://localhost:3000/api/polish \
  -H "Content-Type: application/json" \
  -d '{"text":"Good morning everyone.","targetLanguage":"Spanish"}'
```

```js
const res = await fetch('/api/polish', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ text, targetLanguage: 'Spanish' }),
});

if (!res.ok || !res.body) throw new Error((await res.json()).error);

const reader = res.body.getReader();
const decoder = new TextDecoder();
let polished = '';

for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  polished += decoder.decode(value, { stream: true });   // note the flag
  render(polished);
}
```

### Errors

| Code | `error` message | Cause |
|---|---|---|
| `400` | `Invalid request body.` | Body is not valid JSON |
| `400` | `No text provided.` | `text` missing or not a string |
| `400` | `Text exceeds maximum allowed length.` | Over 100,000 characters |
| `429` | `Too many requests. Please try again shortly.` | Over 20 requests/minute |
| `500` | `Server misconfiguration: OPENAI_API_KEY is not set.` | No API key on the server |
| `502` | *(message forwarded from OpenAI)* | Upstream failure before streaming began |

**Mid-stream failures behave differently.** Once headers are sent the status is
already `200`, so a later failure surfaces as the stream erroring out. Your reader
will throw on `read()`. Treat a truncated body as a failure, not a short result — if
you need certainty, compare the output length against the input as the prompt's 95%
rule does.

---

## POST /api/analyze

Indexes one transcript: title, summary, topics, key points, and — the useful part —
a strict relevance judgement against topics you describe in your own words.

### Request

`Content-Type: application/json`

| Field | Type | Required | Description |
|---|---|---|---|
| `text` | string | **Yes** | The transcript. Truncated at 400,000 characters. |
| `focus` | string[] | No | Up to 10 topics to test the recording against, in plain language. |
| `model` | string | No | Overrides `ANALYZE_MODEL`. |

### Response

`200 OK`, JSON:

```json
{
  "analysis": {
    "title": "Concerns About Review and On-Call",
    "summary": "The speaker disputes Daniela's assessment that their Kessler migration work was late...",
    "topics": ["performance review dispute", "on-call workload", "burnout"],
    "speakers": "One speaker, apparently an employee discussing feedback from Daniela",
    "keyPoints": ["Daniela said the speaker's Kessler migration work was late."],
    "sentiment": "tense",
    "matches": [
      {
        "focus": "burnout or workload complaints",
        "relevant": true,
        "confidence": "high",
        "evidence": "I have been carrying the on-call rotation basically alone since March"
      },
      { "focus": "budget planning", "relevant": false, "confidence": "high", "evidence": "" }
    ]
  }
}
```

`matches` always contains one entry per supplied `focus` topic, including the ones
that did not match — an explicit "no" is as useful as a "yes" when triaging.

The prompt instructs the model to be strict: a passing mention is not a discussion,
and anything marked relevant must carry a verbatim supporting quote.

```bash
curl -sX POST http://localhost:3000/api/analyze \
  -H "Content-Type: application/json" \
  -d '{"text":"...transcript...","focus":["disagreements with my manager"]}'
```

### Errors

| Code | Cause |
|---|---|
| `400` | `text` missing, or body is not valid JSON |
| `429` | Rate limited |
| `500` | `OPENAI_API_KEY` not set |
| `502` | Upstream failure, or the model did not return parseable JSON |

If a model rejects JSON mode, the route automatically retries without it — the
prompt demands JSON regardless, so this degrades rather than fails.

---

## POST /api/ask

Answers one question across many transcripts, with citations. **Streams.**

### Request

`Content-Type: application/json`

| Field | Type | Required | Description |
|---|---|---|---|
| `question` | string | **Yes** | The question. |
| `documents` | object[] | **Yes** | `{ id?, title?, text }`. At least one. |
| `model` | string | No | Overrides `ASK_MODEL`. |

Documents share a 600,000-character budget, divided evenly so one enormous recording
cannot crowd out the rest — for a "which of these mention X" question, breadth beats
depth. Anything trimmed is named in the prompt so the model can flag its answer as
potentially incomplete.

### Response

`200 OK`, `Content-Type: text/plain; charset=utf-8`, streamed. Same decoding rules as
[`/api/polish`](#post-apipolish) — use `{ stream: true }`.

The system prompt restricts the model to the supplied transcripts, requires a
`[Recording title]` citation on every claim, and forbids paraphrasing quotations or
softening blunt wording.

```bash
curl -sN -X POST http://localhost:3000/api/ask \
  -H "Content-Type: application/json" \
  -d '{"question":"Which recordings describe a problem with a manager?","documents":[{"title":"Voice memo 12 March","text":"..."}]}'
```

### Errors

| Code | Cause |
|---|---|
| `400` | `question` empty, or `documents` empty/missing `text` |
| `429` | Rate limited |
| `500` | `OPENAI_API_KEY` not set |
| `502` | Upstream failure before streaming began |

---

## Rate limiting

Both routes apply a per-IP sliding-window limit, tracked independently per route:

| Route | Limit | Window | Env override |
|---|---|---|---|
| `/api/transcribe` | 120 requests | 60 seconds | `RATE_LIMIT_TRANSCRIBE_PER_MIN` |
| `/api/polish`, `/api/analyze`, `/api/ask` | 120 requests | 60 seconds | `RATE_LIMIT_POLISH_PER_MIN` |

The defaults are deliberately generous — VocaText is designed to run locally against
your own key, where the only caller is you, and a batch of fifteen recordings fires a
lot of requests. Lower them if anyone else can reach the deployment.

A limited response is `429` with a `Retry-After` header in **seconds**:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 42
Content-Type: application/json

{ "error": "Too many requests. Please try again shortly." }
```

Client IP is taken from `x-forwarded-for` (first entry), then `x-real-ip`, then
`'unknown'` — meaning all unidentifiable clients share one bucket.

> **This is per-process memory.** On serverless, each instance keeps its own counters
> and they reset on cold start, so the effective limit is roughly *instances × limit*.
> It is a speed bump, not a quota. See
> [DEPLOYMENT.md](DEPLOYMENT.md#rate-limiting-in-production) for a shared-store
> replacement.

To change the numbers, edit the `checkRateLimit` calls at the top of each route —
see [CONFIGURATION.md](CONFIGURATION.md#rate-limits).

---

## Error reference

Every error string the API can produce, and what to do about it:

| Message | Fix |
|---|---|
| `No audio file provided.` | Send `audio` as a file part in `multipart/form-data`, not a string |
| `File too large (N MB). Maximum is 25 MB.` | Split the audio, or compress it harder |
| `No text provided.` | Include a non-empty string `text` field |
| `Invalid request body.` | Send valid JSON and `Content-Type: application/json` |
| `Text exceeds maximum allowed length.` | Split into segments under 100,000 characters |
| `Too many requests. Please try again shortly.` | Wait `Retry-After` seconds |
| `Server misconfiguration: OPENAI_API_KEY is not set.` | Set the key in `.env.local` (dev) or your host's env vars, then restart |
| Anything else with `502` | Forwarded from OpenAI — check your quota, billing, and model access |

More diagnosis in [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

---

## End-to-end example

Transcribing a file with `curl` and `jq`, exactly as the browser does it minus the
chunking:

```bash
curl -s -X POST http://localhost:3000/api/transcribe -F "audio=@talk.mp3" \
  | jq -r .text > raw.txt
```

```bash
curl -sN -X POST http://localhost:3000/api/polish \
  -H "Content-Type: application/json" \
  --data "$(jq -Rs '{text: .}' < raw.txt)" > polished.txt
```

The `jq -Rs '{text: .}'` step reads the file as a raw string and JSON-encodes it,
which handles quotes and newlines correctly.

For files over 4 MB you need the chunking logic too — read
[`src/lib/audio-processor.ts`](../src/lib/audio-processor.ts), or let the browser UI
do it.

---

Next: [Configuration](CONFIGURATION.md) · [Architecture](ARCHITECTURE.md) · [Troubleshooting](TROUBLESHOOTING.md)
