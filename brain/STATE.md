# forge-ci — engineering state

## Current state

Provider repo for reusable GitHub Actions (`gates`, `open-pr`,
`cross-model-review`, `migrate`, `deploy-status`, `promote`) plus `self-test`.
Latest tagged release is **1.2.0** (2026-10-15): repo is private; jobs that
check it out mint a `forge-ci-app` token. Consumers pin
`uses: ...@v1` with `forge-ci-ref: v1`. This repo does **not** call its own
workflows — `self-test.yml` is the CI.

Canonical agent context is `AGENTS.md`. `CLAUDE.md` is a thin `@AGENTS.md`
pointer.

## Active work

- [PR #1](https://github.com/NetNerd-Ventures/forge-ci/pull/1)
  `feat(gates): pin gitleaks CLI with checksum and range scan`
  (`cursor/gitleaks-secret-scanning-1e3e` → `main`). **Open, not draft**,
  auto-merge off. Waiting on Andy; do not merge from this session.
- [PR #3](https://github.com/NetNerd-Ventures/forge-ci/pull/3)
  `wip: make AGENTS.md canonical and add agent handoff files`
  (`cursor/agents-md-canonical-handoff-abba` → `main`). **Draft**,
  auto-merge off, never merge. Docs/config only.

## Open tasks

No `.cleo/todo.json` in this repo.

## Next steps

1. Andy reviews this draft docs/config PR. Leave it draft; do not merge.
2. Andy reviews PR #1 (gitleaks) separately. Do not merge or retag `v1`
   unless he asks.
3. Do not add consumer caller workflows here (this **is** forge-ci).

Last updated: 2026-10-18 by Cursor cloud agent

Wiki: `LLM Wiki/Projects/forge-ci.md` (`[[Projects/forge-ci]]`)
