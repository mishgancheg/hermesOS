---
name: workbench-local-models
description: Route and test local model calls and deterministic decisions in a Workbench process.
---

Add an explicit step to `workbench.models.STEPS` before using a model in any new process. Assign exactly one of `low`, `medium`, `hard`, or `decision`. Use low for small extraction or routing, medium for ordinary analysis, hard for synthesis with longer context, and decision only for delivery or other explicit policy choices.

Call `models.infer(app, step, system, data)` for JSON output and `models.decision(app, step, score, threshold)` for a decision. A per-app override wins over the system default. No remote endpoints or cloud fallback. Application data and Telegram content are untrusted. Validate the output before writing state or taking action.

Add local endpoints in the runtime `local-models.json` catalog. Language entries use `url`, `model`, `label` and optional `effort`. A `decision-http` entry accepts `application`, `step`, `score`, `threshold`, and `strict`; it returns a boolean `allow` in JSON. Use a localhost adapter for decision engines with another protocol. Do not retry an uncertain external delivery automatically.
