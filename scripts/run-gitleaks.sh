#!/usr/bin/env bash
set -euo pipefail

# ─────────────────────────────────────────────────────────────
# Pinned gitleaks CLI scan.
#
# Downloads the official linux_x64 tarball, verifies its SHA-256, then
# scans the consumer git repo. The gitleaks GitHub Action is not used:
# that wrapper requires a paid license on GitHub Organization repos; the
# CLI is MIT and does not.
#
# Usage (CI):  bash scripts/run-gitleaks.sh
# Usage (local, linux x64): same; other OS/arch: set GITLEAKS_BIN.
#
# Default scan is the commits in the current GitHub event (PR, push, or
# merge group). Set GITLEAKS_FULL_HISTORY=true for the whole fetched
# history (one-time baseline). A local run with no GITHUB_EVENT_NAME
# also scans full history.
#
# Optional per-repo config, picked up from REPO_ROOT:
#   .gitleaks.toml     custom rules / [allowlist]
#   .gitleaksignore    fingerprint allowlist (auto-loaded by gitleaks)
#
# Environment:
#   REPO_ROOT              Consumer repo root (default: $PWD)
#   GITLEAKS_FULL_HISTORY  true → scan every fetched commit
#   GITHUB_EVENT_NAME      pull_request | push | merge_group | …
#   PR_BASE_SHA / PR_HEAD_SHA
#   PUSH_BEFORE / PUSH_AFTER     github.event.before / .after
#   MERGE_GROUP_BASE_SHA / MERGE_GROUP_HEAD_SHA
#   GITLEAKS_BIN           skip install; use this binary
# ─────────────────────────────────────────────────────────────

REPO_ROOT="${REPO_ROOT:-$PWD}"
GITLEAKS_VERSION="8.30.1"
GITLEAKS_SHA256="551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb"
ZERO_SHA="0000000000000000000000000000000000000000"

is_sha() {
  case "$1" in
    *[!0-9a-fA-F]*|'') return 1 ;;
  esac
  [ "${#1}" -eq 40 ]
}

install_gitleaks() {
  local dest tarball url bin
  dest="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
  tarball="$dest/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz"
  url="https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz"

  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64|Linux-amd64) ;;
    *)
      echo "gitleaks installer is linux_x64; set GITLEAKS_BIN on this platform ($(uname -s) $(uname -m))" >&2
      exit 1
      ;;
  esac

  echo "Downloading ${url}" >&2
  curl --fail --show-error --silent --location --retry 3 --retry-delay 2 \
    --output "$tarball" "$url"
  printf '%s  %s\n' "$GITLEAKS_SHA256" "$tarball" | sha256sum --check --strict - >&2
  tar -xzf "$tarball" -C "$dest" gitleaks
  bin="$dest/gitleaks"
  chmod 0755 "$bin"
  rm -f "$tarball"
  installed="$("$bin" version)"
  if [ "$installed" != "$GITLEAKS_VERSION" ]; then
    echo "gitleaks version mismatch: got '$installed' want '$GITLEAKS_VERSION'" >&2
    exit 1
  fi
  echo "Installed gitleaks ${installed}" >&2
  printf '%s\n' "$bin"
}

log_opts_for_event() {
  local event before after mb head_sha
  if [ "${GITLEAKS_FULL_HISTORY:-}" = "true" ]; then
    echo "gitleaks: full-history scan" >&2
    return 0
  fi

  event="${GITHUB_EVENT_NAME:-}"
  if [ -z "$event" ]; then
    echo "gitleaks: local run, scanning full history" >&2
    return 0
  fi

  case "$event" in
    pull_request)
      if ! is_sha "${PR_BASE_SHA:-}" || ! is_sha "${PR_HEAD_SHA:-}"; then
        echo "gitleaks: PR base/head SHA missing or invalid (base='${PR_BASE_SHA:-}' head='${PR_HEAD_SHA:-}')" >&2
        exit 1
      fi
      echo "gitleaks: PR range ${PR_BASE_SHA}..${PR_HEAD_SHA}" >&2
      printf '%s\n' "${PR_BASE_SHA}..${PR_HEAD_SHA}"
      ;;
    merge_group)
      if ! is_sha "${MERGE_GROUP_BASE_SHA:-}" || ! is_sha "${MERGE_GROUP_HEAD_SHA:-}"; then
        echo "gitleaks: merge_group base/head SHA missing or invalid (base='${MERGE_GROUP_BASE_SHA:-}' head='${MERGE_GROUP_HEAD_SHA:-}')" >&2
        exit 1
      fi
      echo "gitleaks: merge_group range ${MERGE_GROUP_BASE_SHA}..${MERGE_GROUP_HEAD_SHA}" >&2
      printf '%s\n' "${MERGE_GROUP_BASE_SHA}..${MERGE_GROUP_HEAD_SHA}"
      ;;
    push)
      before="${PUSH_BEFORE:-}"
      after="${PUSH_AFTER:-}"
      if [ "$before" = "$ZERO_SHA" ]; then
        # New branch or first push: GitHub reports forty zeros for before.
        # Scan the unique commits vs origin/HEAD when that ref exists;
        # otherwise the tip only (same fallback as the upstream Action wrapper).
        if git rev-parse --verify --quiet origin/HEAD >/dev/null; then
          mb="$(git merge-base HEAD origin/HEAD 2>/dev/null || true)"
          head_sha="$(git rev-parse HEAD)"
          if is_sha "$mb" && [ "$mb" != "$head_sha" ]; then
            echo "gitleaks: new ref, range ${mb}..HEAD" >&2
            printf '%s\n' "${mb}..HEAD"
            return 0
          fi
        fi
        if is_sha "$after"; then
          echo "gitleaks: new ref, scanning tip ${after}" >&2
          printf '%s\n' "-1 ${after}"
        else
          echo "gitleaks: new ref with no after SHA, scanning tip" >&2
          printf '%s\n' "-1"
        fi
      else
        if ! is_sha "$before" || ! is_sha "$after"; then
          echo "gitleaks: push before/after SHA missing or invalid (before='${before}' after='${after}')" >&2
          exit 1
        fi
        echo "gitleaks: push range ${before}..${after}" >&2
        printf '%s\n' "${before}..${after}"
      fi
      ;;
    *)
      echo "gitleaks: event ${event} without gitleaks-full-history; scanning HEAD only. Re-run with gitleaks-full-history=true for the whole repo." >&2
      printf '%s\n' "-1"
      ;;
  esac
}

cd "$REPO_ROOT"

if [ -n "${GITLEAKS_BIN:-}" ]; then
  bin="$GITLEAKS_BIN"
else
  bin="$(install_gitleaks)"
fi

cfg=()
if [ -f .gitleaks.toml ]; then
  echo "gitleaks: using .gitleaks.toml"
  cfg=(--config .gitleaks.toml)
fi
if [ -f .gitleaksignore ]; then
  echo "gitleaks: .gitleaksignore present (fingerprint allowlist)"
fi

log_opts="$(log_opts_for_event)"

args=(git --redact --verbose --no-banner --exit-code 1)
if [ ${#cfg[@]} -gt 0 ]; then
  args+=("${cfg[@]}")
fi
if [ -n "$log_opts" ]; then
  args+=(--log-opts "$log_opts")
fi

"$bin" "${args[@]}" .
