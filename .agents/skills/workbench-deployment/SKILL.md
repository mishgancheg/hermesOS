---
name: workbench-deployment
description: Install, update and recover Workbench on Linux with isolated state.
---

Read [deployment instructions](../../../DEPLOYMENT.md) in the checkout. Linux requires Python 3.12 with venv, Node.js 22, npm and Git. WSL2 instructions are documented but have not been tested. Run `./scripts/setup`, `./scripts/doctor`, `./scripts/demo`, `npm run check`, then `npm run dev`. The demo uses separate state and no Telegram credentials. Verify the API rejects unauthenticated requests and accepts the configured access key; never print the key.

For a transfer, obtain the encrypted archive and the password separately, or use the owner’s private GPG key with gpg-agent for an archive encrypted to their public key. Run `./scripts/import /path/to/archive` from the repository root; the script prompts securely and writes outside the checkout. Repeating an identical import is safe; `--replace` is required for differences. Inspect with `.venv/bin/python scripts/transfer.py inspect /path/to/archive`. Never include user histories, Telegram sessions, other projects or the `.hermes` home in the client archive.

For a full server setup, configure the local model, Hermes profile and Telegram listener as described in the deployment document; then configure the Workbench service and private proxy, leaving jobs disabled until explicitly authorized. Keep state, configuration and checkout separate. Confirm the local-only model policy, correct URL prefix and authenticated/unauthenticated requests. Check `./scripts/doctor`, service logs with `journalctl --user -u hermes-workbench.service`, and CI diagnostics in [the CI guide](../../../deploy/ci/README.md).

Before updating, stop writes and back up state securely; retain the old application release. Run the tests on an isolated copy. If the upgrade fails, restore the previous release and compatible state backup. Do not collect real chats, send Telegram messages or change schedules during tests without authorization.
