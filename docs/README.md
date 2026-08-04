# VocaText documentation

Everything written about the project, in the order most people need it.

## Start here

| If you want to… | Read |
|---|---|
| Get it running locally | [Quick start](../README.md#quick-start) |
| Understand the code by building it | [Tutorial](TUTORIAL.md) |
| Understand the code by reading about it | [Architecture](ARCHITECTURE.md) |
| Call the endpoints yourself | [API reference](API.md) |
| Change how it behaves | [Configuration](CONFIGURATION.md) |
| Ship it somewhere | [Deployment](DEPLOYMENT.md) |
| Fix an error you are seeing | [Troubleshooting](TROUBLESHOOTING.md) |
| Contribute a change | [Contributing](../CONTRIBUTING.md) |
| Report a vulnerability | [Security policy](../SECURITY.md) |

## The documents

### [Tutorial](TUTORIAL.md)
Rebuilds VocaText from an empty Next.js app in twelve steps. Each piece is introduced
by the constraint that forced it — browser-side FFmpeg, chunking maths, prompt design,
streaming, hardening. 60–90 minutes. The best entry point if you learn by doing.

### [Architecture](ARCHITECTURE.md)
The system as it stands: the three layers, the full data flow, and every significant
design decision with the trade-off it accepted. Ends with a frank list of known
weaknesses.

### [API reference](API.md)
`POST /api/transcribe` and `POST /api/polish` — request shapes, response formats,
every error string, rate limits, and working `curl` and JavaScript examples.

### [Configuration](CONFIGURATION.md)
Every tunable value, where it lives, and what changes when you turn it: models, audio
encoding, chunk sizes, segment sizes, rate limits, the polish prompt, security
headers. Ends with recipes for cheapest, highest-quality, and verbatim setups.

### [Deployment](DEPLOYMENT.md)
Vercel, Docker, systemd + nginx, and the platform gotchas that actually bite —
function timeouts, body size limits, proxy buffering that silently breaks streaming,
and rate limiting across multiple instances. Read the first section before any public
deploy.

### [Troubleshooting](TROUBLESHOOTING.md)
Symptom → cause → fix, grouped by pipeline stage. Also covers how to gather the logs
that make a bug report actionable.

## Conventions used in these docs

- Shell commands are shown one per fenced block so they can be copied or run directly.
- File references link to the real source, e.g.
  [`src/lib/audio-processor.ts`](../src/lib/audio-processor.ts).
- Blockquotes marked **bold** flag something that will cost you time or money if
  ignored.
- Trade-offs are stated as *chose / cost / bought*, because a decision without its cost
  is marketing, not documentation.
