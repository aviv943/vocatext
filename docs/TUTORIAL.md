# Tutorial: build VocaText from scratch

This guide rebuilds VocaText from an empty Next.js app, one problem at a time. Every
piece is introduced by the constraint that forced it, so by the end you will not just
have the code — you will know why it looks the way it does.

**Time:** 60–90 minutes.
**You should be comfortable with:** TypeScript, React hooks, and `fetch`. No prior
FFmpeg, WebAssembly, or OpenAI experience needed.

If you would rather read a finished description than build one, go to
[ARCHITECTURE.md](ARCHITECTURE.md).

---

## Contents

- [What we are building](#what-we-are-building)
- [Step 0 — Scaffold](#step-0--scaffold)
- [Step 1 — The problem with audio files](#step-1--the-problem-with-audio-files)
- [Step 2 — Running FFmpeg in the browser](#step-2--running-ffmpeg-in-the-browser)
- [Step 3 — Transcoding](#step-3--transcoding)
- [Step 4 — Splitting long audio](#step-4--splitting-long-audio)
- [Step 5 — The transcription endpoint](#step-5--the-transcription-endpoint)
- [Step 6 — Wiring the pipeline together](#step-6--wiring-the-pipeline-together)
- [Step 7 — Making the transcript readable](#step-7--making-the-transcript-readable)
- [Step 8 — Streaming the response](#step-8--streaming-the-response)
- [Step 9 — Segmenting long transcripts](#step-9--segmenting-long-transcripts)
- [Step 10 — Translation for free](#step-10--translation-for-free)
- [Step 11 — Hardening](#step-11--hardening)
- [Step 12 — The UI](#step-12--the-ui)
- [Where to go next](#where-to-go-next)

---

## What we are building

A web app where you drop in an audio or video file and get back a clean transcript.

The interesting constraint — and the reason this is worth building rather than
wiring up an SDK — is that **the original file never leaves the browser.** We
compress it client-side first, and only the compressed audio goes to the API.

Final pipeline:

```
file → [browser] transcode → [browser] chunk → API → transcribe → API → polish → text
```

---

## Step 0 — Scaffold

```bash
npx create-next-app@latest vocatext --typescript --tailwind --eslint --app --src-dir
```

```bash
cd vocatext && npm install openai @ffmpeg/ffmpeg @ffmpeg/util
```

Three dependencies, and that is the whole list:

- **`openai`** — the official SDK, used server-side only.
- **`@ffmpeg/ffmpeg`** — FFmpeg compiled to WebAssembly, running in the browser.
- **`@ffmpeg/util`** — helpers for loading the WASM core.

Add your key:

```bash
echo "OPENAI_API_KEY=sk-your-key-here" > .env.local
```

`.env.local` is git-ignored by the default Next.js `.gitignore`. Confirm that before
you commit anything — it is the one mistake in this project that actually costs money.

---

## Step 1 — The problem with audio files

Start with the constraint that shapes everything else.

OpenAI's transcription endpoint accepts files up to **25 MB**. A one-hour meeting
recorded as 1080p video is 1–2 GB. Even hour-long MP3s routinely exceed 25 MB.

The obvious design is: upload the file, transcode it on the server, split it, send the
pieces. That means multi-gigabyte uploads, FFmpeg installed on the server, a job
queue, temp storage, cleanup, and a privacy story you have to explain.

Now look at what transcription models actually consume. They resample to **16 kHz
mono** internally. Everything above 8 kHz, the second channel, and the entire video
track are discarded before the model sees a thing.

So we can throw all of that away *before uploading* and lose nothing:

| | Before | After |
|---|---|---|
| 1-hour 1080p video | ~1.5 GB | ~14 MB |
| 1-hour stereo MP3 (128 kbps) | ~58 MB | ~14 MB |

That is roughly 100× on video, and it happens on the user's machine.

**The insight to carry forward:** the compression is lossless *for this task*. We are
not trading accuracy for size — we are discarding data the model was going to discard
anyway.

---

## Step 2 — Running FFmpeg in the browser

FFmpeg compiled to WebAssembly runs at near-native speed in a browser tab. The catch
is that the WASM core is ~30 MB, so we do not bundle it — we fetch it at runtime.

Create `src/lib/audio-processor.ts`:

```ts
import { FFmpeg } from '@ffmpeg/ffmpeg';
import { toBlobURL } from '@ffmpeg/util';

const CORE_VERSION = '0.12.6';
const CORE_BASE_URL = `https://unpkg.com/@ffmpeg/core@${CORE_VERSION}/dist/umd`;

export class AudioProcessor {
  private ffmpeg: FFmpeg | null = null;
  private loaded = false;

  async initialize(): Promise<void> {
    if (this.loaded) return;

    this.ffmpeg = new FFmpeg();

    const coreURL = await toBlobURL(`${CORE_BASE_URL}/ffmpeg-core.js`, 'text/javascript');
    const wasmURL = await toBlobURL(`${CORE_BASE_URL}/ffmpeg-core.wasm`, 'application/wasm');

    await this.ffmpeg.load({ coreURL, wasmURL });

    URL.revokeObjectURL(coreURL);
    URL.revokeObjectURL(wasmURL);

    this.loaded = true;
  }
}
```

Three things are deliberate here:

**The version is pinned.** `@ffmpeg/core@0.12.6`, not `@latest`. An unpinned CDN URL
means a third party can change your app's behaviour without you deploying anything.

**Blob URLs, not direct URLs.** `toBlobURL` downloads the file and wraps it in a
`blob:` URL. FFmpeg spawns a Web Worker from it, and workers cannot be created from a
cross-origin URL — so this indirection is required, not stylistic.

**They are revoked immediately.** Once `load()` returns, the blobs have been consumed.
Skipping `revokeObjectURL` pins ~30 MB in memory for the life of the page.

### Making the wait visible

A silent 30 MB download feels broken. `toBlobURL` cannot report progress, so we write
a small replacement for the `.wasm` file that streams the body and reads
`Content-Length`:

```ts
async function fetchBlobURL(
  url: string,
  mimeType: string,
  onProgress?: (fraction: number) => void,
): Promise<string> {
  const response = await fetch(url);
  const contentLength = Number(response.headers.get('Content-Length')) || 0;

  // No length header, or no stream: fall back to a plain download.
  if (!response.body || contentLength === 0) {
    const buf = await response.arrayBuffer();
    return URL.createObjectURL(new Blob([buf], { type: mimeType }));
  }

  const reader = response.body.getReader();
  const parts: ArrayBuffer[] = [];
  let received = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    received += value.length;
    onProgress?.(received / contentLength);
  }

  return URL.createObjectURL(new Blob(parts, { type: mimeType }));
}
```

Note the graceful degradation: no `Content-Length`, no problem — you just lose the
progress bar, not the download. That pattern shows up throughout this codebase.

---

## Step 3 — Transcoding

FFmpeg.wasm has an in-memory virtual filesystem. You write a file in, run a command,
read a file out.

```ts
async process(file: File): Promise<Blob> {
  const ffmpeg = this.requireFFmpeg();

  // Keep the real extension — FFmpeg uses it as a demuxer hint.
  const ext = file.name.split('.').pop()?.toLowerCase() || 'mp4';
  const inputName = `input.${ext}`;
  const outputName = 'compressed.mp3';

  await ffmpeg.writeFile(inputName, new Uint8Array(await file.arrayBuffer()));

  const exitCode = await ffmpeg.exec([
    '-i', inputName,
    '-vn',            // drop the video track entirely
    '-ac', '1',       // mono
    '-ar', '16000',   // 16 kHz
    '-b:a', '32k',    // 32 kbps
    '-f', 'mp3',
    outputName,
  ]);

  if (exitCode !== 0) {
    throw new Error(`Audio processing failed (ffmpeg exit code ${exitCode}).`);
  }

  const data = await ffmpeg.readFile(outputName);
  await ffmpeg.deleteFile(inputName);
  return new Blob([data], { type: 'audio/mpeg' });
}
```

Each flag earns its place:

| Flag | Effect |
|---|---|
| `-vn` | No video. On a video file this alone is most of the savings |
| `-ac 1` | Mono. Halves the size; the model mixes to mono anyway |
| `-ar 16000` | 16 kHz. Exactly what speech models use |
| `-b:a 32k` | 32 kbps constant bitrate. Plenty for speech |
| `-f mp3` | Force MP3 regardless of the output filename |

**`-b:a 32k` is doing double duty**, and this is the non-obvious part. Beyond keeping
files small, a *constant* bitrate makes size and duration proportional: 32 kbps is
exactly 4000 bytes per second. In the next step that turns "how long is this audio?"
from a probe operation into a division. Remember this if you ever switch to VBR — the
chunking math breaks silently.

### Handling failure usefully

A WASM exit code on its own tells you nothing. Capture FFmpeg's log output so failures
are diagnosable:

```ts
this.ffmpeg.on('log', ({ message }) => {
  this.ffmpegLogs.push(message);
  console.debug('[ffmpeg]', message);
});

// ...on failure:
if (exitCode !== 0) {
  console.error(`[AudioProcessor] FFmpeg failed. Last logs:\n${this.ffmpegLogs.slice(-20).join('\n')}`);
  throw new Error(`Audio processing failed (ffmpeg exit code ${exitCode}). Check browser console for details.`);
}
```

The user gets a short message; you get the twenty lines that explain it.

---

## Step 4 — Splitting long audio

At 32 kbps, 25 MB is about 1 hour 45 minutes. Longer recordings still need splitting.

We split at **4 MB**, well under the limit. Smaller chunks upload faster, return
faster, give finer progress, and — most importantly — fail smaller. One timeout on a
4 MB chunk loses 17 minutes of work; on a 25 MB chunk it loses nearly two hours.

```ts
private async split(sourceName: string, totalSize: number): Promise<Blob[]> {
  const ffmpeg = this.requireFFmpeg();

  const bytesPerSecond = (32 * 1000) / 8;                    // 4000 B/s at 32 kbps
  const totalDuration  = totalSize / bytesPerSecond;         // seconds
  const numChunks      = Math.ceil(totalSize / MAX_CHUNK_BYTES);
  const chunkDuration  = Math.ceil(totalDuration / numChunks) + 2;   // +2s overlap

  const blobs: Blob[] = [];

  for (let i = 0; i < numChunks; i++) {
    const start = i * (chunkDuration - 2);
    const chunkName = `chunk_${i}.mp3`;

    await ffmpeg.exec([
      '-i', sourceName,
      '-ss', String(start),
      '-t', String(chunkDuration),
      '-c:a', 'copy',              // stream copy — no re-encode
      chunkName,
    ]);

    const data = await ffmpeg.readFile(chunkName);
    blobs.push(new Blob([data], { type: 'audio/mpeg' }));
    await ffmpeg.deleteFile(chunkName);   // keep peak memory to ~one chunk
  }

  return blobs;
}
```

Two details are worth pausing on.

**The `+2` / `- 2` overlap.** Chunk *i* starts 2 seconds before chunk *i−1* ends. Cut
audio on an exact boundary and you reliably slice a word in half; the model then
mishears both halves. Two seconds of overlap trades an occasional repeated phrase for
never losing a word — the right side of that trade.

**`-c:a copy`.** Stream copy, not re-encode. It is near-instant and avoids generation
loss from encoding MP3 twice.

And now the payoff from Step 3: we computed `totalDuration` by dividing bytes by
4000, with no probe step, because we control the bitrate.

---

## Step 5 — The transcription endpoint

The API key must never reach the browser, so anything touching it lives in a route
handler.

First, a client factory in `src/lib/openai.ts`:

```ts
import OpenAI from 'openai';

let _client: OpenAI | null = null;

export function getOpenAIClient(): OpenAI | null {
  if (_client) return _client;
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;
  _client = new OpenAI({ apiKey });
  return _client;
}
```

Returning `null` rather than throwing is a deliberate choice. A module-level throw on a
missing env var takes down the whole app at import time; returning `null` lets the
route answer with a clear `500 Server misconfiguration` and keeps everything else
running. Lazy construction also means a build never needs a runtime secret.

Now `src/app/api/transcribe/route.ts`:

```ts
import { getOpenAIClient } from '@/lib/openai';

export const maxDuration = 60;

const MAX_FILE_SIZE = 25 * 1024 * 1024;

export async function POST(request: Request) {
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
    return Response.json({ error: 'File too large.' }, { status: 400 });
  }

  try {
    const model = process.env.TRANSCRIPTION_MODEL || 'gpt-4o-transcribe';
    const langHint = typeof language === 'string' && language.length > 0 ? language : undefined;

    const result = await openai.audio.transcriptions.create({
      model,
      file: audioFile,
      ...(langHint ? { language: langHint } : {}),
    });

    return Response.json({ text: typeof result === 'string' ? result : result.text });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Transcription failed';
    return Response.json({ error: message }, { status: 502 });
  }
}
```

Points worth noting:

- **`maxDuration = 60`** tells the platform this route needs longer than a default
  serverless timeout.
- **We re-check the size server-side** even though the browser already did. Client
  validation is a convenience; it is never a control.
- **500 vs 502.** Missing key = *this deployment is broken* (500). OpenAI failed =
  *upstream is broken* (502). Different problems, different fixes, different codes.
- **The language hint is conditionally spread.** Sending `language: undefined` is not
  the same as omitting the field.

---

## Step 6 — Wiring the pipeline together

Now the orchestration layer: `src/hooks/use-transcription.ts`. One state object, one
async function.

```ts
export type TranscriptionStep =
  | 'idle' | 'initializing' | 'processing'
  | 'transcribing' | 'polishing' | 'complete' | 'error';

export function useTranscription() {
  const [state, setState] = useState<TranscriptionState>(INITIAL);
  const processorRef = useRef<AudioProcessor | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const patch = useCallback(
    (partial: Partial<TranscriptionState>) => setState((s) => ({ ...s, ...partial })),
    [],
  );

  const transcribe = useCallback(async (file: File) => {
    const processor = new AudioProcessor();
    processorRef.current = processor;

    const controller = new AbortController();
    abortRef.current = controller;
    const { signal } = controller;

    try {
      patch({ ...INITIAL, step: 'initializing', fileName: file.name });
      await processor.initialize(onProgress);
      if (signal.aborted) return;

      patch({ step: 'processing', progress: 0 });
      const chunks = await processor.process(file, onProgress);
      if (signal.aborted) return;

      patch({ step: 'transcribing', totalChunks: chunks.length });

      const parts: string[] = [];
      for (let i = 0; i < chunks.length; i++) {
        const formData = new FormData();
        formData.append('audio', chunks[i], `chunk_${i}.mp3`);

        const res = await fetch('/api/transcribe', { method: 'POST', body: formData, signal });
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error || `Transcription failed (HTTP ${res.status})`);
        }

        const { text } = await res.json();
        parts.push(text);
        patch({ currentChunk: i + 1, progress: Math.round(((i + 1) / chunks.length) * 100) });
      }

      patch({ step: 'complete', rawText: parts.join('\n\n'), progress: 100 });
      processor.terminate();
    } catch (err) {
      if (signal.aborted) return;                 // cancel is not an error
      patch({ step: 'error', error: String(err) });
      processor.terminate();
    }
  }, [patch]);

  return { state, transcribe } as const;
}
```

Three patterns here are worth stealing for your own projects.

**A single `step` discriminator.** Not `isLoading`, `isProcessing`, `isDone` — one
enum. Boolean flags let you represent states that cannot exist (`isLoading && isDone`);
a discriminator makes them unrepresentable, and the UI becomes a straight switch.

**One `AbortController` for the whole pipeline.** Its signal goes to every `fetch`, so
cancelling aborts whatever is in flight, wherever it is.

**`if (signal.aborted) return;` as the first line of `catch`.** An aborted fetch
throws, and without this guard a deliberate cancel renders as a scary red error. This
is the single most commonly missed line in this pattern.

Also note `.catch(() => null)` on the error-body parse. A failing response is not
guaranteed to contain JSON — a proxy 502 returns HTML — and you do not want your error
handler to throw a *different* error while reporting the first one.

At this point you have a working transcriber. Everything after this is quality.

---

## Step 7 — Making the transcript readable

Raw speech-to-text output is one long wall of text with no paragraphs and imperfect
punctuation. Technically correct, genuinely unpleasant to read.

So we add a second pass: send the transcript to a chat model and ask it to format.

This is where it gets interesting, because the naive prompt fails in a specific and
dangerous way. Ask a model to "clean up this transcript" and it will *summarise* —
dropping asides, merging repeated points, and quietly removing 30% of the content.
Worse, the output looks great. You only notice when you go looking for something that
was said.

The prompt has to fight that explicitly:

```ts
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
```

Three techniques are doing the work, and it is worth naming them because they
generalise to any "transform this text" prompt:

1. **MUST / SHOULD / MUST NOT sections.** Explicit priority. The model knows which
   instructions are negotiable.
2. **A measurable constraint.** *"at LEAST 95% of the input length"* is checkable, and
   models comply with numbers far more reliably than with adjectives like "thorough".
3. **Naming the specific failure.** *"Remove words you consider redundant — they are
   intentional"* pre-empts the exact rationalisation the model would otherwise use.

Generic instructions get generic compliance. Name the failure mode you are afraid of.

---

## Step 8 — Streaming the response

Polishing 2000 words takes 20–40 seconds. Waiting for the whole response makes the app
feel broken, so we stream it.

`src/app/api/polish/route.ts`:

```ts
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
```

Plain `text/plain`, not Server-Sent Events. SSE gives you event types and
reconnection, and we need neither — we have exactly one stream of exactly one kind of
data. Raw text means the client is four lines instead of an `EventSource` setup.

Reading it:

```ts
const reader = polishRes.body.getReader();
const decoder = new TextDecoder();

for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  polishedText += decoder.decode(value, { stream: true });
  patch({ polishedText });    // re-render on every chunk
}
```

**`{ stream: true }` is mandatory, not optional.** A multi-byte UTF-8 character can be
split across two network chunks. Without the flag, each `decode()` call is stateless
and produces `�` at every split. With it, the decoder holds the partial bytes until
the rest arrives. You will hit this the first time you translate into Hebrew, Japanese,
or Arabic — and it will look like an encoding bug on the server.

Calling `patch()` on every chunk is what produces the live typing effect. React
batches the renders; it is cheaper than it looks.

---

## Step 9 — Segmenting long transcripts

Do not send a 10,000-word transcript in one request. Output quality decays with
length: the model gets progressively terser toward the end, which is exactly the
condensation the prompt is fighting.

Instead, group chunk transcripts into segments of at most ~2000 words:

```ts
const MAX_WORDS_PER_POLISH_SEGMENT = 2000;

function splitForPolishing(parts: string[]): string[] {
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
```

**Why regroup rather than reuse the audio chunks?** Because the two constraints are
unrelated. Audio chunks are sized for a 4 MB *upload* limit; polish segments are sized
for a model's *attention*. A dense 4 MB chunk can hold more words than one segment
should; three sparse chunks might fit comfortably in one. Mapping one to one would be
wrong in both directions.

Note that this function never splits a chunk transcript — it only packs whole ones. So
every segment boundary lands on a boundary the transcript already had, and we never
introduce a new mid-sentence cut.

**A known weakness:** `split(/\s+/)` badly under-counts languages that do not use
spaces — Chinese, Japanese, Thai. Segments in those languages end up far larger than
2000 "words". Fixing it properly means counting tokens or graphemes. It is a good
first contribution.

---

## Step 10 — Translation for free

We already send the whole transcript through a language model. Translation is one more
instruction:

```ts
function buildSystemPrompt(targetLanguage?: string): string {
  if (!targetLanguage) return BASE_SYSTEM_PROMPT;

  return `${BASE_SYSTEM_PROMPT}

ADDITIONAL INSTRUCTION — TRANSLATION:
After polishing, translate the ENTIRE result into ${targetLanguage}.
- The final output must be ENTIRELY in ${targetLanguage}.
- Preserve all meaning, structure, paragraph breaks, and technical terms.
- Do NOT output the original language text — only the translated version.`;
}
```

One pass, not two. Polishing and then translating separately costs double and
compounds drift — each pass is an opportunity to lose content. Doing both at once also
lets the model make formatting decisions that suit the target language.

The `Do NOT output the original language text` line looks redundant. It is not:
without it, models frequently helpfully emit both versions.

---

## Step 11 — Hardening

The app works. Now make it safe to expose.

### Rate limiting

A sliding window over an in-process map — `src/lib/rate-limit.ts`:

```ts
const store = new Map<string, number[]>();

export function checkRateLimit(key: string, maxRequests: number, windowMs: number) {
  const now = Date.now();
  const timestamps = store.get(key) ?? [];
  const valid = timestamps.filter((t) => now - t < windowMs);

  if (valid.length >= maxRequests) {
    store.set(key, valid);
    return { allowed: false, retryAfterMs: valid[0] + windowMs - now };
  }

  valid.push(now);
  store.set(key, valid);
  return { allowed: true, retryAfterMs: 0 };
}
```

Use it at the top of each route, namespaced so the two budgets are independent:

```ts
const ip = getClientIP(request);
const { allowed, retryAfterMs } = checkRateLimit(`transcribe:${ip}`, 10, 60_000);
if (!allowed) {
  return Response.json(
    { error: 'Too many requests. Please try again shortly.' },
    { status: 429, headers: { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) } },
  );
}
```

**Be honest about what this is.** It is per-process memory. On one long-running server
it works exactly as written; on serverless, each instance counts separately and
counters reset on cold start. It is a speed bump against casual abuse, not a quota
system. Production needs a shared store — see
[DEPLOYMENT.md](DEPLOYMENT.md#rate-limiting-in-production).

Also add a memory sweep, or the map grows forever on a long-lived server:

```ts
function cleanupStaleEntries(windowMs: number) {
  const now = Date.now();
  if (now - lastCleanup < CLEANUP_INTERVAL_MS) return;   // at most once a minute
  lastCleanup = now;
  for (const [key, timestamps] of store) {
    if (timestamps[timestamps.length - 1] < now - windowMs) store.delete(key);
  }
}
```

### Security headers

In `next.config.ts`:

```ts
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'X-DNS-Prefetch-Control', value: 'on' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
];

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: '/(.*)', headers: securityHeaders }];
  },
};
```

`Permissions-Policy` denies camera, microphone, and geolocation because this app never
uses them — deny by default what you do not need.

> **HSTS is a commitment.** `includeSubDomains` + `preload` means browsers refuse
> plain HTTP to your domain and every subdomain for two years. Correct for a dedicated
> domain; disruptive if you have an HTTP-only subdomain somewhere.

### Input validation

Validate in both places, for different reasons. The browser checks size and extension
so bad input never triggers a 30 MB WASM download — that is *UX*. The server re-checks
size because anyone can call the endpoint directly — that is *security*. Neither
replaces the other.

---

## Step 12 — The UI

With the pipeline done, the UI is almost trivial — which is the point. It renders a
switch on `state.step`:

```tsx
{isIdle && <UploadZone onFileSelect={handleFileSelect} />}
{PROCESSING_STEPS.has(state.step) && <ProgressTracker state={state} />}
{state.step === 'complete' && <TranscriptionResult {...} />}
{state.step === 'error' && <ErrorPanel error={state.error} />}
```

Because `step` is a discriminated union, there is no way to render a combination the
pipeline cannot produce. Most UI state bugs are simply unreachable.

Two component details worth copying:

**Validate before you start anything expensive** (`upload-zone.tsx`):

```ts
const validate = useCallback((file: File) => {
  if (file.size > MAX_INPUT_FILE_SIZE) { setError(`File too large...`); return; }
  const ext = '.' + (file.name.split('.').pop()?.toLowerCase() || '');
  if (!SUPPORTED_EXTENSIONS.includes(ext)) { setError(`Unsupported format...`); return; }
  onFileSelect(file);
}, [onFileSelect]);
```

**Degrade gracefully on platform APIs** (`transcription-result.tsx`). The async
Clipboard API is unavailable on non-HTTPS origins and older Safari, so fall back:

```ts
try {
  await navigator.clipboard.writeText(activeText);
} catch {
  const textarea = document.createElement('textarea');
  textarea.value = activeText;
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
}
```

Deprecated, still works everywhere, and the user never learns there was a problem.

---

## Where to go next

You now have the whole system. Good next moves:

**Understand it more deeply.** [ARCHITECTURE.md](ARCHITECTURE.md) covers every design
decision with its trade-off, including the parts this tutorial simplified.

**Tune it.** [CONFIGURATION.md](CONFIGURATION.md) documents every constant, what
happens when you change it, and recipes for cheapest / highest-quality / verbatim
setups.

**Extend it.** Genuinely useful additions, roughly by value:

- **Timestamps and subtitle export.** Switch to `whisper-1` with
  `response_format: 'verbose_json'` to get segment timings, then emit `.srt` / `.vtt`.
- **Speaker diarisation.** Needs an external model, but transforms the output for
  meetings and interviews.
- **Self-hosted FFmpeg core.** Drop `public/ffmpeg/` in and remove the CDN dependency
  — which then makes a strict Content-Security-Policy practical.
- **Overlap de-duplication.** Use word timestamps to detect and remove the repeated
  phrase at each chunk seam.
- **Tests.** `splitForPolishing`, `checkRateLimit`, and `getClientIP` are pure
  functions with zero dependencies. That is a very easy first PR.

**Contribute.** [CONTRIBUTING.md](../CONTRIBUTING.md) has setup, conventions, and the
PR checklist. Issues tagged `good first issue` are a good starting point.

---

Next: [Architecture](ARCHITECTURE.md) · [API reference](API.md) · [Configuration](CONFIGURATION.md)
