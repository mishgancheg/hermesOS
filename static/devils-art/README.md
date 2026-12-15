# Sprite kit for «Черти»

Each original PNG is 96 × 96 RGBA with a bottom-center ground anchor at `(48, 90)`. The visible footprint can be smaller than its canvas. The props are separate files so the game can reuse and draw-sort them independently.

| Sprites | Role |
| --- | --- |
| `friends.png`, `workshop.png`, `scout.png`, `observatory.png` | Main settlement nodes |
| `archive.png`, `garden.png`, `gate.png`, `post.png`, `repair.png` | Expansion props |
| `imp-work.png`, `imp-scout.png` | Decorative inhabitants |
| `lantern.png`, `trees.png`, `rocks.png`, `bridge.png`, `peppers.png` | Map decoration |

## Generation record

Both atlases were produced with the built-in image generation tool and sliced on a regular 4 × 2 grid. Alpha coverage was measured per cell, then the visible art was cut out, resized with nearest-neighbor resampling and anchored in a 96 × 96 transparent frame.

- **Atlas 1.** Eight isolated orthographic settlement sprites in original 1990s PC management-game pixel art. Abbey, forge, archive, lookout tower, vegetable allotment, portal, post office and repair mill. Warm olive, umber and rust palette, hard-edged dithering and transparent padding.
- **Atlas 2.** Eight separate matching original props. Copper observatory with telescope, red worker, blue operator, lantern signpost, conifers, mossy rocks, plank bridge and peppers. Warm olive and umber palette, chunky square pixels, transparent corners.

## Sources

- **Press Start 2P**, original unmodified TTF by CodeMan38. Retrieved from [Google Fonts](https://github.com/google/fonts/tree/main/ofl/pressstart2p). Redistributed under [SIL Open Font License 1.1](OFL-PressStart2P.txt). Cyrillic coverage was checked against the actual bundled font.
- [MDN tilemaps guide](https://developer.mozilla.org/en-US/docs/Games/Techniques/Tilemaps) and [Canvas image sampling](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/imageSmoothingEnabled) informed integration.
- [Open Game Skills gameplay harness](https://github.com/jammyfu/open-game-skills/blob/cdd133e8fd71b45fb519c49cd3532b1bed3ec83c/skills/disciplines/gameplay-harness/SKILL.md) and [scene assembly](https://github.com/jammyfu/open-game-skills/blob/cdd133e8fd71b45fb519c49cd3532b1bed3ec83c/skills/disciplines/scene-assembly/SKILL.md) informed the project-local skill and its verification workflow.
