<div align="center">

# VocaText

**Upload audio or video — get a clean, polished transcript.**

VocaText compresses media in your browser, transcribes it with OpenAI, and streams
back a readable transcript. 99 languages, optional translation, no upload of your
original file.

[![CI](https://github.com/aviv943/vocatext/actions/workflows/ci.yml/badge.svg)](https://github.com/aviv943/vocatext/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Next.js](https://img.shields.io/badge/Next.js-16-black?logo=next.js)](https://nextjs.org)
[![React](https://img.shields.io/badge/React-19-149eca?logo=react&logoColor=white)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

[Quick start](#quick-start) · [How it works](#how-it-works) · [Documentation](#documentation) · [Deploy](#deploy) · [Contributing](#contributing)

<img src="docs/assets/screenshot.png" alt="VocaText home screen: a drag-and-drop upload zone with source and output language selectors" width="820">

</div>

---

## Table of contents

- [What it does](#what-it-does)
- [Why it is built this way](#why-it-is-built-this-way)
- [Features](#features)
- [How it works](#how-it-works)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [Project structure](#project-structure)
- [Documentation](#documentation)
- [Cost](#cost)
- [Deploy](#deploy)
- [Limits and known constraints](#limits-and-known-constraints)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [Security](#security)
- [License](#license)

---

## What it does

Drop in a lecture recording, a podcast, a meeting capture, or a video file. VocaText
gives you back two things:

1. **Raw transcript** — what the speech-to-text model actually heard.
2. **Polished transcript** — the same content with paragraph breaks, corrected
   punctuation, and cleaned-up grammar, streamed token by token as it is produced.

Optionally, the polished pass also **translates** the result into any of 99
supported languages.

Both versions are available side by side, and either can be copied to the clipboard
or downloaded as a `.txt` file.

## Why it is built this way

Most transcription tools upload your raw media file to a server. That is slow, it is
expensive to host, and it means your audio sits on someone else's disk.

VocaText takes a different route: **the heavy lifting happens in your browser.**

A WebAssembly build of FFmpeg runs client-side and re-encodes your file down to mono,
16 kHz, 32 kbps MP3 before anything leaves the machine. A two-hour recording that
started as a 1.5 GB video becomes roughly 30 MB of audio. Only that compressed audio
is sent to the API.

The practical consequences:

| | Server-side transcoding | VocaText (browser-side) |
|---|---|---|
| Bytes uploaded | Full original file | ~1–3% of the original |
| Original media leaves device | Yes | No |
| Server CPU for transcoding | High | None |
| Cold-start / queue latency | Yes | No |
| Works on a $0 hosting tier | Rarely | Yes |

The trade-off is honest and worth stating: transcoding runs on the user's CPU, so a
long file takes real time on a slow machine, and the first run downloads roughly
30 MB of FFmpeg WASM. See [Limits](#limits-and-known-constraints).

## Features

- **Browser-side compression** — FFmpeg via WebAssembly; your original file never
  leaves the device.
- **Automatic chunking** — files that exceed the API's per-request limit are split
  into overlapping segments and stitched back together.
- **Streaming polish** — the cleaned-up transcript renders as it is generated, so
  you are never staring at a spinner.
- **99 languages** — auto-detect the source, or pin it explicitly for better
  accuracy on short or accented audio.
- **Translation built in** — pick a different output language and the polish pass
  translates as it formats.
- **Wide format support** — MP3, WAV, M4A, FLAC, OGG, AAC, MP4, MOV, WebM, MKV,
  AVI, MPEG, 3GP. Up to 2 GB.
- **Raw / polished toggle** — inspect exactly what the model heard before it was
  cleaned up.
- **Rate limited by default** — per-IP limits on both API routes out of the box.
- **Security headers** — HSTS, `X-Frame-Options`, `X-Content-Type-Options`,
  `Referrer-Policy`, and a restrictive `Permissions-Policy` are set in
  `next.config.ts`.
- **No database, no auth, no state** — deploy it and it runs.

## How it works

```mermaid
flowchart TD
    A[User drops audio/video file] --> B[FFmpeg.wasm loads in browser]
    B --> C[Transcode: mono, 16 kHz, 32 kbps MP3]
    C --> D{Compressed size > 4 MB?}
    D -- No --> E[Single chunk]
    D -- Yes --> F[Split into N overlapping chunks]
    E --> G[POST /api/transcribe per chunk]
    F --> G
    G --> H[OpenAI speech-to-text]
    H --> I[Join chunk transcripts = raw text]
    I --> J[Group into ~2000-word segments]
    J --> K[POST /api/polish per segment]
    K --> L[OpenAI chat completion, streamed]
    L --> M[Polished text renders live]
    M --> N[Copy or download .txt]
```

The pipeline in prose:

1. **Load.** `AudioProcessor` fetches the FFmpeg core (`.js` + `.wasm`) from a CDN
   and instantiates it. Download progress is reported to the UI.
2. **Transcode.** The file is written to FFmpeg's virtual filesystem and re-encoded
   with `-vn -ac 1 -ar 16000 -b:a 32k -f mp3`. Video is discarded; speech survives
   16 kHz mono comfortably because that is what speech models expect anyway.
3. **Chunk.** If the result exceeds 4 MB, it is split by duration derived from the
   known bitrate, with a 2-second overlap between chunks so words are not clipped at
   the seams.
4. **Transcribe.** Each chunk is POSTed to `/api/transcribe` as multipart form data.
   The route validates size, applies a rate limit, and forwards to OpenAI. Chunk
   transcripts are concatenated into the raw text.
5. **Polish.** Chunks are regrouped into segments of at most ~2000 words and sent to
   `/api/polish`, which streams the model's response straight back to the browser as
   `text/plain`. The system prompt is deliberately restrictive — it forbids
   summarising and requires the output to be at least 95% of the input length,
   because the failure mode of "clean this up" prompts is silent condensation.
6. **Deliver.** Both texts land in the result view.

A full walkthrough of every module lives in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Quick start

### Prerequisites

- **Node.js 20 or newer** (Next.js 16 requires it)
- **An OpenAI API key** — [create one here](https://platform.openai.com/api-keys)
- A modern browser with WebAssembly support (any current Chrome, Edge, Firefox, or
  Safari)

### Install and run

```bash
git clone https://github.com/aviv943/vocatext.git
```

```bash
cd vocatext && npm install
```

Create your local environment file from the template:

```bash
cp .env.example .env.local
```

Open `.env.local` and set your key:

```ini
OPENAI_API_KEY=sk-...your key...
```

Start the dev server:

```bash
npm run dev
```

Open <http://localhost:3000> and drop in a file. The first transcription downloads
the FFmpeg WASM bundle (~30 MB, browser-cached afterwards), so give it a moment.

> **New to the codebase?** [docs/TUTORIAL.md](docs/TUTORIAL.md) rebuilds the whole
> pipeline from an empty Next.js app, one commented step at a time. It is the fastest
> way to understand *why* each piece exists.

### Available scripts

| Script | What it does |
|---|---|
| `npm run dev` | Start the dev server on port 3000 |
| `npm run build` | Production build |
| `npm run start` | Serve the production build |
| `npm run lint` | ESLint across the project |
| `npm run typecheck` | `tsc --noEmit` type check |

## Configuration

Everything is configured through environment variables. Only one is required.

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `OPENAI_API_KEY` | **Yes** | — | Server-side OpenAI credential |
| `TRANSCRIPTION_MODEL` | No | `gpt-4o-transcribe` | Speech-to-text model |
| `POLISH_MODEL` | No | `gpt-4o-mini` | Model for the polish/translate pass |

Tuning knobs that are not env vars — chunk sizes, audio bitrate, rate limits, the
polish system prompt — are documented with their file locations and trade-offs in
[docs/CONFIGURATION.md](docs/CONFIGURATION.md).

> **Key safety.** `OPENAI_API_KEY` is read only inside route handlers on the server.
> It is never prefixed with `NEXT_PUBLIC_`, so Next.js will not inline it into the
> client bundle. `.env.local` is git-ignored.

## Project structure

```
vocatext/
├── src/
│   ├── app/
│   │   ├── api/
│   │   │   ├── transcribe/route.ts   # POST audio chunk -> transcript text
│   │   │   └── polish/route.ts       # POST text -> streamed polished text
│   │   ├── layout.tsx                # Root layout, fonts, SEO metadata
│   │   ├── page.tsx                  # Single-page UI and state orchestration
│   │   └── globals.css               # Tailwind v4 theme and animations
│   ├── components/
│   │   ├── upload-zone.tsx           # Drag-and-drop + validation
│   │   ├── language-selector.tsx     # Source and output language pickers
│   │   ├── progress-tracker.tsx      # Four-stage progress display
│   │   └── transcription-result.tsx  # Raw/polished toggle, copy, download
│   ├── hooks/
│   │   └── use-transcription.ts      # The client-side pipeline state machine
│   └── lib/
│       ├── audio-processor.ts        # FFmpeg.wasm transcode + chunking
│       ├── openai.ts                 # Lazily-constructed OpenAI client
│       ├── rate-limit.ts             # In-memory sliding-window limiter
│       └── constants.ts              # Audio config, limits, language list
├── docs/                             # Full documentation set
├── .github/                          # CI, issue/PR templates, Dependabot
└── .env.example                      # Environment template
```

## Documentation

| Document | Read it when you want to |
|---|---|
| [Tutorial](docs/TUTORIAL.md) | Build the whole thing from scratch, step by step |
| [Architecture](docs/ARCHITECTURE.md) | Understand the pipeline and every design decision |
| [API reference](docs/API.md) | Call `/api/transcribe` and `/api/polish` directly |
| [Configuration](docs/CONFIGURATION.md) | Tune models, chunk sizes, rate limits, prompts |
| [Deployment](docs/DEPLOYMENT.md) | Ship to Vercel, Docker, or your own server |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | Fix a specific error you are seeing |
| [Contributing](CONTRIBUTING.md) | Open a good pull request |
| [Security policy](SECURITY.md) | Report a vulnerability |

## Cost

VocaText has no cost of its own — you pay OpenAI directly for two things per file:

1. **Transcription**, billed by audio duration.
2. **Polish**, billed by input + output tokens. A rough rule: 1 hour of speech is
   roughly 9,000–10,000 words, which is roughly 12,000–14,000 tokens *each* way.

Because the polish pass is the token-hungry half, the cheapest meaningful lever is
`POLISH_MODEL`. Current per-model rates are on
[OpenAI's pricing page](https://openai.com/api/pricing/) — they change often enough
that pinning numbers in a README would only mislead you.

To transcribe without paying for polish at all, see the "disable polishing" recipe in
[docs/CONFIGURATION.md](docs/CONFIGURATION.md).

## Deploy

The fastest path is Vercel, which needs no configuration beyond the API key:

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Faviv943%2Fvocatext&env=OPENAI_API_KEY&envDescription=Your%20OpenAI%20API%20key&envLink=https%3A%2F%2Fplatform.openai.com%2Fapi-keys&project-name=vocatext&repository-name=vocatext)

Docker, self-hosting behind nginx, and the platform-specific gotchas (function
timeouts, body size limits, why the in-memory rate limiter behaves differently on
serverless) are covered in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Limits and known constraints

Stated plainly, so nothing surprises you in production:

- **Input file:** 2 GB maximum, enforced client-side in `upload-zone.tsx`.
- **Per-request audio:** 25 MB, enforced in `/api/transcribe`. Chunking targets 4 MB
  to stay comfortably under it.
- **Polish input:** 100,000 characters per request.
- **Route duration:** both routes declare `maxDuration = 60`. Very long single chunks
  can exceed this on slow connections.
- **First-run download:** ~30 MB of FFmpeg WASM, cached by the browser afterwards.
- **Transcoding speed depends on the user's CPU.** A multi-hour file on an old laptop
  is genuinely slow. There is no server-side fallback.
- **Rate limiting is in-memory and per-instance.** It is real protection for a single
  long-running server and only partial protection on serverless, where each instance
  keeps its own counters. Use a shared store (Redis, Upstash) if you need strict
  limits — see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
- **No persistence.** Refreshing the page loses the transcript. This is deliberate:
  there is no database and nothing is stored server-side.
- **Chunk boundaries use a fixed 2-second overlap,** which prevents clipped words but
  can occasionally repeat a few words across a seam.

## Roadmap

Ideas that would make good contributions, roughly in order of value:

- [ ] Speaker diarisation ("who said what")
- [ ] Timestamped output and `.srt` / `.vtt` subtitle export
- [ ] Redis-backed rate limiting for multi-instance deployments
- [ ] Resume an interrupted transcription instead of restarting
- [ ] Self-hosted FFmpeg core instead of the unpkg CDN
- [ ] Overlap-aware de-duplication at chunk seams
- [ ] Batch upload of several files
- [ ] Automated test suite

Picking one up? Open an issue first so effort is not duplicated —
[CONTRIBUTING.md](CONTRIBUTING.md) has the details.

## Contributing

Contributions are genuinely welcome, from typo fixes to whole features. Start with
[CONTRIBUTING.md](CONTRIBUTING.md) for the setup, coding conventions, and PR
checklist. All participants are expected to follow the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Security

Please do not open a public issue for security problems. The disclosure process is in
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © Aviv Miranda

Built with [Next.js](https://nextjs.org), [FFmpeg.wasm](https://ffmpegwasm.netlify.app),
[Tailwind CSS](https://tailwindcss.com), and the [OpenAI API](https://platform.openai.com).
