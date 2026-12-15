---
name: workbench-retro-game
description: Build, illustrate, or verify the Workbench mini-game «Черти». Use for the top-down map, settlement nodes, movement and placement controls, original raster props, and tests for the node-to-Codex work loop.
---

# Черти

## Play loop

Start with the map and its visible status. Let the player travel between zones, choose a building, preview the footprint, place it on a free cell, and open the node panel. Put the next action in that panel. Selecting a node, running a task, and reading its output are different states with distinct text labels. Reflect actual execution state from the application API. Decorative animation can make the map feel alive independently of a real run.

## Map and interaction

- Use an orthographic grid, one camera transform, and the same inverse transform for pointer hit testing. Keep depth sorting, tile placement, building footprint, and decorative overlap independent. Anchor each building at the ground contact point given below.
- Build the primary flows for mouse, touch and keyboard. Keep zones, placement conflicts, node actions and task errors reachable through semantic DOM controls even when the map draws on Canvas. Return focus to the control that opened a panel.
- Treat a module specification and a node label as data until the owner submits a task. Show queued, running, needs approval, failed, and complete according to the returned state. Link to the exact Codex conversation when the backend supplies a link.

## Pixel assets

- Use original sprites in `static/devils-art/`. The assets sheet deliberately separates building silhouettes and decorative props. Every PNG is 96 × 96 pixels with alpha, bottom-center anchor `(48, 90)`, and transparent corner pixels. Keep those same dimensions and anchor for replacements. Keep gameplay placement points in world coordinates and derive draw position from the sprite anchor.
- For a new bitmap, apply the installed `imagegen` skill. Ask for isolated original props with transparent padding. Slice the atlas by cell, preserve alpha and use nearest-neighbor resampling for the final sprite cutouts. On Canvas set `imageSmoothingEnabled = false`; use `image-rendering: pixelated` on whole-pixel enlarged sprites.
- Use locally bundled **Press Start 2P** for compact headings and numerical labels. Use the existing readable interface font for instructions, lengthy Russian descriptions and narrow screens. Preserve the neighboring license file when shipping the font.

## Verification

- Play one full desktop and touch-sized session from launch through camera movement, placement, node selection and task submission. Record the request and actual returned task state in a test double; verify real Codex routing independently. Test persistence after reload and the occupied-cell and service-unavailable paths.
- Check the sprite anchor, map contrast and keyboard focus at the smallest supported view. Keep the click target and visible art within the same camera envelope. Verify touch panning distinguishes dragging from placing.

See [sources and sprite provenance](../../../static/devils-art/README.md).
