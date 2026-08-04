# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Nothing yet. See the [roadmap](README.md#roadmap) for what is planned.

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
