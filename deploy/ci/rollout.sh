#!/usr/bin/env bash
# Run as the service owner. Nginx keeps the previous primary alive as a fallback.
set -euo pipefail
umask 077
: "${WORKBENCH_REPOSITORY:?Set the read-only origin checkout}"
: "${WORKBENCH_DEPLOY_ROOT:?Set the release directory outside the checkout}"
: "${WORKBENCH_PYTHON:?Set the service virtualenv Python}"
: "${WORKBENCH_STATE:?Set the same state directory as the service}"
bin=$(cd "$(dirname "$0")" && pwd)
root=$WORKBENCH_DEPLOY_ROOT
if [[ -n "${WORKBENCH_NODE_BIN:-}" ]]; then export PATH="$WORKBENCH_NODE_BIN:$PATH"; fi
public=${WORKBENCH_HEALTH_URL:-${WORKBENCH_PUBLIC_URL:-}}
public=${public%/}
[[ "$public" =~ ^https://[a-zA-Z0-9.:-]+(/[^?#]*)?$ ]] || { echo 'Set an HTTPS Workbench health URL' >&2; exit 2; }
branch=${WORKBENCH_DEPLOY_BRANCH:-main}
helper=${WORKBENCH_PROXY_SWITCH:-/usr/local/sbin/workbench-proxy-switch}
pending="$root/rollout-pending"
deployed="$root/deployed-commit"
failed="$root/rollout-failed"
attempts=${WORKBENCH_HEALTH_ATTEMPTS:-20}
interval=${WORKBENCH_HEALTH_INTERVAL:-1}
grace=${WORKBENCH_DRAIN_SECONDS:-35}
cooldown=${WORKBENCH_FAILURE_COOLDOWN:-900}

mkdir -p "$root/releases" "$root/snapshots"
exec 9>"$root/deploy.lock"
flock -n 9 || { echo 'Another deployment is running'; exit 0; }
scratch=$(mktemp -d "$root/.rollout.XXXXXX")
snapshot_staging=''
fetched_ref=''
commit=''
reason=''

log() { printf '%s\n' "$*" >&2; }
port() { [[ "$1" =~ ^879[345]$ ]]; }
proxy() { sudo -n "$helper" "$@"; }
proxy_status() {
 local status
 status=$(proxy status) || return 1
 [[ "$status" =~ ^(879[345])\ (0|879[345])$ ]] || return 1
 primary=${BASH_REMATCH[1]} standby=${BASH_REMATCH[2]}
 [[ "$primary" != "$standby" ]]
}
write_state() {
 printf '%s\n' "$2" > "$scratch/value"
 mv -Tf "$scratch/value" "$1"
}
fetch() {
 curl --disable --noproxy '*' -sS --max-time 5 -H 'Cache-Control: no-cache' "$@"
}
http_status() { fetch -o /dev/null -w '%{http_code}' "$1"; }
basic_health() {
 [[ "$(http_status "$1/")" == 200 && "$(http_status "$1/api/state")" == 401 ]]
}
direct() { printf 'http://127.0.0.1:%s' "$1"; }
restore_proxy() {
 [[ -f "$pending" ]] || return 0
 local previous candidate fallback
 read -r previous candidate fallback < "$pending" || return 1
 port "$previous" && port "$candidate" && [[ "$previous" != "$candidate" ]] || return 1
 if [[ "$fallback" != 0 ]]; then
  port "$fallback" && [[ "$fallback" != "$previous" && "$fallback" != "$candidate" ]] || return 1
 fi
 proxy_status || return 1
 if [[ "$primary" == "$candidate" ]]; then
  proxy set "$previous" "$fallback" || return 1
  proxy_status && [[ "$primary $standby" == "$previous $fallback" ]] || return 1
  basic_health "$public" || log 'Previous primary restored; public health still needs attention'
  log "Restored previous primary on port $previous"
 elif [[ "$primary" != "$previous" ]]; then
  log 'Proxy changed independently; leaving the pending rollout for inspection'
  return 1
 fi
 rm -f -- "$pending"
}
cleanup() {
 local result=$?
 trap - EXIT
 if (( result != 0 )); then
  restore_proxy || log 'Automatic proxy rollback failed; pending state retained'
  if [[ -n "$commit" && -n "$reason" ]]; then
   write_state "$failed" "$commit $(date +%s) $reason"
   log "Rollout failed for $commit ($reason)"
  fi
 fi
 [[ -z "$snapshot_staging" ]] || rm -rf -- "$snapshot_staging"
 [[ -z "$fetched_ref" ]] || git -C "$WORKBENCH_REPOSITORY" update-ref -d "$fetched_ref" || true
 rm -rf -- "$scratch"
 exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
restore_proxy

git -C "$WORKBENCH_REPOSITORY" check-ref-format --branch "$branch" >/dev/null
ref="refs/remotes/origin/$branch"
previous_tip=$(git -C "$WORKBENCH_REPOSITORY" rev-parse --verify "$ref" 2>/dev/null || true)
fetched_ref="refs/workbench/deploy/$$"
git -C "$WORKBENCH_REPOSITORY" fetch --no-tags --no-recurse-submodules --no-write-fetch-head --refmap='' origin "refs/heads/$branch:$fetched_ref"
commit=$(git -C "$WORKBENCH_REPOSITORY" rev-parse "$fetched_ref^{commit}")
[[ "$commit" =~ ^[0-9a-f]{40}$ ]]
if [[ -n "$previous_tip" ]] && ! git -C "$WORKBENCH_REPOSITORY" merge-base --is-ancestor "$previous_tip" "$commit"; then
 log 'Origin update is not a fast-forward'
 exit 1
fi
git -C "$WORKBENCH_REPOSITORY" update-ref "$ref" "$commit" "${previous_tip:-0000000000000000000000000000000000000000}"
proxy_status
previous=$primary
active_release=$(readlink "$root/current-$previous" || true)
if [[ "$previous" == 8793 && "$commit" == "$(cat "$deployed" 2>/dev/null || true)" ]] && basic_health "$public"; then
 log "Already serving $commit"
 exit 0
fi
if [[ -f "$failed" ]]; then
 read -r failed_commit failed_at failed_reason < "$failed" || true
 if [[ "${failed_commit:-}" == "$commit" && "${failed_reason:-}" != ci && "${failed_at:-}" =~ ^[0-9]+$ ]] &&
    (( $(date +%s) - failed_at < cooldown )); then
  log "Waiting for retry cooldown after failure of $commit"
  exit 0
 fi
fi

release="$root/releases/$commit"
if [[ -e "$release" && ! -f "$release/static/workbench-release.json" ]]; then
 # Original deployment tooling owns releases/<sha> without the slot marker.
 release="$root/releases/$commit-slot"
fi
printf '{"commit":"%s"}\n' "$commit" > "$scratch/expected-release"
marker_health() {
 [[ "$(fetch -o "$scratch/response" -w '%{http_code}' "$1/assets/workbench-release.json")" == 200 ]] &&
  cmp -s "$scratch/expected-release" "$scratch/response"
}
candidate_health() {
 local url=$1 route
 local -a authenticated_routes=(api/state api/news/collections api/news/history-depth api/chats/state
  api/chats/history-depth api/chats/logs api/models api/devils api/playground api/infernum/projection
  api/orbit/projection api/agents api/chat-agents)
 marker_health "$url" || return 1
 [[ "$(fetch -o "$scratch/response" -w '%{http_code}' "$url/assets/app.js")" == 200 ]] || return 1
 cmp -s "$release/static/app.js" "$scratch/response" || return 1
 [[ "$(fetch -o "$scratch/response" -w '%{http_code}' "$url/")" == 200 ]] || return 1
 cmp -s "$release/static/index.html" "$scratch/response" || return 1
 for route in "${authenticated_routes[@]}"; do
  [[ "$(http_status "$url/$route")" == 401 ]] || { log "Expected HTTP 401 on /$route"; return 1; }
 done
 if [[ ! -s "$scratch/auth.curl" ]]; then
  local key
  key=$(< "$WORKBENCH_STATE/access-key") || return 1
  [[ "$key" =~ ^[A-Za-z0-9_-]{20,100}$ ]] || return 1
  printf 'header = "Cookie: workbench_session=%s"\n' "$key" > "$scratch/auth.curl"
 fi
 for route in api/infernum/projection api/orbit/projection api/chat-agents; do
  [[ "$(fetch --config "$scratch/auth.curl" -o /dev/null -w '%{http_code}' "$url/$route")" == 200 ]] || { log "Expected HTTP 200 on /$route"; return 1; }
 done
}

if [[ "$active_release" == "$release" && "$commit" == "$(cat "$deployed" 2>/dev/null || true)" ]] &&
   marker_health "$public"; then
 log "Already serving $commit"
 exit 0
fi
# A successful switch can survive a crash before writing its bookkeeping marker.
if [[ "$active_release" == "$release" && -f "$release/static/workbench-release.json" ]] &&
   candidate_health "$(direct "$previous")" && candidate_health "$public"; then
 write_state "$deployed" "$commit"
 log "Already serving $commit"
 exit 0
fi
reason=ci
"$WORKBENCH_PYTHON" "$bin/verify-check.py" "$commit"
reason=check
[[ "$(node --version)" == v22.* ]] || { log 'Release checks require Node 22'; exit 1; }
if [[ ! -f "$release/static/workbench-release.json" ]]; then
 staging="$scratch/release"
 mkdir -p "$staging" "$scratch/home" "$scratch/test-state"
 git -C "$WORKBENCH_REPOSITORY" archive "$commit" | tar -xf - -C "$staging"
 (
  cd "$staging"
  env -i PATH="$PATH" HOME="$scratch/home" LANG=C.UTF-8 WORKBENCH_STATE="$scratch/test-state" \
   HERMES_HOME="$scratch/home/.hermes" WORKBENCH_CONFIG=/dev/null WORKBENCH_HERMES_BIN=/usr/bin/false \
   WORKBENCH_PYTHON="$WORKBENCH_PYTHON" npm run check
 )
 cp "$scratch/expected-release" "$staging/static/workbench-release.json"
 [[ ! -e "$release" ]] || { log 'A conflicting release directory exists'; exit 1; }
 mv -T "$staging" "$release"
fi
cmp -s "$scratch/expected-release" "$release/static/workbench-release.json"

target=8794
[[ "$previous" != 8794 ]] || target=8795
unit="hermes-workbench@$target.service"
idle() {
 local main group file pid
 main=$(systemctl --user show -p MainPID --value "$unit") || return 1
 group=$(systemctl --user show -p ControlGroup --value "$unit") || return 1
 [[ "$main" =~ ^[1-9][0-9]*$ && "$group" == /* && "$group" != *..* ]] || return 1
 local base="${WORKBENCH_CGROUP_ROOT:-/sys/fs/cgroup}$group"
 [[ -r "$base/cgroup.procs" ]] || return 1
 find "$base" -name cgroup.procs -print0 > "$scratch/cgroup-files" || return 1
 while IFS= read -r -d '' file; do
  [[ -r "$file" ]] || return 1
  while IFS= read -r pid; do
   [[ "$pid" == "$main" ]] || return 1
  done < "$file" || return 1
 done < "$scratch/cgroup-files"
}
defer() { log 'Standby still has active work; postponed rollout'; exit 0; }

reason=standby
proxy_status
[[ "$primary" == "$previous" ]]
target_state=$(systemctl --user show -p ActiveState --value "$unit")
case "$target_state" in
 active) idle || defer ;;
 inactive|failed) ;;
 *) defer ;;
esac
if [[ "$standby" == "$target" ]]; then
 basic_health "$(direct "$previous")"
 proxy set "$previous" 0
fi
if [[ "$target_state" == active ]]; then
 sleep "$grace"
 connections=$(ss -Htn state established "( sport = :$target )") || defer
 if [[ -n "$connections" ]] || ! idle; then
  if basic_health "$(direct "$target")"; then proxy set "$previous" "$target"; fi
  defer
 fi
 systemctl --user stop "$unit"
fi

reason=snapshot
snapshot_staging=$(mktemp -d "$root/snapshots/.incomplete-$commit.XXXXXX")
"$WORKBENCH_PYTHON" "$bin/snapshot_state.py" "$WORKBENCH_STATE" "$snapshot_staging"
mv -T "$snapshot_staging" "$root/snapshots/${snapshot_staging##*/.incomplete-}"
snapshot_staging=''

reason=direct-health
ln -s "$release" "$scratch/current"
mv -Tf "$scratch/current" "$root/current-$target"
systemctl --user start "$unit"
ready=0
for ((attempt=1; attempt<=attempts; attempt++)); do
 if candidate_health "$(direct "$target")"; then ready=1; break; fi
 sleep "$interval"
done
(( ready ))
systemctl --user enable "$unit"

reason=public-health
proxy_status
[[ "$primary" == "$previous" ]]
basic_health "$(direct "$previous")"
write_state "$pending" "$previous $target $standby"
proxy set "$target" "$previous"
proxy_status
[[ "$primary $standby" == "$target $previous" ]]
ready=0
for ((attempt=1; attempt<=attempts; attempt++)); do
 if candidate_health "$public"; then ready=1; break; fi
 sleep "$interval"
done
(( ready ))
rm -f -- "$pending"
write_state "$deployed" "$commit"
rm -f -- "$failed"
log "Serving $commit on port $target with fallback on port $previous"
