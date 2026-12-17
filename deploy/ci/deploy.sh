#!/usr/bin/env bash
# Run as the service owner. Deploy only the requested immutable Git commit.
set -euo pipefail
: "${WORKBENCH_REPOSITORY:?Set WORKBENCH_REPOSITORY to the Git checkout}"
: "${WORKBENCH_DEPLOY_ROOT:?Set WORKBENCH_DEPLOY_ROOT outside the Git checkout}"
: "${WORKBENCH_PYTHON:?Set WORKBENCH_PYTHON to the service virtualenv Python}"
service=${WORKBENCH_SERVICE:-hermes-workbench.service}
health=${WORKBENCH_HEALTH_URL:-http://127.0.0.1:8793/}
health=${health%/}
commit=${1:?Pass a verified commit ID}
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo 'Expected a full commit ID' >&2; exit 2; }
mkdir -p "$WORKBENCH_DEPLOY_ROOT/releases"
exec 9>"$WORKBENCH_DEPLOY_ROOT/deploy.lock"
flock -n 9 || { echo 'A deployment is already running' >&2; exit 1; }
git -C "$WORKBENCH_REPOSITORY" cat-file -e "$commit^{commit}"
release="$WORKBENCH_DEPLOY_ROOT/releases/$commit"
if [[ ! -d "$release" ]]; then
 staging=$(mktemp -d "$WORKBENCH_DEPLOY_ROOT/releases/.staging.XXXXXX")
 trap 'test -z "${staging:-}" || rm -rf -- "$staging"' EXIT
 git -C "$WORKBENCH_REPOSITORY" archive "$commit" | tar -xf - -C "$staging"
 test -f "$staging/package.json"
 test_state=$(mktemp -d)
 if ! (cd "$staging" && WORKBENCH_CONFIG=/dev/null WORKBENCH_STATE="$test_state" WORKBENCH_PYTHON="$WORKBENCH_PYTHON" npm run check); then
  rm -rf -- "$test_state"
  exit 1
 fi
 rm -rf -- "$test_state"
 mv "$staging" "$release"
 staging=''
fi
previous=$(readlink "$WORKBENCH_DEPLOY_ROOT/current" || true)
ln -s "$release" "$WORKBENCH_DEPLOY_ROOT/current.new"
mv -Tf "$WORKBENCH_DEPLOY_ROOT/current.new" "$WORKBENCH_DEPLOY_ROOT/current"
healthy() {
 local route status
 curl --noproxy '*' -fsS --max-time 2 "$health/" >/dev/null || return 1
 for route in api/state api/news/collections api/news/history-depth api/chats/state api/chats/history-depth api/chats/logs api/models api/devils api/playground api/infernum/projection; do
  status=$(curl --noproxy '*' -sS --max-time 2 -o /dev/null -w '%{http_code}' "$health/$route") || return 1
  if [[ "$status" != 401 ]]; then
   printf 'Health check for /%s expected HTTP 401, got %s\n' "$route" "$status" >&2
   return 1
  fi
 done
}
if systemctl --user restart "$service"; then
 for ((attempt=1; attempt<=${WORKBENCH_HEALTH_ATTEMPTS:-20}; attempt++)); do
  if healthy; then
   printf '%s\n' "$commit" > "$WORKBENCH_DEPLOY_ROOT/deployed-commit"
   echo "Deployed $commit"
   exit 0
  fi
  sleep "${WORKBENCH_HEALTH_INTERVAL:-1}"
 done
fi
echo 'Health check failed; restoring previous release' >&2
if [[ -n "$previous" && -d "$previous" ]]; then
 ln -s "$previous" "$WORKBENCH_DEPLOY_ROOT/current.rollback"
 mv -Tf "$WORKBENCH_DEPLOY_ROOT/current.rollback" "$WORKBENCH_DEPLOY_ROOT/current"
 systemctl --user restart "$service" || true
fi
exit 1
