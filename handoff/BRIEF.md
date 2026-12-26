# Tour Golf: make it look as good as possible

**Take as long as you need. There is no deadline and no turn limit you should aim for. Keep going until the game looks as good as you can make it, and look at real screenshots after every change.**

The first pass is finished and is already on this branch (`claude/graphics-physics-pass`, built on `95de252`). Start at "What to do next". This `handoff/` folder is only for you: remove it before the work is merged.

## Second pass: done

Images 9 to 11 in `images/` compare the start and end of this pass. Items 1, 2, 3, 5, 6, 7 and 8 of "What to do next" are finished, as are cloth folds, the swing, far tree shadows and the Sakura menu art. The driver is closer to tour data but not exact.

| Area | Now | Where |
|---|---|---|
| Golfer | Real body and face, polo and slacks draped as cloth, cap, glove, golf shoes, two-handed grip fixed to the club | `models/golfer/golfer.glb`, `tour/human.js`; how it was made: `tools/golfer/` |
| Swing | Weight shift, long lead arm, wrist hinge and lag, trail heel lifts, full finish | `tour/golfer.js` |
| Spruces | Boughs with needles and snow | `spruceParts`, `boughTexture` in `tour/foliage.js` |
| Sand | Grain, rake lines, footprints; Ember Isle's sand is black, not brown | `addDetail` in `tour/render.js` |
| Tree shadows | True shapes at any distance, drawn once per hole, also on low quality | `castTrees` in `tour/render.js` |
| Aim | One soft line that fades against the sky | `drawAim` in `tour/render.js` |
| Bunker shots | From steep pot bunkers the game suggested landing on the face and could hit the ball at full speed. Fixed | `lipAngle` in `tour/physics.js`, `chipSpeed` and `planChip` in `tour/main.js` |
| Cameras | Golfer always in the picture in bunkers and on phones | `cameraAddress` in `tour/main.js` |
| Flight | Carry within 6 yards and landing angle within 3 degrees of tour averages, driver to pitching wedge | `tour/config.js` |

**Still open:** frame rate on a real graphics card and real phones, the live online service, the maple crowns (owner's choice), ambient occlusion and bloom (left out until the frame rate is known), and the `mg_award_points` cap. The old golfer in `models/people/` (6 MB) is no longer loaded and can be deleted if the owner agrees.

## What the first pass changed

| Area | Now | Where |
|---|---|---|
| Sky | Ray-marched clouds baked once per course, soft horizon, slow drift | `tour/sky.js` (new) |
| Grass | Real blades that follow the ground, wind and ball; width follows distance | `tour/turf.js` (new) |
| Ground | Soft mowing stripes, dry and lush rough, first cut, divots, shaded bunker lips | `tour/paint.js`, `tour/prepare.js` |
| Water | Smooth waves that mirror the sky, clear shallows | `waterMaterial` in `tour/render.js`, `skyMirror` in `tour/sky.js` |
| Trees | Leaf-card crowns for olive, ohia, Japanese pine, cypress and gorse; soft leaf edges; distant trees are pictures | `leafCrown`, `leafTexture` in `tour/foliage.js`; `leafy`, `impostor` in `tour/render.js` |
| Hills, volcano, dunes | Lit slopes, snow, scree and earth texture | `ridge`, `bigPeak`, `scree`, `earthy` in `tour/render.js` |
| Cup, flag, ball, clubs | Recessed cup, striped stick, dimpled ball that really rolls, shaped club heads | `tour/render.js`, `tour/golfer.js` |
| Golfer | Plain polo, correct colours, smooth shading | `tour/human.js` |
| Physics | Drag and lift fitted to tour launch data, spin-aware bounce, slope-aware roll, lip-outs, flagstick hits | `tour/physics.js`, `tour/config.js` |
| Smoothness | 120 Hz shot samples, eased playback, resolution that adapts to frame rate | `tour/main.js`, `pace` in `tour/render.js` |
| Safety | Everything from other players is checked, one seat per guest, message limit, content security policy, libraries served from `vendor/` | `tour/validate.js` (new), `tour/net.js`, `index.html` |

## What was tested

- One full hole on each of the nine courses with the real controls: no page errors.
- Hole layouts: 108 generated holes are identical to the original.
- Shot playback: the largest speed jump between frames fell from 68% to 0.3%.
- Two-player match over a local stand-in for the online service: same hole, same ball position, and a hostile third player could not run script, take a second seat or break the round.
- Injected markup ran a script in the original. It is blocked now.

The table below is from the first pass; see `tour/config.js` for the newer fit.

| Club | Model carry | Real carry |
|---|---|---|
| Driver | 263 | 275 |
| 3 wood | 247 | 243 |
| 5 iron | 199 | 194 |
| 7 iron | 170 | 172 |
| 9 iron | 146 | 148 |
| Wedge (PW) | 133 | 136 |

**Not tested:** frame rate on a real graphics card, real phones, and online play over the live service. The first pass was built on a machine with no graphics card. Measure these early.

## What to do next

Numbers match `images/8-what-to-do-next.jpg`.

1. **Face.** The head is a few flat planes. Model a real head, or add detail with a normal map.
2. **Hands.** Fingers do not wrap the grip. Build a proper two-handed golf grip, fixed to the club.
3. **Shoes.** Shapeless white wedges, and white bleeds into the trouser hem. Give them soles, laces and a clean edge (`tour/human.js`, foot colours).
4. **Maple crowns.** They still read as smooth lumps. The owner chose the procedural maples and rejected modelled ones, so ask before changing them. `leafCrown` with autumn tints would keep them procedural.
5. **Frost spruces.** Flat facets. Give them needle cards and snow that sits on the branches.
6. **Bunker sand.** Blurry up close. Add grain, rake lines and footprints that hold up at one yard.
7. **Left tee marker.** The club panel covers it on wide screens. Move the panel or shift the camera.
8. **Aim dots.** They float over the sky. Fade the high part of the arc, or draw it as one soft line.

Then, in order of value:

- Cloth folds, and a swing with proper weight shift and wrist hinge.
- Ambient occlusion and a light bloom on high quality only, if the frame rate allows.
- Shadows for trees beyond 70 yards. They currently stop there, apart from baked shade.
- Driver: carries 12 yards short of real launch data, and shots land 2 to 6 degrees shallow (`tour/physics.js`).
- Menu art for Sakura shows a blue sky, but the course is at sunset (`COURSE_ART` in `tour/main.js`).
- `mg_award_points` in Supabase trusts the client. Add a server-side cap, but only with the owner's go-ahead.

## Rules to keep

- No build step and no framework. It is hosted on GitHub Pages.
- Holes must stay deterministic. Never use `Math.random()` in hole generation, and never add or reorder `rnd()` calls there. Online players build the same hole from a seed.
- New courses go at the end of `THEMES`, and also need `COURSE_ART` and `THEME_GRASS`.
- Tuning numbers live in `config.js` or `clubsets.js`. Units are yards.
- Use `later()` for timers during a round.
- Keep `CREDITS.md` and the in-page model credits.
- Do not merge with Mini Golf or change the shared `mg_profile` format.
- The security policy in `index.html` holds a hash of the import map. If you edit the import map, update the hash too.
- Do not touch `main` or open a pull request unless the owner asks.

## Good to know

- `window.__tour` and the unlock-everything shortcut only work on localhost or with `?dev` in the address.
- `?peer=` works for one visit and is no longer saved.
- All online players need the same version of the game.
- On a slow machine the game lowers its own resolution. For fair screenshots, set `__tour.world.pace = () => {}` first.
