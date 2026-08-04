# Description

<!-- What does this change, and why? Link any related issue: "Fixes #123". -->

## Type of change

<!-- Tick all that apply. -->

- [ ] Bug fix (non-breaking change that fixes an issue)
- [ ] New feature (non-breaking change that adds capability)
- [ ] Breaking change (existing behaviour changes)
- [ ] Documentation
- [ ] Refactor (no behaviour change)
- [ ] Chore (build, CI, dependencies)

## How was this tested?

<!--
Be specific. "Tested locally" is not useful; "transcribed a 40-minute MP4, which
produced 3 chunks, and confirmed no text was lost at the seams" is.

If you touched the pipeline, please test with a file whose *compressed* output
exceeds 4 MB (roughly 20+ minutes of audio) so chunking is exercised.
-->

- [ ] Transcribed a short file end to end
- [ ] Transcribed a long file (chunking path exercised)
- [ ] Tested a video file
- [ ] Tested a non-English file
- [ ] Tested translation output
- [ ] Exercised the relevant error paths
- [ ] Not applicable (docs or CI only)

**Details:**

<!-- What you actually ran, and what you observed. -->

## Checklist

- [ ] `npm run lint` passes
- [ ] `npm run typecheck` passes
- [ ] `npm run build` succeeds
- [ ] Documentation updated if behaviour, configuration, or the API changed
- [ ] `CHANGELOG.md` updated under `Unreleased` for anything user-facing
- [ ] No secrets, API keys, or personal file paths in the diff
- [ ] This PR does one thing

## Screenshots

<!-- Required for UI changes. Before and after if you are modifying something existing. -->

## Notes for reviewers

<!-- Anything you are unsure about, deliberately left out, or want a second opinion on. -->
