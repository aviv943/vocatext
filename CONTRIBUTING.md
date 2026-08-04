# Contributing to VocaText

Thanks for being here. Bug reports, documentation fixes, and features are all welcome,
and small contributions are as valuable as large ones.

- [Ways to contribute](#ways-to-contribute)
- [Development setup](#development-setup)
- [Project layout](#project-layout)
- [Making a change](#making-a-change)
- [Coding conventions](#coding-conventions)
- [Commit messages](#commit-messages)
- [Pull request checklist](#pull-request-checklist)
- [Testing your changes](#testing-your-changes)
- [Good first issues](#good-first-issues)
- [Getting help](#getting-help)

---

## Ways to contribute

- **Report a bug.** Use the bug report template and include the console and server
  logs described in [TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md#how-to-gather-diagnostics).
  A report with logs is worth ten without.
- **Improve the docs.** Anything unclear, out of date, or missing. Documentation PRs
  need no prior discussion — just open one.
- **Fix a bug.** Small fixes can go straight to a PR.
- **Add a feature.** Open an issue first so we can agree on the approach before you
  invest time. See the [roadmap](README.md#roadmap) for things already wanted.
- **Add tests.** There are none yet, and several functions are pure and trivially
  testable. This is genuinely one of the most useful contributions available.

## Development setup

You need **Node.js 20+** and an **OpenAI API key**.

```bash
git clone https://github.com/YOUR-USERNAME/vocatext.git && cd vocatext
```

```bash
npm install
```

```bash
cp .env.example .env.local
```

Put your key in `.env.local`, then:

```bash
npm run dev
```

> **Never commit `.env.local`.** It is git-ignored, and it should stay that way. If a
> key ever lands in a commit, revoke it at
> [platform.openai.com/api-keys](https://platform.openai.com/api-keys) immediately —
> rewriting history is not enough once it has been pushed.

### Useful test material

Keep a few files around, because most bugs only appear at the edges:

| File | Exercises |
|---|---|
| A 30-second clip | Fast iteration on the happy path |
| A 30+ minute recording | The chunking path (compressed output over 4 MB) |
| A video file (`.mp4`, `.mov`) | Video track stripping |
| Non-English audio | Language detection and non-Latin rendering |
| A file with an intentionally wrong extension | Error handling |

Long files are where the interesting bugs live. Please test one before submitting
anything that touches the pipeline.

## Project layout

```
src/
├── app/
│   ├── api/transcribe/route.ts   # audio -> text
│   ├── api/polish/route.ts       # text -> streamed polished text
│   ├── layout.tsx                # fonts, metadata
│   ├── page.tsx                  # single-page UI
│   └── globals.css               # Tailwind theme + animations
├── components/                   # presentational only, no fetch calls
├── hooks/use-transcription.ts    # the pipeline state machine
└── lib/
    ├── audio-processor.ts        # FFmpeg.wasm transcode + chunking
    ├── openai.ts                 # OpenAI client factory
    ├── rate-limit.ts             # sliding-window limiter
    └── constants.ts              # config values, language list
```

[ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how these fit together and why. Worth
30 minutes before a non-trivial change.

## Making a change

1. **Fork and branch.** Use a descriptive branch name:
   ```bash
   git checkout -b fix/chunk-overlap-duplication
   ```
2. **Make the change.** Keep it focused — one concern per PR. A PR that fixes a bug
   *and* reformats three files is hard to review and hard to revert.
3. **Verify it:**
   ```bash
   npm run lint && npm run typecheck && npm run build
   ```
4. **Test manually** against a real file, including a long one if you touched the
   pipeline.
5. **Open the PR** and fill in the template.

## Coding conventions

The codebase is small and consistent. Match what is already there rather than
introducing a new style.

**TypeScript**

- No `any`. If a type is genuinely unknown, use `unknown` and narrow it.
- Explicit return types on exported functions.
- `interface` for object shapes, `type` for unions and aliases.
- Use `as const` for config objects so values stay literal.

**React**

- `'use client'` only where a component genuinely needs the browser.
- Wrap callbacks passed to children in `useCallback`.
- Components stay presentational — no `fetch` inside `components/`. Data flows down
  through props from the hook.

**Naming**

- Files: `kebab-case.ts` / `kebab-case.tsx`
- Components: `PascalCase`
- Functions and variables: `camelCase`
- Constants: `SCREAMING_SNAKE_CASE`

**Error handling** — the three rules the codebase already follows:

1. Fail early and locally; validate client-side for UX and server-side for safety.
2. Never swallow an error silently. Either surface it to the user or log enough
   context to debug it. Intentional no-ops get a `/* noop */` comment.
3. Distinguish cancellation from failure — `if (signal.aborted) return;` before any
   error handling.

**Comments** — explain *why*, not *what*. The code says what it does; the comment
should say why it does it that way. This one is a real example:

```ts
// +2s overlap so words are not clipped at chunk boundaries
const chunkDuration = Math.ceil(totalDuration / numChunks) + 2;
```

**Styling** — Tailwind utility classes inline. Custom animations and theme values go
in `globals.css`. The palette is zinc-based dark; stay within it unless the change is
specifically about theming.

## Commit messages

Conventional Commits, because they make the changelog writable:

```
feat: add SRT subtitle export
fix: prevent duplicate text at chunk boundaries
docs: clarify nginx proxy_buffering requirement
refactor: extract chunk duration calculation
test: add coverage for splitForPolishing
chore: bump next to 16.2.0
```

One logical change per commit. If you cannot describe it in one line, it is probably
two commits.

## Pull request checklist

Before requesting review:

```
[ ] npm run lint passes
[ ] npm run typecheck passes
[ ] npm run build succeeds
[ ] Tested manually with a real audio file
[ ] Tested with a long file if the pipeline changed
[ ] Docs updated if behaviour, config, or the API changed
[ ] No secrets, keys, or personal file names in the diff
[ ] The PR does one thing
```

PRs that change behaviour should say in the description **what** changed, **why**, and
**how you verified it**. Screenshots or a short clip help enormously for UI changes.

## Testing your changes

There is no automated suite yet, so manual verification matters. At minimum:

**Any change:** a short file transcribes end to end and the polished text streams in
progressively.

**Pipeline changes** (`audio-processor.ts`, `use-transcription.ts`): also test a file
whose *compressed* output exceeds 4 MB — roughly 20+ minutes of audio — to exercise
chunking, and check the console for the `[AudioProcessor] Splitting:` line.

**API changes:** exercise the error paths too. Wrong field name, oversized input,
missing key. Confirm the status codes still mean what
[API.md](docs/API.md#conventions) says they mean.

**Prompt changes:** test on a long, rambling recording, not a clean one. Compare word
counts between the Raw and Polished tabs — silent condensation is the failure mode,
and it only appears at length.

**Adding tests?** Please do. `splitForPolishing`, `checkRateLimit`, and `getClientIP`
are pure, dependency-free functions and are the natural starting point. Vitest fits
this stack well.

## Good first issues

If you want something concrete:

- **Add unit tests** for the pure functions above.
- **Self-host the FFmpeg core** under `public/` instead of loading it from unpkg —
  removes a third-party runtime dependency and makes a strict CSP feasible.
- **Fix word counting for space-free languages** in `splitForPolishing` (Chinese,
  Japanese, and Thai are currently under-counted dramatically).
- **Add `.srt` / `.vtt` export** using `whisper-1` with `response_format: 'verbose_json'`.
- **Improve error messages** — several currently pass raw upstream text straight
  through to the user.

## Getting help

- **Questions about the code:** open a
  [Discussion](https://github.com/aviv943/vocatext/discussions) or an issue.
- **Something is broken:** open an issue with the bug template and the logs from
  [TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md#how-to-gather-diagnostics).
- **Security vulnerability:** do **not** open a public issue — follow
  [SECURITY.md](SECURITY.md).

All participation is covered by the [Code of Conduct](CODE_OF_CONDUCT.md).

Thanks for contributing.
