# API reference

VocaText exposes two HTTP endpoints. The browser UI is just one consumer of them —
you can call them directly from a script, a CLI, or another service.

Base URL is your deployment origin (`http://localhost:3000` in development).

- [Conventions](#conventions)
- [POST /api/transcribe](#post-apitranscribe)
- [POST /api/polish](#post-apipolish)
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

**Timeouts.** Both routes declare `maxDuration = 60`, so a single request has 60
seconds to complete. Some hosting tiers enforce a lower cap.

---

## POST /api/transcribe

Transcribes one audio file to text.

### Request

`Content-Type: multipart/form-data`

| Field | Type | Required | Description |
|---|---|---|---|
| `audio` | File | **Yes** | The audio file. Max **25 MB**. |
| `language` | string | No | ISO 639-1 code (`en`, `he`, `ja`, …) as a source-language hint. Omit for auto-detect. |

The `audio` field must be an actual file part — a string value is rejected with 400.

The 25 MB ceiling matches OpenAI's own per-file limit. VocaText's browser pipeline
targets 4 MB chunks, well under it; if you are calling this route directly with larger
files, split them yourself.

Supplying `language` measurably improves accuracy on short clips, heavily accented
speech, and audio that opens with silence or music — auto-detect only has the first
few seconds to work with. Valid codes are the `code` values in
[`src/lib/constants.ts`](../src/lib/constants.ts) (99 of them).

### Response

`200 OK`

```json
{ "text": "The full transcription of the submitted audio." }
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
| `429` | `Too many requests. Please try again shortly.` | Over 10 requests/minute |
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

It **will** add paragraph breaks at topic shifts, fix punctuation and sentence
boundaries, smooth grammatical awkwardness, and preserve technical terms, names, and
numbers verbatim.

It **will not** remove sentences or ideas, summarise or condense, drop words it
considers redundant, or add commentary and headers. The prompt additionally requires
output to be at least 95% of the input length.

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

## Rate limiting

Both routes apply a per-IP sliding-window limit, tracked independently per route:

| Route | Limit | Window |
|---|---|---|
| `/api/transcribe` | 10 requests | 60 seconds |
| `/api/polish` | 20 requests | 60 seconds |

Polish gets the higher budget because a single file produces more polish calls than
transcribe calls.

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
