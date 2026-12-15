---
name: workbench-interface
description: Design and implement keyboard-accessible desktop, feed, story, preferences, and console interactions in Hermes Workbench.
---

Use ordinary links for module navigation, selected stories and shareable filters. Make direct links from personal Telegram messages work after authentication, including after reload. Keep focus visible and set `aria-current` on the active destination.

On a wide display keep the feed beside the selected article. On a narrow display show a single main pane with a clear route back. Use native controls for tags, search, feedback and preferences. An inactive numeric threshold must be distinguishable from a threshold of zero.

Use the existing CSS tokens, readable contrast and restrained semantic accents. Show request progress near the action and errors as text. Announce saved settings and feedback with the live status region. Keep story text and titles in DOM text nodes, and allow only HTTPS Telegram source links.

Show the story's score, tags, explanation and original source. Show user-selected weights separately from learned feedback. Do not have the UI invent status for an unreported Telegram outcome.
