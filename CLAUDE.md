@AGENTS.md

Claude-only: `scripts/cross-model-review.mjs` feeds a *consumer* repo's
`<base>:CLAUDE.md` (via `git show`, not this file) to the reviewing model as
"project rules". Keep consumer CLAUDE.md files short. This repo's working
notes live in AGENTS.md.
