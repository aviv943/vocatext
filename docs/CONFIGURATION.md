# Configuration

Every knob in VocaText, where it lives, and what happens when you turn it.

- [Environment variables](#environment-variables)
- [Model selection](#model-selection)
- [Audio encoding](#audio-encoding)
- [Chunk sizes](#chunk-sizes)
- [Polish segment size](#polish-segment-size)
- [Rate limits](#rate-limits)
- [Request size caps](#request-size-caps)
- [File formats](#file-formats)
- [The polish prompt](#the-polish-prompt)
- [Languages](#languages)
- [Security headers](#security-headers)
- [Recipes](#recipes)

---

## Environment variables

Copy the template and edit it:

```bash
cp .env.example .env.local
```

| Variable | Required | Default | Description |
|---|---|---|---|
| `OPENAI_API_KEY` | **Yes** | — | Your OpenAI key. Server-side only. |
| `TRANSCRIPTION_MODEL` | No | `gpt-4o-transcribe` | Speech-to-text model |
| `POLISH_MODEL` | No | `gpt-4o-mini` | Model for polish and translation |

Notes that matter:

- **`.env.local` is git-ignored.** `.env.example` is the only env file that is
  tracked, and it contains no real values.
- **Never add a `NEXT_PUBLIC_` prefix to the API key.** That prefix tells Next.js to
  inline the value into the client bundle, which would publish your key to every
  visitor.
- **Next.js reads env files at startup.** Changing `.env.local` requires restarting
  `npm run dev`.
- In production, set these through your host's environment settings rather than
  shipping a file — see [DEPLOYMENT.md](DEPLOYMENT.md).

---

## Model selection

### `TRANSCRIPTION_MODEL`

Read in [`src/app/api/transcribe/route.ts`](../src/app/api/transcribe/route.ts):

```ts
const model = process.env.TRANSCRIPTION_MODEL || 'gpt-4o-transcribe';
```

| Value | Trade-off |
|---|---|
| `gpt-4o-transcribe` *(default)* | Best accuracy, especially on accented speech and technical vocabulary |
| `gpt-4o-mini-transcribe` | Noticeably cheaper, slightly weaker on hard audio |
| `whisper-1` | The legacy model. Still solid, and the only one that supports verbose output with timestamps — relevant if you are building subtitle export |

Any model your key can reach and that accepts the audio-transcriptions endpoint will
work; the route passes the string straight through.

### `POLISH_MODEL`

Read in [`src/app/api/polish/route.ts`](../src/app/api/polish/route.ts):

```ts
const model = process.env.POLISH_MODEL || 'gpt-4o-mini';
```

This is a formatting task, not a reasoning task, so a small model is the right default
and a larger one buys little. Where a larger model *does* help is translation quality
on idiomatic or domain-heavy speech.

This is also the single biggest cost lever in the app — polish processes the entire
transcript as both input and output tokens.

---

## Audio encoding

[`src/lib/constants.ts`](../src/lib/constants.ts):

```ts
export const AUDIO_CONFIG = {
  bitrate: '32k',
  sampleRate: 16000,
  channels: 1,
  format: 'mp3',
} as const;
```

These values are chosen to match what speech recognition models use internally.
Feeding them 48 kHz stereo costs bandwidth and buys nothing — the model downsamples it
anyway.

| Setting | Why this value | If you change it |
|---|---|---|
| `bitrate: '32k'` | ~4000 bytes/second, which makes size-to-duration math exact | **Also update the chunking math.** `split()` derives duration from bitrate; a mismatch produces wrong chunk boundaries |
| `sampleRate: 16000` | Standard for speech models; captures everything up to 8 kHz | Raising it inflates file size with no accuracy gain |
| `channels: 1` | Halves size; models mix to mono regardless | Stereo only matters if you plan to do channel-based speaker separation |
| `format: 'mp3'` | Universally supported by the API, good compression | Opus is more efficient at low bitrates but check API support first |

> **Do not switch to a variable bitrate.** The chunking logic assumes CBR. With VBR,
> file size no longer maps linearly to duration and `split()` silently produces
> incorrect boundaries.

---

## Chunk sizes

```ts
export const CHUNK_CONFIG = {
  maxSizeBytes: 4 * 1024 * 1024,  // 4 MB
  durationSeconds: 600,
} as const;
```

`maxSizeBytes` is the threshold above which audio is split. At 32 kbps, 4 MB is
roughly **17 minutes** of audio.

The API's hard limit is 25 MB, so why 4? Three reasons: a 4 MB upload finishes fast on
a mediocre connection, each chunk's transcription returns quickly enough to keep the
progress bar moving, and there is generous headroom under the 60-second route timeout.
Larger chunks mean fewer requests but a much worse failure mode — one timeout loses
17 minutes of work instead of 4.

| Value | Effect |
|---|---|
| 2 MB | More requests, more granular progress, more overlap seams |
| 4 MB *(default)* | Balanced |
| 10 MB | Fewer requests; risks the 60 s timeout on slow uplinks |
| >25 MB | **Rejected by `/api/transcribe`** |

`durationSeconds: 600` is currently unused — `split()` computes duration from size
instead. It is kept as a hook for a future duration-based splitting strategy.

The 2-second overlap between chunks is hard-coded in
[`src/lib/audio-processor.ts`](../src/lib/audio-processor.ts):

```ts
const chunkDuration = Math.ceil(totalDuration / numChunks) + 2;
const start = i * (chunkDuration - 2);
```

Below ~1 second you start clipping words at boundaries; above ~5 seconds you get
noticeably repeated phrases.

---

## Polish segment size

[`src/hooks/use-transcription.ts`](../src/hooks/use-transcription.ts):

```ts
const MAX_WORDS_PER_POLISH_SEGMENT = 2000;
```

This is independent of audio chunking. Transcripts are regrouped into segments of at
most 2000 words before polishing.

Why not send the whole transcript at once? Because output quality decays with length.
A model asked to faithfully reproduce 10,000 words gets progressively terser toward
the end — exactly the failure the prompt is fighting. Smaller windows keep every part
of the transcript equally faithful, and they let text start streaming within seconds.

| Value | Effect |
|---|---|
| 500–1000 | Highest fidelity, most requests, choppier paragraph flow across seams |
| 2000 *(default)* | Balanced |
| 4000+ | Better cross-paragraph coherence, higher risk of silent condensation, slower first token |

> **Caveat for space-free languages.** Word counting uses `split(/\s+/)`, which
> under-counts Chinese, Japanese, and Thai dramatically. Segments in those languages
> end up far larger than 2000 "words". Lower this value if you work primarily in them.

---

## Rate limits

Set per route at the top of each handler:

```ts
// src/app/api/transcribe/route.ts
const { allowed, retryAfterMs } = checkRateLimit(`transcribe:${ip}`, 10, 60_000);

// src/app/api/polish/route.ts
const { allowed, retryAfterMs } = checkRateLimit(`polish:${ip}`, 20, 60_000);
```

The signature is `checkRateLimit(key, maxRequests, windowMs)`.

Polish gets double the budget because one file produces more polish calls than
transcribe calls.

Sizing guidance: a single 1-hour file produces roughly 4 transcribe calls and 5 polish
calls. The defaults therefore allow about two concurrent hour-long files per IP per
minute. Raise them for a trusted internal deployment; lower them for anything public.

> **Understand what this protects.** The limiter is in-process memory. It is real
> protection on a single long-running server, and only partial on serverless where
> each instance counts separately. See
> [DEPLOYMENT.md](DEPLOYMENT.md#rate-limiting-in-production) for a shared-store swap.

---

## Request size caps

| Cap | Value | Location |
|---|---|---|
| Input file (browser) | 2 GB | `MAX_INPUT_FILE_SIZE` in `constants.ts` |
| Audio per request | 25 MB | `MAX_FILE_SIZE` in `api/transcribe/route.ts` |
| Polish text per request | 100,000 chars | `MAX_TEXT_LENGTH` in `api/polish/route.ts` |
| Route duration | 60 s | `maxDuration` in both routes |

The 2 GB browser cap is about memory, not policy: FFmpeg.wasm holds the input in a
virtual filesystem, and very large files will exhaust the tab before they finish.

The 25 MB cap matches OpenAI's own limit — raising it just moves the rejection
upstream.

`maxDuration` is a hint to the hosting platform. Some tiers cap lower regardless of
what you write here.

---

## File formats

```ts
export const SUPPORTED_EXTENSIONS = [
  '.mp3', '.wav', '.m4a', '.mp4', '.webm', '.ogg',
  '.flac', '.aac', '.mov', '.avi', '.mkv', '.mpeg', '.3gp',
];

export const ACCEPT_ATTRIBUTE = 'audio/*,video/*';
```

`SUPPORTED_EXTENSIONS` drives client-side validation; `ACCEPT_ATTRIBUTE` drives the
file picker's filter.

FFmpeg handles far more than this list — the list is a curated allowlist, not a
capability limit. Adding a format usually just means adding the extension. The format
pills shown under the upload zone are a separate hard-coded array in
[`src/components/upload-zone.tsx`](../src/components/upload-zone.tsx); update both if
you want them consistent.

---

## The polish prompt

`BASE_SYSTEM_PROMPT` in
[`src/app/api/polish/route.ts`](../src/app/api/polish/route.ts) is the highest-leverage
string in the codebase. It is structured as MUST / SHOULD / MUST NOT because
transcript cleanup has one dominant failure mode: **the model summarises instead of
formatting.**

Three defences are doing the work, and all three matter:

1. An explicit `MUST`: *"Output ALL sentences. Do NOT skip, merge, or omit any."*
2. A measurable floor: *"Your output must be at LEAST 95% of the input length."*
   Vague instructions get vague compliance; a number is checkable.
3. A named prohibition: *"Remove words you consider redundant — they are
   intentional."* This pre-empts the specific rationalisation models reach for.

If you edit it, test on a long, rambling recording — not a clean one. Condensation
only shows up at length. Compare word counts in and out; the Raw/Polished toggle in
the UI makes this easy.

**Translation** is appended by `buildSystemPrompt(targetLanguage)` rather than issued
as a second API call. One pass costs less and avoids polishing in one language then
translating the polished result, which compounds drift.

To change the editorial style — say, to keep verbatim filler words for legal
transcription — this is the only place you need to edit.

---

## Languages

`LANGUAGES` in [`src/lib/constants.ts`](../src/lib/constants.ts) is 99 entries of
`{ code, name }`, sorted by code.

- `code` is ISO 639-1, sent to the transcription API as a source hint.
- `name` is the display label, and is sent verbatim into the polish prompt when used
  as a translation target — which is why human-readable names work better than codes
  there.

Two sentinels live alongside it:

```ts
export const AUTO_DETECT = 'auto';     // source: let the model detect
export const SAME_AS_SOURCE = 'same';  // output: do not translate
```

Both are filtered out before the request is built, so neither ever reaches the API.

Adding a language is a one-line addition — but check the transcription model actually
supports it before advertising it.

---

## Security headers

[`next.config.ts`](../next.config.ts) applies these to every route:

| Header | Value | Purpose |
|---|---|---|
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains; preload` | Force HTTPS for two years |
| `X-Frame-Options` | `DENY` | Block clickjacking via framing |
| `X-Content-Type-Options` | `nosniff` | Stop MIME-type sniffing |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Limit referrer leakage |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` | Deny device APIs the app never uses |
| `X-DNS-Prefetch-Control` | `on` | Minor latency win |

> **HSTS is sticky.** With `includeSubDomains` and `preload`, browsers will refuse
> plain HTTP to your domain *and every subdomain* for two years. Do not deploy this to
> a domain with HTTP-only subdomains without thinking it through first.

A Content-Security-Policy is deliberately absent: the app loads FFmpeg from a CDN and
instantiates WASM, so a correct CSP needs `wasm-unsafe-eval` and a `connect-src`
allowance for unpkg. Getting that wrong breaks the app silently. If you self-host the
FFmpeg core (see the roadmap), a strict CSP becomes straightforward.

---

## Recipes

**Cheapest possible setup.**

```ini
TRANSCRIPTION_MODEL=gpt-4o-mini-transcribe
POLISH_MODEL=gpt-4o-mini
```

**Highest quality.**

```ini
TRANSCRIPTION_MODEL=gpt-4o-transcribe
POLISH_MODEL=gpt-4o
```

...and lower `MAX_WORDS_PER_POLISH_SEGMENT` to around 1000.

**Disable polishing entirely** (raw transcription only, no polish cost). In
`use-transcription.ts`, skip the polish loop:

```ts
const rawText = parts.join('\n\n');
patch({ step: 'complete', progress: 100, rawText, polishedText: rawText, message: 'Done' });
processor.terminate();
return;
```

**Verbatim transcription for legal or research use.** In the polish prompt, replace
the "Clean up any remaining grammatical awkwardness" line with an instruction to
preserve speech exactly, and keep only the paragraph-break and punctuation
permissions.

**Internal deployment, generous limits.** Raise both `checkRateLimit` budgets (e.g.
100/60 s) and raise `CHUNK_CONFIG.maxSizeBytes` to 10 MB for fewer round trips on a
fast internal network.

**Long-form podcasts.** Keep chunks at 4 MB, but raise
`MAX_WORDS_PER_POLISH_SEGMENT` to ~3000 for better paragraph flow, and verify output
length against input on a real episode before trusting it.

---

Next: [Deployment](DEPLOYMENT.md) · [Architecture](ARCHITECTURE.md) · [Troubleshooting](TROUBLESHOOTING.md)
