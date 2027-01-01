# Stream the Anthropic review so large diffs finish

Goal: a diff up to `diffCapBytes` does not end in `stop_reason: max_tokens`.
Non-goals: model, effort, vendor exclusion, diff cap, verdict, OpenAI/xAI limits.

### Task 1: stream Anthropic with its own limits
- [x] Failing tests with a fake streamed response, then the parser, config and job timeout.
- Gate: `bash test/run.sh`

## Post-merge verification
- A ~150 KB diff reviewed by Anthropic ends `end_turn`; read the logged usage.
