#!/usr/bin/env bash
# Resolve the JS package manager of a consumer checkout.
#
# Used by cross-model-review.yml before actions/setup-node. setup-node v5
# turns on package-manager caching by itself when package.json has
# `packageManager`, and for pnpm that runs `pnpm store path`. Without pnpm
# on PATH the job dies with "Unable to locate executable file: pnpm".
#
# Prints one of: pnpm, yarn, npm.
# If GITHUB_OUTPUT is set, also writes:
#   manager=<that>
#   cache=pnpm   when manager is pnpm and pnpm-lock.yaml exists
#   cache=       otherwise (npm/yarn keep today's unset-cache behaviour)
#
# Environment:
#   REPO_ROOT   Consumer repo root (default: $PWD)
set -euo pipefail

root="${REPO_ROOT:-$PWD}"

manager=npm
if [ -f "$root/pnpm-lock.yaml" ]; then
  manager=pnpm
elif [ -f "$root/package.json" ]; then
  field=$(sed -n 's/^.*"packageManager"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$root/package.json" | head -n 1)
  case "$field" in
    pnpm@*) manager=pnpm ;;
  esac
fi
if [ "$manager" != pnpm ] && [ -f "$root/yarn.lock" ]; then
  manager=yarn
fi

cache=""
if [ "$manager" = pnpm ] && [ -f "$root/pnpm-lock.yaml" ]; then
  cache=pnpm
fi

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "manager=$manager" >> "$GITHUB_OUTPUT"
  echo "cache=$cache" >> "$GITHUB_OUTPUT"
fi

printf '%s\n' "$manager"
