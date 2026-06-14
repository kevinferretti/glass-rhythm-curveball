#!/usr/bin/env bash
set -euo pipefail

DEPLOY_ROOT="${DEPLOY_ROOT:-/opt/glass-rhythm-curveball}"
PROJECT_NAME="${PROJECT_NAME:-glass-rhythm-curveball}"
RELEASE_ID="${RELEASE_ID:-$(git rev-parse --short HEAD 2>/dev/null || date -u +%Y%m%d%H%M%S)-$(date -u +%Y%m%d%H%M%S)}"

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
temp_dir="$(mktemp -d)"

cleanup() {
  rm -rf "$temp_dir"
}
trap cleanup EXIT

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

require_command docker
require_command git
require_command tar

if ! docker compose version >/dev/null 2>&1; then
  echo "docker compose is required." >&2
  exit 1
fi

sudo_cmd=()
if [ "$(id -u)" -ne 0 ]; then
  sudo_cmd=(sudo)
fi

cd "$repo_root"

if [ -n "$(git status --short)" ]; then
  echo "Warning: deploying the current working tree, including uncommitted changes." >&2
fi

file_list="$temp_dir/files.txt"
archive="$temp_dir/curveball.tar.gz"

git ls-files -co --exclude-standard -z |
  while IFS= read -r -d '' path; do
    case "$path" in
      node_modules/*|dist/*|artifacts/*|*.tgz) continue ;;
    esac
    if [ -e "$path" ]; then
      printf '%s\0' "$path"
    fi
  done > "$file_list"

tar --null -czf "$archive" -T "$file_list"

release_dir="$DEPLOY_ROOT/releases/$RELEASE_ID"
"${sudo_cmd[@]}" mkdir -p "$DEPLOY_ROOT/releases" "$DEPLOY_ROOT/shared/artifacts"
if [ "$(id -u)" -ne 0 ]; then
  "${sudo_cmd[@]}" chown -R "$USER:$USER" "$DEPLOY_ROOT"
fi

rm -rf "$release_dir"
mkdir -p "$release_dir"
tar -xzf "$archive" -C "$release_dir"

docker network create edge-proxy >/dev/null 2>&1 || true

if ! docker ps \
  --filter 'name=^/edge-proxy-caddy-1$' \
  --filter 'status=running' \
  --format '{{.Names}}' | grep -qx edge-proxy-caddy-1; then
  echo "edge-proxy is not running. Deploy kevinferretti/ovh-edge-proxy first." >&2
  exit 1
fi

ln -sfn "$release_dir" "$DEPLOY_ROOT/current"

cd "$DEPLOY_ROOT/current"
CURVEBALL_SHARED_DIR="$DEPLOY_ROOT/shared" docker compose -p "$PROJECT_NAME" -f deploy/ovh/docker-compose.yml up -d --build --remove-orphans

for attempt in $(seq 1 30); do
  web_status="$(docker inspect -f '{{.State.Health.Status}}' "${PROJECT_NAME}-web-1" 2>/dev/null || true)"
  server_status="$(docker inspect -f '{{.State.Health.Status}}' "${PROJECT_NAME}-server-1" 2>/dev/null || true)"
  if [ "$web_status" = healthy ] && [ "$server_status" = healthy ]; then
    break
  fi

  if [ "$attempt" -eq 30 ]; then
    echo "Curveball containers did not become healthy. web=$web_status server=$server_status" >&2
    docker compose -p "$PROJECT_NAME" -f deploy/ovh/docker-compose.yml logs --tail=120 >&2
    exit 1
  fi

  sleep 2
done

current_release="$(readlink -f "$DEPLOY_ROOT/current")"
find "$DEPLOY_ROOT/releases" -mindepth 1 -maxdepth 1 -type d ! -samefile "$current_release" -printf '%T@ %p\n' \
  | sort -n \
  | head -n -4 \
  | cut -d' ' -f2- \
  | xargs -r rm -rf

docker compose -p "$PROJECT_NAME" -f deploy/ovh/docker-compose.yml ps
