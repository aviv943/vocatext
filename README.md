<div align="center">

# VocaText

**Transcribe a pile of recordings, then find the ones that matter.**

Drop in a folder of voice memos you have never listened to. VocaText compresses
them in your browser, transcribes them with OpenAI, summarises each one, flags the
ones matching what you are looking for, and lets you question the whole set at once.

Your original files never leave the device. Transcripts stay in your browser.

[![CI](https://github.com/aviv943/vocatext/actions/workflows/ci.yml/badge.svg)](https://github.com/aviv943/vocatext/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Next.js](https://img.shields.io/badge/Next.js-16-black?logo=next.js)](https://nextjs.org)
[![React](https://img.shields.io/badge/React-19-149eca?logo=react&logoColor=white)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

[Quick start](#quick-start) · [How it works](#how-it-works) · [Documentation](#documentation) · [Deploy](#deploy)

<img src="docs/assets/screenshot.png" alt="VocaText home screen: a drag-and-drop upload zone with source and output language selectors" width="820">

</div>

---

## The problem it solves

You have fifteen recordings on your phone. You do not remember which is which,
and listening to all of them would take a day.

VocaText transcribes them in one batch, then gives you three ways to find what you
need: a **summary and topic list** per recording, **focus topics** you describe in
your own words that get flagged with supporting quotes, and a **question box** that
answers across every transcript with citations.

## Why browser-side

Most transcription tools upload your raw media. VocaText re-encodes each file to
mono 16 kHz 32 kbps MP3 **in the browser** before anything is sent — a two-hour
1080p recording goes from ~1.5 GB to ~30 MB.

The compression is lossless *for this task*: speech models resample to 16 kHz mono
internally anyway, so the video track and the second channel were going to be
discarded regardless.

| | Server-side transcoding | VocaText |
|---|---|---|
| Bytes uploaded | Full original file | ~1–3% of it |
| Original media leaves device | Yes | **No** |
| Transcripts stored | On a server | **In your browser only** |
| Server compute | Transcoding + storage | None |

The honest cost: transcoding runs on your CPU, and the first run downloads ~30 MB
of FFmpeg WASM. See [Limits](#limits).

## Features

- **Batch everything** — drop in any number of files; they queue and run in order.
- **Survives a refresh** — transcripts persist in IndexedDB. Nothing is uploaded.
- **Automatic indexing** — every recording gets a title, summary, topics, key
  points, and apparent speakers.
- **Focus topics** — describe what you are hunting for in plain language. Each
  recording is judged against it and flagged with a verbatim supporting quote.
- **Ask across everything** — one question, answered over the whole library with
  per-recording citations.
- **Speaker labels** — optional diarization renders conversations as labelled turns.
- **Vocabulary hints** — supply names and jargon up front; the biggest single lever
  on proper-noun accuracy.
- **Raw and polished side by side** — the raw transcript is always preserved as the
  faithful record.
- **99 languages**, with optional translation in the same pass.
- **Search** across every transcript, with highlighting.

## How it works

```mermaid
flowchart TD
    A[Drop in N recordings] --> B[Queue]
    B --> C[FFmpeg.wasm: normalise + transcode to 16 kHz mono MP3]
    C --> D{Over 10 MB?}
    D -- No --> E[Single chunk, no seams]
    D -- Yes --> F[Split with 2s overlap]
    E --> G[POST /api/transcribe]
    F --> G
    G --> H[Raw transcript]
    H --> I[POST /api/polish - streamed]
    I --> J[Readable transcript]
    J --> K[POST /api/analyze]
    K --> L[Title, summary, topics, focus matches]
    L --> M[(IndexedDB)]
    M --> N[Search / POST /api/ask]
```

Each stage carries context into the next: the tail of one audio chunk seeds the
transcription of the following one, and the tail of one polished segment seeds the
next. That is what keeps names and terminology consistent across boundaries.

Full detail in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Quick start

**Prerequisites:** Node.js 20+, an [OpenAI API key](https://platform.openai.com/api-keys),
and a modern browser.

```bash
git clone https://github.com/aviv943/vocatext.git
```

```bash
cd vocatext && npm install
```

```bash
cp .env.example .env.local
```

Put your key in `.env.local`:

```ini
OPENAI_API_KEY=sk-...your key...
```

```bash
npm run dev
```

Open <http://localhost:3000>, drop in your recordings, and type what you are
looking for in the "What are you looking for?" box. The first run downloads the
FFmpeg WASM bundle (~30 MB, cached afterwards).

> **New to the codebase?** [docs/TUTORIAL.md](docs/TUTORIAL.md) rebuilds the whole
> pipeline from an empty Next.js app, one constraint at a time.

### Scripts

| Script | Does |
|---|---|
| `npm run dev` | Dev server on port 3000 |
| `npm run build` | Production build |
| `npm run start` | Serve the production build |
| `npm run lint` | ESLint |
| `npm run typecheck` | `tsc --noEmit` |

## Models

Defaults reflect what is currently recommended, and every entry was verified
against the live API rather than taken from documentation.

**Transcription** — choose per batch in the UI:

| Model | Accuracy | Vocabulary hints | Speaker labels |
|---|---|---|---|
| `gpt-transcribe` *(default)* | Best | ✅ | ✗ |
| `gpt-4o-transcribe-diarize` | Good | ✗ | ✅ |
| `gpt-4o-mini-transcribe` | Lower | ✗ | ✗ |
| `whisper-1` | Legacy | ✗ | ✗ |

> **The diarization trade-off is real.** In testing, the diarize model rendered
> "Kubernetes" as "Cúbernetes" and cannot take keyword hints to correct it. Use it
> when knowing *who said what* matters more than perfect proper nouns.

**Text** — `gpt-5.6-terra` throughout, with per-task **reasoning effort**: `low`
for polish (reformatting needs no deliberation) and `high` for analysis and
questions (deciding whether an obliquely-worded recording bears on your topic
genuinely does).

GPT-5.5+ models reject an explicit `temperature`, and pre-5.x models reject
`reasoning_effort`. [`src/lib/models.ts`](src/lib/models.ts) tracks which models
accept which parameters, so nothing is ever sent somewhere it would 400.

> **Higher effort is not automatically better.** With an earlier "be strict"
> analyze prompt, raising effort made the model *miss* a real match — it
> deliberated its way into rejecting an implied manager problem because nothing
> was stated outright. Reframing the prompt around triage fixed it. Details and
> the measurement are in
> [CONFIGURATION.md](docs/CONFIGURATION.md#reasoning-effort).

## Configuration

| Variable | Required | Default |
|---|---|---|
| `OPENAI_API_KEY` | **Yes** | — |
| `TRANSCRIPTION_MODEL` | No | `gpt-transcribe` |
| `POLISH_MODEL` | No | `gpt-5.6-terra` |
| `ANALYZE_MODEL` | No | `gpt-5.6-terra` |
| `ASK_MODEL` | No | `gpt-5.6-terra` |
| `POLISH_EFFORT` | No | `low` |
| `ANALYZE_EFFORT` | No | `high` |
| `ASK_EFFORT` | No | `high` |
| `RATE_LIMIT_TRANSCRIBE_PER_MIN` | No | `120` |
| `RATE_LIMIT_POLISH_PER_MIN` | No | `120` |

Everything else — chunk sizes, the polish prompt, audio encoding — is documented
in [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

## Documentation

| Document | Read it to |
|---|---|
| [Tutorial](docs/TUTORIAL.md) | Build the whole thing from scratch |
| [Architecture](docs/ARCHITECTURE.md) | Understand every design decision |
| [API reference](docs/API.md) | Call the four endpoints directly |
| [Configuration](docs/CONFIGURATION.md) | Tune models, chunking, prompts |
| [Deployment](docs/DEPLOYMENT.md) | Ship to Vercel, Docker, or your own box |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | Fix an error you are seeing |
| [Contributing](CONTRIBUTING.md) | Open a good pull request |

## Cost

You pay OpenAI directly. Transcription with `gpt-transcribe` is billed per minute
of audio; polish, analysis, and questions are billed per token.

The token-heavy half is polish, so `POLISH_MODEL` is the main cost lever — or turn
polish off entirely and keep raw transcripts only (see
[CONFIGURATION.md](docs/CONFIGURATION.md#recipes)). Current rates are on
[OpenAI's pricing page](https://openai.com/api/pricing/); they move often enough
that printing numbers here would only mislead you.

## Limits

- **Input file:** 2 GB each, enforced in the browser.
- **Per request:** 25 MB of audio; chunking targets 10 MB (~42 min).
- **First run:** ~30 MB FFmpeg WASM download, cached afterwards.
- **Transcoding speed depends on your CPU.** No server-side fallback.
- **Transcripts live in this browser.** Clearing site data deletes them. Use
  *Export all* for anything you need to keep.
- **Polished text is model-edited.** The raw transcript is the faithful record, and
  is always preserved — check it for anything that matters.
- **Chunk seams** use a 2-second overlap, so a few words can repeat. Most
  recordings under ~42 minutes have no seams at all.
- **Rate limiting is per-process**, so it is only partial protection on serverless.
  See [DEPLOYMENT.md](docs/DEPLOYMENT.md#rate-limiting-in-production).

## Deploy

Built to run locally, but it deploys anywhere Next.js does.

[![Deploy with Vercel](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Faviv943%2Fvocatext&env=OPENAI_API_KEY&envDescription=Your%20OpenAI%20API%20key&envLink=https%3A%2F%2Fplatform.openai.com%2Fapi-keys&project-name=vocatext&repository-name=vocatext)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Faviv943%2Fvocatext&env=OPENAI_API_KEY&envDescription=Your%20OpenAI%20API%20key&envLink=https%3A%2F%2Fplatform.openai.com%2Fapi-keys&project-name=vocatext&repository-name=vocatext)

> **Read [this first](docs/DEPLOYMENT.md#before-you-expose-this-publicly) before any
> public deploy.** The API routes are unauthenticated by design — anyone who can
> reach them spends your OpenAI credits.

## Roadmap

- [ ] Timestamped output and `.srt` / `.vtt` export
- [ ] Overlap-aware de-duplication at chunk seams
- [ ] Self-hosted FFmpeg core instead of the unpkg CDN
- [ ] Known-speaker references, to map diarized "Speaker A" onto real names
- [ ] Resume an interrupted recording instead of restarting it
- [ ] Automated test suite

## Contributing

Contributions welcome, from typo fixes to features — see
[CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).
Security issues go through [SECURITY.md](SECURITY.md), not public issues.

## License

[MIT](LICENSE) © Aviv Miranda

Built with [Next.js](https://nextjs.org), [FFmpeg.wasm](https://ffmpegwasm.netlify.app),
[Tailwind CSS](https://tailwindcss.com), and the [OpenAI API](https://platform.openai.com).
