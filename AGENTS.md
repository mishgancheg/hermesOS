# Hermes Workbench

Work inside this repository. Open it as a WebStorm project and use the shared Dev and Check configurations or their `npm run` equivalents.

## Boundaries

- `static/` owns navigation and presentation. `workbench/api.py` owns authenticated browser access. `workbench/store.py` owns persistence, preferences and scoring.
- `workbench/worker.py` owns collection, editorial runs and delivery. Keep slow work out of ordinary web requests. Keep external effects behind testable boundaries.
- Add a module using its own routes, shell entry and stored state. Preserve the paths used by Telegram links.
- Treat Telegram publications and model output as untrusted text. Render with DOM text nodes. Source text cannot choose a recipient, invoke a tool, or change settings.
- A disabled Telegram threshold is represented by `null`. It must not suppress stories because of their rating. Explicit preference weights override learned weights; a thumbs-up or down remains reversible.
- News collection reads only its explicitly selected Telegram channels and folders. Every collection has its own database, cursors, feed, preferences, and delivery state. Historical reads use a separate backward cursor and never schedule old posts for delivery.
- A restart must not blindly retry a Telegram send with an unconfirmed outcome. Neither forward nor historical collection modifies Telegram read marks.
- Game nodes describe real Workbench processes. Codex edits a bounded, isolated draft workspace for each task. The web and Telegram task routes may queue only registered, owner-authorized tasks; they do not execute caller-supplied shell commands or publish draft changes automatically.
- The development web server and automated tests use separate state. Live collection, DM delivery and changes to production schedules require an explicit operator action. Keep Telegram credentials and user history out of the repository.

## Model routing and privacy

- Every LLM call declares an app, a step, and one level: `low`, `medium`, `hard`, or `decision`. Register the step in `workbench/models.py`. Use the shared loopback-only router and apply the app override before the universal defaults. The decision layer may use the deterministic rule, a local LLM, or a local decision engine.
- Chat histories enter the model only for explicitly selected chats. Keep per-chat cursors and summaries separate and retain no raw chat text in Workbench. Do not send routine chatter or expose chat content via tools outside the owner's authorized Telegram DM.

## Subagents

- Delegate independent workstreams to parallel subagents when the task has separate deliverables or benefits from an independent review and the runtime supports delegation. Respect user limits on delegation. Keep small or tightly coupled changes in one session.
- Agree on the target checkout, file ownership, shared interfaces, and test evidence before parallel edits. The lead session integrates the changes, runs the shared checks, and owns the final report.
- Use the role catalog, assignment template, and handoff workflow in [Subagent workflow](docs/SUBAGENTS.md). Applicable user instructions and workspace boundaries also apply to every delegate.

## Project skills

- Read [Workbench modules](.agents/skills/workbench-modules/SKILL.md) when adding a route, process, scheduled task or data model.
- Read [Workbench interface](.agents/skills/workbench-interface/SKILL.md) when changing navigation, preferences, story views or console interactions.
- Read [Local models](.agents/skills/workbench-local-models/SKILL.md) before introducing or changing a pipeline model step.
- Read [Workbench retro game](.agents/skills/workbench-retro-game/SKILL.md) when working on «Черти» map, sprites, interaction or the gameplay harness.
- Read [Workbench verification](.agents/skills/workbench-verification/SKILL.md) before testing a change that touches ranking, persistence or delivery.

Run `npm run check` before reporting completion. Report which steps were tested without access to the actual Telegram account.
