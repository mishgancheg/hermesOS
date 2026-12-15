#!/usr/bin/env bash
# Fetch a configured branch; serialize deploys in deploy.sh.
set -euo pipefail
: "${WORKBENCH_REPOSITORY:?Set WORKBENCH_REPOSITORY}"
branch=${WORKBENCH_DEPLOY_BRANCH:-main}
git -C "$WORKBENCH_REPOSITORY" check-ref-format --branch "$branch" >/dev/null
git -C "$WORKBENCH_REPOSITORY" fetch --no-tags origin "refs/heads/$branch:refs/remotes/origin/$branch"
commit=$(git -C "$WORKBENCH_REPOSITORY" rev-parse "refs/remotes/origin/$branch^{commit}")
"${WORKBENCH_PYTHON:?Set WORKBENCH_PYTHON}" "$(dirname "$0")/verify-check.py" "$commit"
exec "$(dirname "$0")/deploy.sh" "$commit"
