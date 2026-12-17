#!/usr/bin/env bash
set -euo pipefail
ci=$(cd "$(dirname "$0")" && pwd)
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
mkdir -p "$fixture"/{bin,upstream,live,logs,cgroup,root/releases}

git -C "$fixture/upstream" init -q -b main
git -C "$fixture/upstream" config user.email test@example.invalid
git -C "$fixture/upstream" config user.name test
mkdir -p "$fixture/upstream/static"
echo '{}' > "$fixture/upstream/package.json"
echo 'shell bytes' > "$fixture/upstream/static/index.html"
echo 'script bytes' > "$fixture/upstream/static/app.js"
git -C "$fixture/upstream" add .
git -C "$fixture/upstream" commit -qm initial
git clone -q "$fixture/upstream" "$fixture/repo"
first=$(git -C "$fixture/upstream" rev-parse HEAD)
git -C "$fixture/upstream" archive HEAD | tar -xf - -C "$fixture/root/releases"
printf '8793 0\n' > "$fixture/proxy"
printf 'fixture-key-is-not-a-secret\n' > "$fixture/live/access-key"

python=$(command -v python3)
"$python" - "$fixture/live/workbench.sqlite" <<'PY'
import sqlite3
import sys
with sqlite3.connect(sys.argv[1]) as db:
    db.execute('CREATE TABLE note (body TEXT NOT NULL)')
    db.execute("INSERT INTO note VALUES ('state stays live')")
PY

cat > "$fixture/bin/command" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
case ${0##*/} in
 sudo)
  shift 2
  if [[ "$1" == status ]]; then cat "$FIXTURE/proxy"; exit; fi
  printf '%s %s\n' "$2" "$3" > "$FIXTURE/proxy"
  echo "proxy $2 $3" >> "$FIXTURE/logs/calls"
  ;;
 python)
  if [[ "$1" == */verify-check.py ]]; then
   echo "ci $2" >> "$FIXTURE/logs/calls"
   [[ ! -f "$FIXTURE/deny-ci" ]]
  else
   exec "$REAL_PYTHON" "$@"
  fi
  ;;
 node) echo v22.0.0 ;;
 npm)
  # Production environment variables must not enter the test process.
  [[ "$WORKBENCH_CONFIG" == /dev/null && "$WORKBENCH_HERMES_BIN" == /usr/bin/false ]]
  [[ "$WORKBENCH_STATE" == */.rollout.*/test-state && ! -v WORKBENCH_GITHUB_TOKEN ]]
  ;;
 ss) if [[ -f "$FIXTURE/connections" ]]; then echo 'fixture connection'; fi ;;
 systemctl)
  unit=${!#}
  slot=${unit#*@}
  slot=${slot%.service}
  group="$FIXTURE/cgroup/slot-$slot"
  action=$2
  if [[ "$action" == show ]]; then
   case "$4" in
    ActiveState) if [[ -d "$group" ]]; then echo active; else echo inactive; fi ;;
    MainPID) echo 123 ;;
    ControlGroup) echo "/slot-$slot" ;;
   esac
  else
   echo "$action $slot" >> "$FIXTURE/logs/calls"
   case "$action" in
    start) mkdir -p "$group"; printf '123\n' > "$group/cgroup.procs" ;;
    stop) rm -rf -- "$group" ;;
   esac
  fi
  ;;
 curl)
  authenticated=0
  output=/dev/null
  url=${!#}
  while (($#)); do
   case $1 in
    -o) output=$2; shift ;;
    --config) authenticated=1; [[ -s "$2" ]]; shift ;;
   esac
   shift
  done
  if [[ "$url" == https://* ]]; then
   read -r slot _ < "$FIXTURE/proxy"
   route=/${url#*/agent-desk/}
   if [[ "$slot" != 8793 && -f "$FIXTURE/fail-public-$slot" ]]; then printf 503; exit; fi
  else
   endpoint=${url#http://127.0.0.1:}
   slot=${endpoint%%/*}
   route=/${endpoint#*/}
  fi
  if [[ "$route" == /api/* ]]; then
   if [[ "$route" == /api/devils && -f "$FIXTURE/fail-direct-$slot" ]]; then printf 404
   elif ((authenticated)); then printf 200
   else printf 401; fi
  else
   static="$FIXTURE/root/releases/static"
   if [[ "$slot" != 8793 ]]; then
    [[ -d "$FIXTURE/cgroup/slot-$slot" ]] || { printf 503; exit; }
    static="$FIXTURE/root/current-$slot/static"
   fi
   case "$route" in
     /) file=index.html ;;
     /assets/*) file=${route#/assets/} ;;
     *) printf 404; exit ;;
   esac
   if [[ -f "$static/$file" ]]; then cat "$static/$file" > "$output"; printf 200
   else printf 404; fi
  fi
  ;;
esac
SH
chmod +x "$fixture/bin/command"
for name in sudo python node npm ss systemctl curl; do ln -s command "$fixture/bin/$name"; done
export PATH="$fixture/bin:$PATH" FIXTURE="$fixture" REAL_PYTHON="$python"
export WORKBENCH_REPOSITORY="$fixture/repo" WORKBENCH_DEPLOY_ROOT="$fixture/root"
export WORKBENCH_PYTHON="$fixture/bin/python" WORKBENCH_STATE="$fixture/live"
export WORKBENCH_HEALTH_URL=https://test.example.invalid/agent-desk/
export WORKBENCH_PROXY_SWITCH=/fixture/root-helper WORKBENCH_CGROUP_ROOT="$fixture/cgroup"
export WORKBENCH_DRAIN_SECONDS=0 WORKBENCH_HEALTH_ATTEMPTS=1 WORKBENCH_HEALTH_INTERVAL=0
export WORKBENCH_GITHUB_TOKEN=fixture-token
unset WORKBENCH_NODE_BIN WORKBENCH_DEPLOY_BRANCH
rollout="$ci/rollout.sh"
new_commit() {
 echo "$1" >> "$fixture/upstream/static/app.js"
 git -C "$fixture/upstream" commit -qam "$1"
 git -C "$fixture/upstream" rev-parse HEAD
}
expect_failure() {
 if bash "$rollout"; then echo 'Expected rollout to fail' >&2; exit 1; fi
}

bash "$rollout"
test "$(cat "$fixture/proxy")" = '8794 8793'
test "$(cat "$fixture/root/deployed-commit")" = "$first"
test -f "$(find "$fixture/root/snapshots" -name workbench.sqlite -print -quit)"
calls=$(wc -l < "$fixture/logs/calls")
bash "$rollout"
test "$(wc -l < "$fixture/logs/calls")" -eq "$calls"

second=$(new_commit second)
touch "$fixture/deny-ci"
expect_failure
test "$(cat "$fixture/proxy")" = '8794 8793'
test ! -e "$fixture/root/current-8795"
test "$(grep -c "ci $second" "$fixture/logs/calls")" -eq 1
expect_failure
test "$(grep -c "ci $second" "$fixture/logs/calls")" -eq 2
rm "$fixture/deny-ci"

touch "$fixture/fail-direct-8795"
expect_failure
test "$(cat "$fixture/proxy")" = '8794 8793'
test "$(cat "$fixture/root/deployed-commit")" = "$first"
bash "$rollout"
test "$(grep -c "ci $second" "$fixture/logs/calls")" -eq 3
rm "$fixture/fail-direct-8795"
export WORKBENCH_FAILURE_COOLDOWN=0

touch "$fixture/fail-public-8795"
expect_failure
test "$(cat "$fixture/proxy")" = '8794 8793'
test "$(cat "$fixture/root/deployed-commit")" = "$first"
test ! -e "$fixture/root/rollout-pending"
rm "$fixture/fail-public-8795"
bash "$rollout"
test "$(cat "$fixture/proxy")" = '8795 8794'
test "$(cat "$fixture/root/deployed-commit")" = "$second"

third=$(new_commit third)
printf '123\n456\n' > "$fixture/cgroup/slot-8794/cgroup.procs"
bash "$rollout"
test "$(cat "$fixture/proxy")" = '8795 8794'
test "$(grep -c '^stop 8794$' "$fixture/logs/calls" || true)" -eq 0
printf '123\n' > "$fixture/cgroup/slot-8794/cgroup.procs"
touch "$fixture/connections"
bash "$rollout"
test "$(cat "$fixture/proxy")" = '8795 8794'
test "$(grep -c '^stop 8794$' "$fixture/logs/calls" || true)" -eq 0
rm "$fixture/connections"
bash "$rollout"
test "$(cat "$fixture/proxy")" = '8794 8795'
test "$(cat "$fixture/root/deployed-commit")" = "$third"

git -C "$fixture/upstream" reset -q --hard "$first"
expect_failure
test "$(git -C "$fixture/repo" rev-parse origin/main)" = "$third"
test "$(cat "$fixture/proxy")" = '8794 8795'
echo 'Managed rollout, cooldown, digest checks, rollback, standby drain and fast-forward guard passed'
