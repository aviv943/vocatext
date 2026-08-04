# Architecture

How VocaText is put together, and why each decision was made the way it was.

If you want to *build* this rather than read about it, start with
[TUTORIAL.md](TUTORIAL.md) instead — it covers the same ground constructively.

- [The core idea](#the-core-idea)
- [System overview](#system-overview)
- [Layer 1 — the browser pipeline](#layer-1--the-browser-pipeline)
- [Layer 2 — the API routes](#layer-2--the-api-routes)
- [Layer 3 — the UI](#layer-3--the-ui)
- [Data flow, end to end](#data-flow-end-to-end)
- [Design decisions and trade-offs](#design-decisions-and-trade-offs)
- [Error handling philosophy](#error-handling-philosophy)
- [Security model](#security-model)
- [Where the bodies are buried](#where-the-bodies-are-buried)

---

## The core idea

A one-hour lecture recorded as 1080p video is somewhere around 1–2 GB. The speech
inside it, encoded as mono 16 kHz 32 kbps MP3, is about 14 MB.

That is a ~100× reduction, and crucially it is **lossless with respect to the task**:
speech recognition models downsample to 16 kHz mono internally anyway, so throwing
away the video track, the second audio channel, and everything above 8 kHz costs you
essentially no transcription accuracy.

Every architectural decision in VocaText follows from doing that reduction **on the
client, before the upload**:

- No large uploads, so no upload progress bars, no resumable-upload machinery, no
  multi-gigabyte request bodies.
- No server-side transcoding, so no FFmpeg binary on the server, no job queue, no
  worker pool, no temp-file cleanup.
- No storage, so no bucket, no lifecycle policy, no deletion endpoint, and no
  privacy question about what happens to the user's media.

What remains is a stateless Next.js app with two thin API routes. It fits on a free
hosting tier and has no operational surface to speak of.

## System overview

```mermaid
graph TB
    subgraph Browser
        UI[page.tsx<br/>UI + state]
        HOOK[use-transcription.ts<br/>pipeline orchestration]
        PROC[audio-processor.ts<br/>FFmpeg.wasm]
        UI <--> HOOK
        HOOK --> PROC
    end

    subgraph "Next.js server"
        T[/api/transcribe/]
        P[/api/polish/]
        RL[rate-limit.ts]
        CL[openai.ts]
        T --> RL
        P --> RL
        T --> CL
        P --> CL
    end

    subgraph External
        CDN[unpkg CDN<br/>ffmpeg-core.wasm]
        AI[OpenAI API]
    end

    PROC -.downloads once.-> CDN
    HOOK -->|multipart audio| T
    HOOK -->|JSON text| P
    CL --> AI
```

Three layers, each with one job:

| Layer | Files | Responsibility |
|---|---|---|
| **Browser pipeline** | `lib/audio-processor.ts`, `hooks/use-transcription.ts` | Turn a file into text. Owns all orchestration. |
| **API routes** | `app/api/*/route.ts`, `lib/openai.ts`, `lib/rate-limit.ts` | Guard the API key, validate input, proxy to OpenAI. |
| **UI** | `app/page.tsx`, `components/*` | Render state. Almost no logic. |

Note what is *not* in that table: there is no state management library, no server
state, no cache layer, and no database. The single source of truth is one `useState`
object inside `useTranscription`.

## Layer 1 — the browser pipeline

### `lib/audio-processor.ts`

A class wrapper around `@ffmpeg/ffmpeg` with three public methods: `initialize`,
`process`, and `terminate`.

**Loading.** FFmpeg's WASM core is ~30 MB and is not bundled with the app — it is
fetched from `unpkg.com` at runtime and pinned to version `0.12.6`:

```ts
const CORE_VERSION = '0.12.6';
const CORE_BASE_URL = `https://unpkg.com/@ffmpeg/core@${CORE_VERSION}/dist/umd`;
```

The `.js` core is loaded with the library's own `toBlobURL` helper. The `.wasm` file
is fetched by a local `fetchBlobURL` helper instead, for one reason: it reads
`Content-Length` and streams the body through a reader so it can report **real
download progress** to the UI. A 30 MB silent wait is a bad first impression; a
progress bar is not. If `Content-Length` is missing, it degrades gracefully to a
single `arrayBuffer()` call with no progress.

Both blob URLs are revoked immediately after `ffmpeg.load()` returns, so the 30 MB
does not sit pinned in memory twice.

**Transcoding.** The file is written into FFmpeg's in-memory virtual filesystem and
re-encoded with a fixed command:

```ts
await ffmpeg.exec([
  '-i', inputName,
  '-vn',                                  // drop video entirely
  '-ac', String(AUDIO_CONFIG.channels),   // 1 — mono
  '-ar', String(AUDIO_CONFIG.sampleRate), // 16000 Hz
  '-b:a', AUDIO_CONFIG.bitrate,           // 32k
  '-f', AUDIO_CONFIG.format,              // mp3
  outputName,
]);
```

The input filename keeps the original extension (`input.mp4`, `input.m4a`, …) because
FFmpeg uses it as a demuxer hint. The exit code is checked explicitly — a non-zero
code throws, and the last 20 lines of FFmpeg log output are dumped to the console,
because "audio processing failed" with no context is untriageable.

**Chunking.** The compressed output is compared against `CHUNK_CONFIG.maxSizeBytes`
(4 MB). Under it, the blob is returned as a single-element array and the split path
never runs.

Over it, `split()` derives duration arithmetically rather than by probing:

```ts
const bytesPerSecond = (parseInt(AUDIO_CONFIG.bitrate) * 1000) / 8;  // 4000 B/s
const totalDuration  = totalSize / bytesPerSecond;
const numChunks      = Math.ceil(totalSize / CHUNK_CONFIG.maxSizeBytes);
const chunkDuration  = Math.ceil(totalDuration / numChunks) + 2;     // +2s overlap
```

This works precisely *because* the bitrate is constant and known — we encoded it
ourselves one step earlier. At 32 kbps CBR, 4000 bytes is exactly one second, so file
size is a reliable proxy for duration and no `ffprobe` round trip is needed.

Each chunk starts at `i * (chunkDuration - 2)`, giving a **2-second overlap** with its
predecessor. Cutting audio on an exact boundary reliably slices a word in half and the
model then mis-hears both halves; a small overlap trades a rare duplicated phrase for
never losing one. Chunks are extracted with `-c:a copy`, so the split is a stream copy
with no re-encode — fast, and no generational quality loss.

Each chunk is deleted from the virtual filesystem right after it is read out, so peak
memory stays at roughly one chunk rather than the whole file.

### `hooks/use-transcription.ts`

The orchestrator, and the only place in the app with real control flow. It exposes
`{ state, transcribe, cancel, reset }`.

State is a single flat object driven by a `step` discriminator:

```
idle → initializing → processing → transcribing → polishing → complete
                                                             ↘ error
```

`transcribe()` runs the whole pipeline in one async function:

1. `processor.initialize(onProgress)` — load WASM.
2. `processor.process(file, onProgress)` — transcode and chunk.
3. Loop over chunks → `POST /api/transcribe` → collect `parts[]`.
4. `splitForPolishing(parts)` — regroup into ≤2000-word segments.
5. Loop over segments → `POST /api/polish` → read the stream, appending to
   `polishedText` and calling `patch()` on every chunk so React re-renders live.

**Why re-group between steps 3 and 4.** Audio chunks are sized for the *transcription*
limit (4 MB of audio). Polish segments are sized for the *model's* attention (~2000
words). Those are unrelated constraints, and a one-to-one mapping would be wrong in
both directions: a dense 4 MB chunk can exceed a comfortable prompt size, while three
sparse chunks might fit in one. `splitForPolishing` packs whole chunk transcripts into
segments greedily and never splits mid-chunk, so segment boundaries always land on a
boundary the transcript already had.

**Cancellation** uses a single `AbortController` whose signal is passed to every
`fetch`. `cancel()` aborts it and calls `processor.terminate()`, which kills the
FFmpeg worker. The `catch` block opens with `if (signal.aborted) return;` so a
deliberate cancel never renders as an error — the most common way this pattern is got
wrong.

**Streaming reads** use `TextDecoder` with `{ stream: true }`, which is required
rather than cosmetic: a multi-byte UTF-8 character can be split across two network
chunks, and stateless decoding would corrupt it. This matters directly here, since
translation output is frequently non-Latin.

## Layer 2 — the API routes

Both routes are deliberately thin. They exist for exactly one reason — **the OpenAI
key must never reach the browser** — and every line in them earns its place.

Both follow the same shape:

```
rate limit → client available? → validate input → call OpenAI → shape response
```

### `POST /api/transcribe`

- Rate limit: **10 requests / 60 s per IP**.
- Rejects anything that is not a `File`, and anything over **25 MB** (the API's own
  per-file limit — checked here so an oversized request fails fast and locally rather
  than after a slow upload to OpenAI).
- Optional `language` field is forwarded as a hint. Omitting it means auto-detect.
- Returns `{ text }` on success; `{ error }` with 400/429/500/502 otherwise.

The distinction between **500 and 502** is intentional: 500 means *this deployment is
misconfigured* (no API key), 502 means *the upstream call failed*. They need different
fixes, so they get different codes.

### `POST /api/polish`

- Rate limit: **20 requests / 60 s per IP** (higher than transcribe, because one file
  produces more polish calls than transcribe calls).
- Rejects text over **100,000 characters**.
- Builds a system prompt, optionally extended with a translation instruction.
- Calls chat completions with `stream: true` and pipes the deltas into a
  `ReadableStream` returned as `text/plain; charset=utf-8` with `Cache-Control: no-cache`.

**The prompt is load-bearing.** Read it in
[`src/app/api/polish/route.ts`](../src/app/api/polish/route.ts). Told to "clean up"
a transcript, models reliably start summarising — dropping the repetition and asides
that make speech feel human, and sometimes whole paragraphs. The prompt fights this on
three fronts: an explicit `MUST` list ("Output ALL sentences"), a measurable floor
("at LEAST 95% of the input length"), and a `MUST NOT` list that names the specific
failure ("Remove words you consider redundant — they are intentional").

Translation is appended as an additional instruction rather than a separate API call.
One pass is cheaper, and it avoids the quality loss of polishing text in one language
and then translating the polished result.

### `lib/openai.ts`

A lazily-initialised singleton that returns `null` — rather than throwing — when
`OPENAI_API_KEY` is unset:

```ts
export function getOpenAIClient(): OpenAI | null {
  if (_client) return _client;
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;
  _client = new OpenAI({ apiKey });
  return _client;
}
```

Two properties fall out of this. Construction is deferred to first request, so a build
never fails for want of a runtime secret. And a missing key produces a clear
`500 Server misconfiguration` at the route rather than a module-level crash that takes
the whole app down.

### `lib/rate-limit.ts`

A sliding-window limiter over an in-process `Map<string, number[]>`. Each key holds
the timestamps of recent requests; on each call, timestamps outside the window are
filtered out and the survivors are counted. Stale keys are swept at most once a minute
to bound memory.

Keys are namespaced per route (`transcribe:${ip}`, `polish:${ip}`) so the two budgets
are independent. Client IP is read from `x-forwarded-for` (first entry), falling back
to `x-real-ip`, then `'unknown'`.

**Know its limits.** This is per-process memory. On a single long-running server it
works exactly as written. On serverless, each instance keeps its own counters, so the
effective limit is roughly *N instances × the configured limit*, and counters reset on
cold start. It is a speed bump against casual abuse, not a quota system. Swapping in
Redis is a contained change — the function signature is designed for it. See
[DEPLOYMENT.md](DEPLOYMENT.md#rate-limiting-in-production).

Note also that `x-forwarded-for` is client-controllable unless a trusted proxy
overwrites it. Behind Vercel or a correctly configured nginx it is trustworthy; on a
naked origin it is not.

## Layer 3 — the UI

Four presentational components and one page. The page owns two pieces of local state
(source and target language) and delegates everything else to the hook.

| Component | Responsibility | Notable detail |
|---|---|---|
| `upload-zone.tsx` | Drag-drop + file picker | Validates size and extension *before* invoking the pipeline, so bad input never starts a 30 MB WASM download. Keyboard accessible via `role="button"` + Enter handling. |
| `language-selector.tsx` | Source / output pickers | Source defaults to `auto`, output to `same` — the sentinel values from `constants.ts`. |
| `progress-tracker.tsx` | Four-stage progress | Derives done/active/pending from a numeric `STEP_ORDER` map, so ordering lives in one place. |
| `transcription-result.tsx` | Raw/polished toggle, copy, download | Clipboard write falls back to the legacy `execCommand` path when the async Clipboard API is unavailable (non-HTTPS origins, older Safari). |

Rendering is a straight switch on `state.step`, which is why the UI has essentially no
bugs of its own: there is no way to render a combination of states the pipeline cannot
produce.

## Data flow, end to end

```mermaid
sequenceDiagram
    participant U as User
    participant P as page.tsx
    participant H as useTranscription
    participant A as AudioProcessor
    participant T as /api/transcribe
    participant O as OpenAI
    participant PL as /api/polish

    U->>P: drop file
    P->>H: transcribe(file, languages)
    H->>A: initialize()
    A->>A: fetch ffmpeg core + wasm (progress)
    H->>A: process(file)
    A->>A: transcode to 16 kHz mono MP3
    A->>A: split if > 4 MB
    A-->>H: Blob[]

    loop each chunk
        H->>T: multipart audio + language
        T->>O: audio.transcriptions.create
        O-->>T: text
        T-->>H: { text }
    end

    H->>H: join parts -> rawText
    H->>H: regroup into <=2000-word segments

    loop each segment
        H->>PL: { text, targetLanguage? }
        PL->>O: chat.completions (stream)
        O-->>PL: token deltas
        PL-->>H: streamed text/plain
        H->>P: patch(polishedText) per chunk
        P-->>U: live-updating transcript
    end

    H->>P: step = complete
```

## Design decisions and trade-offs

Each of these was a real fork in the road.

**Client-side FFmpeg instead of server-side.**
*Chose:* WASM in the browser. *Cost:* ~30 MB first-load download; transcoding speed is
hostage to the user's CPU; no fallback for a device that cannot handle it. *Bought:*
no upload of the original file, no server compute, no storage, no queue, and a
genuinely meaningful privacy property. For a tool people point at personal recordings,
that last one decided it.

**Fixed 32 kbps mono 16 kHz instead of adaptive encoding.**
*Chose:* one hard-coded profile. *Cost:* no tuning for unusual material such as music
or heavily overlapped speakers. *Bought:* a known constant bitrate, which is what makes
size-based duration math exact and removes the need to probe the file. Adaptive
encoding would force a probe step for a benefit that speech models cannot perceive.

**Two-pass transcribe-then-polish instead of one pass.**
*Chose:* separate passes. *Cost:* a second round of API calls and tokens. *Bought:*
the raw transcript is preserved and shown to the user, polish can be swapped or
disabled independently, and the polish model can be a cheap one while transcription
stays accurate. Users who want to see exactly what was said keep that option.

**Streaming polish instead of awaiting the full response.**
*Chose:* stream. *Cost:* the route cannot inspect or post-process the output; errors
mid-stream cannot be converted into a clean JSON error. *Bought:* text appears within
a second instead of after 30. On a long segment this is the difference between a tool
that feels responsive and one that feels broken.

**Segmenting polish at ~2000 words.**
*Chose:* many small requests. *Cost:* the model cannot see cross-segment context, so
paragraph flow can hiccup at a seam. *Bought:* bounded latency per request, output
that starts within seconds, and — most importantly — resistance to the length-decay
problem, where a model asked to reproduce 10,000 words gets progressively lazier
toward the end. Small windows keep every part of the transcript equally faithful.

**In-memory rate limiting instead of Redis.**
*Chose:* zero dependencies. *Cost:* per-instance, resets on cold start. *Bought:* the
project has no infrastructure requirement at all. Deliberately a starting point, and
documented as such rather than presented as complete.

**No persistence.**
*Chose:* nothing is stored. *Cost:* a refresh loses the transcript. *Bought:* no
database, no GDPR surface, no retention policy, nothing to leak. Users download what
they want to keep.

## Error handling philosophy

Three rules, applied consistently:

1. **Fail early and locally.** File size and extension are checked in the browser
   before anything expensive happens. Audio size is re-checked server-side, because
   client validation is a convenience, never a control.
2. **Never swallow an error silently.** Every `catch` either surfaces a message to the
   user or logs enough context to debug it. The FFmpeg failure path dumps the last 20
   log lines specifically because WASM exit codes alone tell you nothing. The
   deliberate exceptions are narrow and marked `/* noop */` — cleanup of virtual-FS
   files and worker termination, where a failure genuinely does not matter and would
   mask the real error.
3. **Distinguish cancellation from failure.** `if (signal.aborted) return;` guards the
   catch block, so a user pressing Cancel sees the idle screen, not a red error box.

Server-side, error codes carry meaning: `400` your request is wrong, `429` slow down
(with a `Retry-After` header), `500` this server is misconfigured, `502` upstream
failed.

## Security model

**The threat this app actually has** is a leaked API key, because the key is the only
thing of value in the system. Everything else follows from protecting it:

- The key is read exclusively inside route handlers, server-side. No `NEXT_PUBLIC_`
  prefix anywhere, so Next.js cannot inline it into client JS.
- `.env` and `.env.*` are git-ignored, with an explicit `!.env.example` exception for
  the (secret-free) template.
- The routes never echo the key, and error messages from OpenAI are passed through as
  text without the request context that produced them.

**Secondary protections:**

- Per-IP rate limits on both routes cap the damage from a scraped or abused endpoint.
- Input caps on both routes (25 MB audio, 100 k characters) bound the cost of a single
  request.
- Security headers in `next.config.ts` — HSTS with preload, `X-Frame-Options: DENY`,
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`,
  and `Permissions-Policy` denying camera, microphone, and geolocation.

**What is deliberately not here:** authentication, per-user quotas, and abuse
detection. A public deployment with a real key is a public deployment of your OpenAI
budget. If you are exposing this to the internet, read
[DEPLOYMENT.md](DEPLOYMENT.md#before-you-expose-this-publicly) first.

## Where the bodies are buried

Honest notes for anyone extending this.

- **The CDN dependency is a single point of failure.** If unpkg is down, no
  transcription starts. Self-hosting the core files under `public/` is on the roadmap
  and is a good first contribution.
- **Chunk overlap is not de-duplicated.** The 2-second overlap prevents clipped words
  but can repeat a phrase at a seam. Proper handling needs word timestamps and a
  fuzzy match across the boundary.
- **`splitForPolishing` counts words with `split(/\s+/)`,** which under-counts for
  languages that do not use spaces (Chinese, Japanese, Thai). Segments in those
  languages are effectively much larger than 2000 "words".
- **Duration math assumes CBR.** True for our own encode, but if you make the bitrate
  configurable or switch to VBR, `split()` needs rewriting.
- **There are no tests.** The pipeline is well factored for them —
  `splitForPolishing`, `checkRateLimit`, and `getClientIP` are pure and trivially
  testable — but nothing is written yet. Also a good first contribution.
- **`maxDuration = 60`** is a Next.js hint that some platforms cap lower on free
  tiers. A slow upload of a 4 MB chunk plus a slow transcription can brush against it.

---

Next: [API reference](API.md) · [Configuration](CONFIGURATION.md) · [Tutorial](TUTORIAL.md)
