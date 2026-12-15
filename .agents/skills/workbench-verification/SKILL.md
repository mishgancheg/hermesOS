---
name: workbench-verification
description: Verify local Hermes Workbench behavior with isolated persistence, synthetic story data, browser interactions, and explicit Telegram delivery checks.
---

Run `npm run check`. Use a temporary database and mock network calls for tests. Include a threshold-disabled case, positive/negative feedback, persisted preferences and direct story navigation. Check that unauthenticated API requests fail.

For browser checks use the local development listener with synthetic state. Open a story by URL, add feedback, change a preference, reload, and confirm the saved values and rating. Test the narrow viewport and verify keyboard navigation to filters, the story and settings.

Verify original and explanation states separately. Simulate an interrupted or ambiguous send without delivering anything. Check that the job does not send a second copy automatically. Actual collection or sending is an operator check when explicitly requested.

Before an HTTPS deploy, check both healthy authenticated calls and unauthorized access. Verify settings and stories with their real path prefix, because the local development listener runs at the root.
