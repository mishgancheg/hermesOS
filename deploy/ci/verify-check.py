#!/usr/bin/env python3
"""Require a successful GitHub Actions CI run for the exact commit."""
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

repo = os.environ.get('WORKBENCH_GITHUB_REPOSITORY', '')
commit = sys.argv[1]
branch = os.environ.get('WORKBENCH_DEPLOY_BRANCH', 'main')
token = os.environ.get('WORKBENCH_GITHUB_TOKEN', '')
if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repo) or not re.fullmatch(r'[0-9a-f]{40}', commit):
    raise SystemExit('Set WORKBENCH_GITHUB_REPOSITORY to owner/repository')
url = f'https://api.github.com/repos/{repo}/actions/workflows/ci.yml/runs?'+urllib.parse.urlencode({
    'head_sha':commit,'branch':branch,'event':'push','per_page':30})
headers={'Accept':'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28',
         'User-Agent':'hermes-workbench-deploy'}
if token:
    headers['Authorization']='Bearer '+token
try:
    with urllib.request.urlopen(urllib.request.Request(url,headers=headers),timeout=15) as response:
        data=json.load(response)
except (OSError,ValueError,urllib.error.HTTPError):
    raise SystemExit('Unable to verify CI status for commit') from None
runs=data.get('workflow_runs',[])
if not any(run.get('head_sha')==commit and run.get('head_branch')==branch and
           run.get('event')=='push' and run.get('status')=='completed' and
           run.get('conclusion')=='success' for run in runs):
    raise SystemExit('No successful push CI run for commit')
print('Verified successful CI for',commit)
