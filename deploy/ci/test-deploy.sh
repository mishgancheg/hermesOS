#!/usr/bin/env bash
set -euo pipefail
project=$(cd "$(dirname "$0")/../.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p "$tmp/bin" "$tmp/repo" "$tmp/root"
git -C "$tmp/repo" init -q
git -C "$tmp/repo" config user.email test@example.invalid
git -C "$tmp/repo" config user.name test
printf '{"name":"fixture"}\n' > "$tmp/repo/package.json"
git -C "$tmp/repo" add package.json
git -C "$tmp/repo" commit -qm first
first=$(git -C "$tmp/repo" rev-parse HEAD)
printf '{"name":"fixture2"}\n' > "$tmp/repo/package.json"
git -C "$tmp/repo" commit -qam second
second=$(git -C "$tmp/repo" rev-parse HEAD)
for cmd in npm systemctl curl; do
 cat > "$tmp/bin/$cmd" <<'SH'
#!/usr/bin/env bash
if [[ "$0" == */curl ]]; then
 url=${!#}
 if [[ "$url" == */api/devils && -f "$TEST_FAIL_HEALTH" ]]; then
  printf 404
 elif [[ "$url" == */api/* ]]; then
  printf 401
 fi
fi
exit 0
SH
 chmod +x "$tmp/bin/$cmd"
done
export PATH="$tmp/bin:$PATH" WORKBENCH_REPOSITORY="$tmp/repo" WORKBENCH_DEPLOY_ROOT="$tmp/root"
export WORKBENCH_PYTHON=/usr/bin/python3 TEST_FAIL_HEALTH="$tmp/health-fails"
export WORKBENCH_HEALTH_ATTEMPTS=2 WORKBENCH_HEALTH_INTERVAL=0
"$project/deploy/ci/deploy.sh" "$first"
test "$(readlink "$tmp/root/current")" = "$tmp/root/releases/$first"
touch "$TEST_FAIL_HEALTH"
if "$project/deploy/ci/deploy.sh" "$second"; then echo 'Expected failure' >&2; exit 1; fi
test "$(readlink "$tmp/root/current")" = "$tmp/root/releases/$first"
test "$(cat "$tmp/root/deployed-commit")" = "$first"
echo 'Deployment and rollback on a missing module API passed with mocked services'
