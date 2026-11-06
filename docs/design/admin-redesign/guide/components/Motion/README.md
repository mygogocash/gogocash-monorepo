# Motion

Motion in the admin is subtle and fast. It shows where something came from or where it went, and it never makes an admin wait. One set of tokens, one Tailwind utility for each, and a reduced-motion rule in every utility.

## When to use

- To show a change of place or state: a side panel or dialog arriving, a sheet rising, a toast sliding in, a press, a toggle, the phone dock's indicator moving to its new item.
- Animate `transform` and `opacity` only, plus colour for a press or a hover. Never animate width, height, top, left, margin or padding.
- No motion blocks input, delays the answer to a money action, or hides where focus moved. Focus moves when the panel opens, not when its motion ends.
- Don't animate what did not change, and don't loop.

## The tokens

Each token is in `tokens.json` (the `motion` group) and in `apps/admin/src/app/globals.css` (`--duration-ggc-*`, `--easing-ggc-*`). Pages use the utilities, never the values.

| Token | Value | Utility | For |
|---|---|---|---|
| `duration-micro` | 120 ms | `duration-ggc-micro` | Press, toggle and hover. Also the short fade under reduced motion. |
| `duration-small` | 200 ms | `duration-ggc-small` | Menus, tooltips and the dock indicator. |
| `duration-medium` | 280 ms | `duration-ggc-medium` | Side panels, dialogs and sheets. |
| `duration-page` | 360 ms | `duration-ggc-page` | Page-level changes. The longest motion in the admin. |
| `ease-enter` | `cubic-bezier(0.05, 0.7, 0.1, 1)` | `ease-ggc-enter` | Emphasized decelerate: anything arriving. Fast out of the start, gentle into place. |
| `ease-exit` | `cubic-bezier(0.3, 0, 1, 1)` | `ease-ggc-exit` | Standard accelerate: anything leaving. A slow start, then away. |
| `ease-spring` | `cubic-bezier(0.34, 1.3, 0.64, 1)` | `ease-ggc-spring` | A gentle spring-like curve for the dock indicator and toggles. It passes the end by about 3% and settles. |

`transition-ggc` is the property list for anything that moves: transform, translate, scale, rotate and opacity, plus colour for a press or a hover. It never lists layout, and never a shadow or a filter, which repaint on every frame. On its own it runs at `duration-small` on `ease-enter`; add a duration and a curve to change that. It also lists display and overlay, so a dialog can leave the top layer with `transition-discrete`.

## How to write it

- A side panel arriving: `transition-ggc duration-ggc-medium ease-ggc-enter`, with its start state (`starting:translate-x-full starting:opacity-0`). Leaving: `ease-ggc-exit` at the same or a shorter duration.
- A dialog: fade and scale from 98% to 100% on `duration-ggc-medium` and `ease-ggc-enter`, with the scrim fading in on the same timing.
- The dock indicator: `transition-ggc duration-ggc-small ease-ggc-spring`.
- A press: `transition-ggc duration-ggc-micro active:scale-[0.98]`, with the hover colour on the same timing.
- A colour change only: Tailwind's `transition-colors` with `duration-ggc-micro`.
- Move things with `transition-ggc`. If an element moves on Tailwind's own `transition`, `transition-all` or `transition-transform`, give it `motion-reduce:transition-none` on the same line, as the side panel and the switch thumbs do. Those lists keep transform under reduced motion (see below).
- Never a raw `duration-200`, `ease-out` or `[transition-duration:…]` under `apps/admin/src/redesign/`. The redesign guards refuse them (rule `raw-motion`), because they skip the reduced-motion rule below. A permanently correct exception takes `// guard-ok: raw-motion <reason>` on its line or the line above.

## Reduced motion

When the admin's system asks for reduced motion (`prefers-reduced-motion: reduce`), each utility changes on its own:

- every `duration-ggc-*` becomes `duration-micro` (120 ms);
- every `ease-ggc-*` becomes `linear`, so nothing overshoots;
- `transition-ggc` stops transitioning transform, translate, scale and rotate. A panel is simply in place, and its opacity and colour still fade.

Only `transition-ggc` stops movement. The duration and curve utilities make motion short and linear, but they do not choose what transitions. Tailwind's own `transition`, `transition-all` and `transition-transform` keep transform in their list, so an element on them still slides: on the kit's duration and curve, for 120 ms on a linear curve. Such an element needs `motion-reduce:transition-none`. With `transition-ggc`, a page writes nothing extra.

`motion-reduce:transition-none` also turns motion off completely where even a fade is too much. The side panel and the switch thumbs use it today. The redesign guards do not check this yet; `ggcMotion.css.test.ts` refuses a `transition-transform` or `transition-all` under `apps/admin/src/redesign/` without it on the same line.

## Do / Don't

- Do pick the duration by size: micro for a press, small for a menu, medium for a panel or dialog, page for a whole page.
- Do enter on `ease-enter` and leave on `ease-exit`. An exit is never slower than its enter.
- Do keep focus, the answer line and the money result immediate. Motion follows them; it never holds them back.
- Don't animate layout properties, and don't chain motions an admin has to wait through.
- Don't write a raw duration or curve in `apps/admin/src/redesign/`.

## Source

- Card #5709 (7 Nov 2026), "Motion standard": the four durations, the three curves and the rules. Founder decision 1 defaults to "subtle and fast". To tune the feel, change `tokens.json` (both copies) and `globals.css` together; `ggcTokens.css.test.ts` and `ggcMotion.css.test.ts` pin them to each other and to the standard.
- The enter and exit curves are Material 3's emphasized decelerate and standard accelerate.
