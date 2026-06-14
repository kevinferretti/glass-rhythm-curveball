#!/usr/bin/env bash
set -euo pipefail

DEPLOY_ROOT="${DEPLOY_ROOT:-/opt/glass-rhythm-curveball}"
SOURCE_REPO="${SOURCE_REPO:-$DEPLOY_ROOT/source}"
STATE_DIR="${STATE_DIR:-$DEPLOY_ROOT/shared/auto-deploy}"
STATE_FILE="$STATE_DIR/deployed-sha"
LOCK_FILE="$STATE_DIR/deploy.lock"
BRANCH="${BRANCH:-main}"
REPO_URL="${REPO_URL:-}"
TARGET_SHA="${TARGET_SHA:-}"

APP_URL="${APP_URL:-https://curveball.demos.kevinferretti.com/}"
HEALTH_URL="${HEALTH_URL:-https://curveball.demos.kevinferretti.com/healthz}"
WS_URL="${WS_URL:-wss://curveball.demos.kevinferretti.com/multiplayer}"

bootstrap_repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

log() {
  printf '[%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

require_command flock
require_command git
require_command npm

mkdir -p "$STATE_DIR"
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  log "Another deploy check is already running."
  exit 0
fi

if [ -z "$REPO_URL" ]; then
  REPO_URL="$(git -C "$bootstrap_repo" config --get remote.origin.url)"
fi

if [ -z "$REPO_URL" ]; then
  echo "REPO_URL is not set and no origin URL was found in $bootstrap_repo." >&2
  exit 1
fi

if [ ! -d "$SOURCE_REPO/.git" ]; then
  log "Creating managed source checkout at $SOURCE_REPO."
  mkdir -p "$(dirname "$SOURCE_REPO")"
  git clone --branch "$BRANCH" "$REPO_URL" "$SOURCE_REPO"
fi

cd "$SOURCE_REPO"

current_branch="$(git rev-parse --abbrev-ref HEAD)"
if [ "$current_branch" != "$BRANCH" ]; then
  log "Switching managed source checkout from $current_branch to $BRANCH."
  git checkout "$BRANCH"
fi

if [ -n "$(git status --short)" ]; then
  echo "Managed source checkout is dirty; refusing to deploy from $SOURCE_REPO." >&2
  git status --short >&2
  exit 1
fi

log "Fetching origin/$BRANCH."
git fetch origin "$BRANCH"

before_sha="$(git rev-parse HEAD)"
target_ref="origin/$BRANCH"
if [ -n "$TARGET_SHA" ]; then
  if ! git cat-file -e "$TARGET_SHA^{commit}" 2>/dev/null; then
    echo "TARGET_SHA is not a fetched commit: $TARGET_SHA" >&2
    exit 1
  fi
  if ! git merge-base --is-ancestor "$TARGET_SHA" "origin/$BRANCH"; then
    echo "TARGET_SHA is not contained in origin/$BRANCH: $TARGET_SHA" >&2
    exit 1
  fi
  if git merge-base --is-ancestor "$TARGET_SHA" "$before_sha" && [ "$TARGET_SHA" != "$before_sha" ]; then
    log "Target ${TARGET_SHA:0:12} is already superseded by checkout ${before_sha:0:12}; skipping."
    exit 0
  fi
  target_ref="$TARGET_SHA"
fi

git merge --ff-only "$target_ref"
target_sha="$(git rev-parse HEAD)"
deployed_sha="$(cat "$STATE_FILE" 2>/dev/null || true)"

if [ "$target_sha" = "$deployed_sha" ]; then
  log "origin/$BRANCH is already deployed at ${target_sha:0:12}."
  exit 0
fi

if [ "$before_sha" != "$target_sha" ]; then
  log "Updated managed checkout ${before_sha:0:12} -> ${target_sha:0:12}."
else
  log "Managed checkout is already at ${target_sha:0:12}; deployment state needs refresh."
fi

log "Installing smoke-check dependencies."
npm ci --omit=dev --ignore-scripts

log "Deploying ${target_sha:0:12}."
RELEASE_ID="$(git rev-parse --short HEAD)-$(date -u +%Y%m%d%H%M%S)" \
  DEPLOY_ROOT="$DEPLOY_ROOT" \
  bash scripts/deploy-ovh.sh

log "Running public smoke check."
APP_URL="$APP_URL" HEALTH_URL="$HEALTH_URL" WS_URL="$WS_URL" npm run smoke:public

printf '%s\n' "$target_sha" > "$STATE_FILE"
log "Deployed ${target_sha:0:12} successfully."
