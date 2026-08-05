# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Nothing yet. See the [roadmap](README.md#roadmap) for what is planned.

## [0.2.0] — 2026-08-05

Turns VocaText from a one-file-at-a-time transcriber into a tool for triaging a
pile of recordings you have not listened to.

### Added

**Batch workflow**
- Drop in any number of recordings at once. They queue and process sequentially,
  and one bad file no longer rejects the whole selection.
- Transcripts persist in IndexedDB, so a refresh, a crash, or a closed tab no
  longer discards hours of work. Nothing leaves the device.
- Search across every transcript at once, with match highlighting.
- `POST /api/analyze` — per-recording title, summary, topics, speakers, and key
  points, so you can tell what is in a recording without listening to it.
- **Focus topics.** Describe what you are looking for; every recording is judged
  against it and flagged with a supporting verbatim quote. Filter to matches only.
- `POST /api/ask` — ask one question across the whole library and get an answer
  with per-recording citations.
- Export every transcript in one file.

**Models**
- Default speech-to-text is now `gpt-transcribe`, the current recommended model.
- Optional **speaker diarization** via `gpt-4o-transcribe-diarize`, rendered as
  labelled speaker turns.
- Vocabulary hints (`keywords`) and scene context (`prompt`) are now sent to the
  models that support them — the biggest lever on proper-noun accuracy.
- All text tasks default to `gpt-5.6-terra`.
- **Per-task reasoning effort.** `low` for polish, `high` for analysis and
  questions, each overridable via `POLISH_EFFORT`, `ANALYZE_EFFORT`, and
  `ASK_EFFORT`. Only sent to models that accept it — pre-5.x models 400 on it,
  and `minimal` is not valid on the 5.6 tier.
- **The analyze prompt is now framed as triage rather than adjudication.** The
  earlier "be strict" wording proved unstable across reasoning-effort levels: on a
  transcript where a manager problem was only implied, it found the match at
  `low`, missed it at `medium`, and found it again at `high` — higher effort made
  the model apply the strictness harder and reject a real match. Reframing around
  "would someone investigating this want to read it?", with an explicit
  false-negative asymmetry, made the result stable at every effort level and
  raised confidence, while a control transcript still correctly matched nothing.
- New `src/lib/models.ts` capability registry so unsupported parameters are never
  sent to a model that would reject them.

### Fixed

- **The polish prompt claimed filler words had "already been removed".** Nothing
  in the pipeline did that, so the model was told its input was clean while the
  disfluencies were still present — discouraging edits and leaving the fillers in.
- **`temperature` is no longer sent to models that reject it.** GPT-5.5+ returns a
  hard 400 for any explicit temperature; the registry now omits it per model.
- **Truncated polish output is no longer silent.** `finish_reason: "length"` is
  detected and surfaced as a `truncated` badge instead of a transcript that
  quietly ends early.
- **Transient failures no longer discard the whole job.** Requests retry with
  exponential backoff, honouring `Retry-After`, and only for statuses where a
  retry can actually help.
- **Chunk splitting was quadratic.** `-ss` now precedes `-i`, so FFmpeg seeks
  instead of decoding and discarding from zero for every chunk.
- Empty polish segments fall back to raw text rather than dropping that part of
  the recording.

### Changed

- Chunk threshold raised from 4 MB to 10 MB (~42 minutes). Most single recordings
  now transcribe as one chunk with no seams at all.
- Audio is loudness-normalised before encoding, which measurably helps the quiet
  and uneven recordings that phones produce.
- Context carries across boundaries: the tail of each chunk seeds the next
  transcription, and the tail of each polished segment seeds the next polish.
- Rate limits raised to 120/min and made configurable, since throttling a local
  single-user tool only throttles its owner.
- Route `maxDuration` raised to 300s; the old 60s was a serverless-only concern.
- The polish prompt now explicitly forbids sanitising blunt, critical, or
  emotional statements, and forbids "correcting" the speaker.

### Removed

- `language-selector`, `progress-tracker`, and `transcription-result` components,
  and the `use-transcription` hook — superseded by the library UI and
  `src/lib/pipeline.ts`.

## [0.1.0] — 2026-08-04

First public release.

### Added

**Transcription pipeline**
- Browser-side audio processing with FFmpeg.wasm — media is transcoded to mono
  16 kHz 32 kbps MP3 before upload, so the original file never leaves the device.
- Automatic chunking of compressed audio above 4 MB, with a 2-second overlap between
  chunks so words are not clipped at boundaries.
- Speech-to-text through the OpenAI API, configurable via `TRANSCRIPTION_MODEL`
  (default `gpt-4o-transcribe`).
- Two-pass output: the raw transcript is preserved alongside a polished version.
- Streaming polish pass that renders token by token, configurable via `POLISH_MODEL`
  (default `gpt-4o-mini`).
- Segmentation of transcripts into ~2000-word units before polishing, to prevent the
  length-related quality decay that causes silent condensation.
- Optional translation into any supported language, applied in the same pass as
  polishing.
- Support for 99 languages with auto-detection or an explicit source hint.

**Interface**
- Drag-and-drop upload with client-side format and size validation (2 GB ceiling).
- Four-stage progress tracker with real download progress for the FFmpeg core.
- Raw / polished toggle, clipboard copy with a legacy fallback, and `.txt` download.
- Cancellation at any stage, which aborts in-flight requests and terminates the
  FFmpeg worker.
- Dark UI built with Tailwind CSS v4.

**API**
- `POST /api/transcribe` — multipart audio in, `{ text }` out. 25 MB cap.
- `POST /api/polish` — JSON text in, streamed `text/plain` out. 100,000 character cap.

**Security and robustness**
- Per-IP sliding-window rate limiting on both routes (10/min transcribe,
  20/min polish) with `Retry-After` headers.
- Security headers on every response: HSTS, `X-Frame-Options`,
  `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`.
- Server-side revalidation of all client-side input limits.
- Distinct `500` (deployment misconfigured) and `502` (upstream failure) error codes.

**Documentation**
- Full documentation set: tutorial, architecture, API reference, configuration,
  deployment, and troubleshooting guides.
- Contributing guide, code of conduct, and security policy.
- CI running lint, type check, and build; issue and PR templates; Dependabot.

[Unreleased]: https://github.com/aviv943/vocatext/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/aviv943/vocatext/releases/tag/v0.1.0
