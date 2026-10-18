# STATE — open threads

A living, prunable list of what is actually **open**. One line each; link to the note that
has the detail. **Delete a line when the thread closes** — an open-threads file nobody
prunes stops being trusted, and an untrusted one is worse than none.

Wiki: `LLM Wiki/Projects/software-development-factory.md` (Obsidian `[[Projects/software-development-factory]]`).
**Last pruned:** 2026-10-18 (created by Grok Bot for the context-standard PR)

## Current state

- `main` at `51c54d3` (PR #2, 2026-10-15): forge-ci is checked out with a `forge-ci-app`
  token so the repo can stay private. Last `self-test` on `main` succeeded (2026-10-15).
- `v1` is the moving major tag consumers pin (= v1.2.0 per the standing rules).

## In flight

- This PR (`wip/context-standard`): AGENTS.md canonical, CLAUDE.md pointer, Cursor rule,
  this file. Docs only; no workflow, script or README changes.
- [#4](https://github.com/NetNerd-Ventures/forge-ci/pull/4) — `open-pr` drafts by default,
  optional `integration-branch`, skip when app secrets are missing (draft; waits on Andy's
  ship before release + moving `v1`).
- [#5](https://github.com/NetNerd-Ventures/forge-ci/pull/5) — `gates` optional
  `pnpm-version` (draft).
- [#3](https://github.com/NetNerd-Ventures/forge-ci/pull/3) — earlier, broader draft of this
  context change (also adds `.claude/`, `.codex/`, README edit). Overlaps this PR; Andy to
  pick one and close the other.
- [#1](https://github.com/NetNerd-Ventures/forge-ci/pull/1) — pin gitleaks CLI with checksum
  and range scan (open, not draft).

## Open tasks

- `scripts/cross-model-review.mjs` reads only `<base>:CLAUDE.md` as project rules. Repos
  whose CLAUDE.md is now just `@AGENTS.md` (loom, council, and these context PRs) hand the
  reviewer an empty rule set. Needs a script change (read AGENTS.md, or follow the `@`
  import) in a separate PR.

## Waiting on someone

- Andy: ship go for #4 (release + move `v1`); merge go for this PR.
