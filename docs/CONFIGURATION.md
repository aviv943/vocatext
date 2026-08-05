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
| `TRANSCRIPTION_MODEL` | No | `gpt-transcribe` | Speech-to-text model |
| `POLISH_MODEL` | No | `gpt-5.6-terra` | Polish and translation |
| `ANALYZE_MODEL` | No | `gpt-5.6-terra` | Per-recording summary and topic matching |
| `ASK_MODEL` | No | `gpt-5.6-sol` | Cross-recording question answering |
| `RATE_LIMIT_TRANSCRIBE_PER_MIN` | No | `120` | Per-IP transcribe requests per minute |
| `RATE_LIMIT_POLISH_PER_MIN` | No | `120` | Per-IP requests per minute for the text routes |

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

Capabilities live in [`src/lib/models.ts`](../src/lib/models.ts), which is the single
source of truth for which parameters each model accepts. Every entry there was
verified against the live API, because the quirks are not guessable from docs.

### Transcription

| Value | Vocabulary hints | Speaker labels | Trade-off |
|---|---|---|---|
| `gpt-transcribe` *(default)* | ✅ | ✗ | Best accuracy. Accepts `prompt`, `keywords`, and `languages`. Billed per minute |
| `gpt-4o-transcribe-diarize` | ✗ | ✅ | Labels speakers, but rejects both `prompt` and `keywords` and is weaker on proper nouns |
| `gpt-4o-transcribe` | ✗ | ✗ | Previous default. Accepts `prompt` but not `keywords` |
| `gpt-4o-mini-transcribe` | ✗ | ✗ | Cheapest, weaker on difficult audio |
| `whisper-1` | ✗ | ✗ | Legacy. The only model with word-level timestamps and SRT/VTT output |

> **Measured, not assumed.** On the same test clip, `gpt-transcribe` produced
> "Kubernetes" and "PostHog" correctly while `gpt-4o-transcribe-diarize` produced
> "Cúbernetes" and "Posthog" — and it cannot take keyword hints to fix that. Pick
> diarization when *who spoke* matters more than exact proper nouns.

Adding a model? Add it to `TRANSCRIPTION_MODELS` too. An unknown model falls back to
the most conservative capability set, so it will work but without hints.

### Text models

`POLISH_MODEL`, `ANALYZE_MODEL`, and `ASK_MODEL` all take chat models.

| Value | Trade-off |
|---|---|
| `gpt-5.6-sol` | Maximum reasoning. Default for `ASK_MODEL` |
| `gpt-5.6-terra` | Balanced. Default for polish and analysis |
| `gpt-5.6-luna` | Fastest and cheapest of the 5.6 tier |
| `gpt-5.4-mini` | Accepts `temperature: 0`, so runs are reproducible |
| `gpt-4o-mini` | Previous default. Noticeably weaker at resisting summarisation |

> **GPT-5.5 and newer reject an explicit `temperature`** — not silently ignored, a
> hard 400: *"does not support 0 with this model. Only the default (1) value is
> supported."* `buildChatParams()` omits it for those models. If you add a model to
> the registry, set `supportsTemperature` correctly or requests will fail.

> **Reasoning models spend the completion budget internally.** `gpt-5.5` with a
> 16-token ceiling returns an *empty string* with `finish_reason: "length"` — the
> reasoning consumed it all. `buildChatParams()` triples the budget for models
> flagged `reasoning: true`.

Polish is the biggest cost lever, since it processes the whole transcript as both
input and output tokens.

### Reasoning effort

How hard the model thinks before answering. Accepted values are `none`, `low`,
`medium`, and `high` — **`minimal` is rejected**, and pre-5.x models reject the
parameter entirely, so it is only sent to models flagged `supportsReasoningEffort`.

| Variable | Default | Why |
|---|---|---|
| `POLISH_EFFORT` | `low` | Reformatting is not a judgement task. Deliberation adds latency to every segment of every recording and does not improve the output |
| `ANALYZE_EFFORT` | `high` | Deciding whether a recording bears on a topic *is* judgement, especially when the topic is only implied |
| `ASK_EFFORT` | `high` | The most reasoning-heavy task in the app |

> **Effort amplifies whatever the prompt asks for — including the wrong thing.**
>
> This was measured, not assumed. An earlier analyze prompt said *"Be strict: a
> passing mention is not a discussion."* Tested against a transcript where a
> manager problem was only implied — a reassignment right after a heated
> disagreement, with nobody ever using the word "unfair" — that prompt was
> **unstable across effort levels**: it found the match at `low`, missed it at
> `medium`, and found it again at `high`. Raising effort made the model apply the
> strictness harder, so it deliberated its way into rejecting a real match on the
> grounds that nothing was stated outright.
>
> Reframing the prompt around *"would someone investigating this want to read
> it?"* made the result stable at every effort level and raised confidence from
> medium to high — while a control transcript on an unrelated subject still
> correctly matched nothing.
>
> The lesson generalises: before raising effort on a task, check that your prompt
> asks for the thing you actually want more of.

If you edit the analyze prompt, keep the triage framing and the explicit
false-negative asymmetry. A missed recording is never reviewed; a false positive
costs seconds of reading.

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
| `bitrate: '32k'` | ~4000 bytes/second, which makes size-to-duration math exact | Safe to change. `split()` reads this constant directly, so the chunking math self-adjusts. Raising it to `48k` helps noisy or overlapping-speaker audio |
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
  maxSizeBytes: 10 * 1024 * 1024,  // 10 MB ≈ 42 minutes at 32 kbps
  overlapSeconds: 2,
} as const;
```

`maxSizeBytes` is the threshold above which audio is split.

This is deliberately large. Every seam costs quality — the model loses context across
the boundary and the overlap can repeat a few words — so the best chunk count is
**one**. At 10 MB, most single recordings transcribe with no seams at all. The
earlier 4 MB default split a 45-minute meeting into three pieces for no benefit.

| Value | Effect |
|---|---|
| 4 MB | ~17 min per chunk. More seams, finer progress reporting |
| 10 MB *(default)* | ~42 min. Most recordings become a single chunk |
| 20 MB | ~85 min. Fewer seams still, but a failed chunk costs more to retry |
| >25 MB | **Rejected by `/api/transcribe`** |

Lower it if your platform caps request duration — see
[DEPLOYMENT.md](DEPLOYMENT.md#function-timeouts). Running locally there is no such
cap, which is why the default assumes you are not on serverless.

`overlapSeconds` controls how much each chunk backtracks. Below ~1 second you start
clipping words at boundaries; above ~5 seconds repeated phrases become obvious.

Context also carries across seams independently of the overlap: the tail of each
chunk's transcript is sent as `prompt` with the next chunk, which is what keeps
names and spellings consistent.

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

Configured by environment variable, defaulting to **120 requests per minute per IP**
on each route:

```ini
RATE_LIMIT_TRANSCRIBE_PER_MIN=120
RATE_LIMIT_POLISH_PER_MIN=120
```

The second one also covers `/api/analyze` and `/api/ask`.

The defaults are generous on purpose. VocaText is built to run locally against your
own key, where the only request source is you — and batch-processing fifteen
recordings legitimately fires a lot of requests. A tight limit there does nothing but
fail your own job halfway through. The earlier 10/min default could throttle a single
large batch.

**Lower these if anyone else can reach the deployment.** They are the only built-in
brake on someone else spending your OpenAI credits. See
[DEPLOYMENT.md](DEPLOYMENT.md#before-you-expose-this-publicly).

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
