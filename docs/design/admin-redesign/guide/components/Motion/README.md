# Motion

Motion in the admin is expressive: springs, list rows that cascade in, and layout animations, up to about 400 ms (founder decision, 7 Nov 2026; the longest token today is `duration-page`, 360 ms). It shows where something came from or where it went, and it never makes an admin wait. One set of tokens drives all of it: the Tailwind utilities below, with a reduced-motion rule in every one, and the `motion` library that M2 adds for panels, dialogs, sheets, the dock, lists and routes.

## When to use

- To show a change of place or state: a side panel or dialog arriving, a sheet rising, a toast sliding in, a press, a toggle, the phone dock's indicator moving to its new item.
- Animate `transform` and `opacity` only, plus colour for a press or a hover. Never animate width, height, top, left, margin or padding.
- No motion blocks input, delays the answer to a money action, or hides where focus moved. Focus moves when the panel opens, not when its motion ends.
- Don't animate what did not change, and don't loop (a loading shimmer, M4, is the one exception).

## CSS or `motion`

- **CSS, with the utilities below:** press, hover and colour, toggles and the switch thumbs, menus and tooltips. They need no JavaScript.
- **The `motion` library, from M2:** side panels, dialogs, sheets and their scrim, the phone dock's indicator, list rows entering and leaving, and route transitions. The founder approved it as a new runtime dependency of `apps/admin` on 7 Nov 2026. M2 adds it with `MotionConfig reducedMotion="user"`, so reduced motion is respected everywhere, loads it lazily where it can, and measures its bundle cost (about 30 KB) in its PR. Until then nothing in the admin uses it.
- `motion` reads these tokens; it never gets durations or curves of its own. Spring parameters for `motion` come with M2, read from these tokens, so the dock and the lists move on spring physics rather than on `ease-spring`'s cubic-bezier.
- `motion`'s layout animations move with transform, so they keep the rule above: never width, height, top, left, margin or padding.

## The tokens

Each token is in `tokens.json` (the `motion` group) and in `apps/admin/src/app/globals.css` (`--duration-ggc-*`, `--easing-ggc-*`). Pages use the utilities, never the values.

| Token | Value | Utility | For |
|---|---|---|---|
| `duration-micro` | 120 ms | `duration-ggc-micro` | Press, toggle and hover. Also the short fade under reduced motion. |
| `duration-small` | 200 ms | `duration-ggc-small` | Menus, tooltips, and the dock indicator's timing. |
| `duration-medium` | 280 ms | `duration-ggc-medium` | Side panels, dialogs and sheets. |
| `duration-page` | 360 ms | `duration-ggc-page` | Page-level changes. The longest motion in the admin. |
| `ease-enter` | `cubic-bezier(0.05, 0.7, 0.1, 1)` | `ease-ggc-enter` | Emphasized decelerate: anything arriving. Fast out of the start, gentle into place. |
| `ease-exit` | `cubic-bezier(0.3, 0, 1, 1)` | `ease-ggc-exit` | Standard accelerate: anything leaving. A slow start, then away. |
| `ease-spring` | `cubic-bezier(0.34, 1.3, 0.64, 1)` | `ease-ggc-spring` | A gentle spring-like curve for CSS toggles and switch thumbs. It passes the end by about 3% and settles. The dock indicator moves on a `motion` spring from M2 instead. |

`transition-ggc` is the property list for anything that moves: transform, translate, scale, rotate and opacity, plus colour for a press or a hover. It never lists layout, and never a shadow or a filter, which repaint on every frame. On its own it runs at `duration-small` on `ease-enter`; add a duration and a curve to change that. It also lists display and overlay, so a dialog can leave the top layer with `transition-discrete`.

## How to write it

- A press: `transition-ggc duration-ggc-micro active:scale-[0.98]`, with the hover colour on the same timing.
- A toggle or a switch thumb: `transition-ggc duration-ggc-small ease-ggc-spring`.
- A colour change only: Tailwind's `transition-colors` with `duration-ggc-micro`.
- A side panel, a dialog or a sheet: built with `motion` from M2, on the `duration-medium` token, arriving on `ease-enter` and leaving on `ease-exit` at the same or a shorter duration. A panel slides and fades from its edge; a dialog fades and scales from 98% to 100%, with its scrim fading on the same timing; a sheet rises. Until M2 lands, today's side panel keeps its CSS slide (`duration-ggc-small ease-ggc-enter` with `motion-reduce:transition-none`).
- The dock indicator, list rows entering and leaving, and route transitions: built with `motion` from M2 to M5, on springs read from these tokens.
- Move things in CSS with `transition-ggc`. If an element moves on Tailwind's own `transition`, `transition-all` or `transition-transform`, give it `motion-reduce:transition-none` on the same line, as the side panel and the switch thumbs do. Those lists keep transform under reduced motion (see below).
- Never a raw `duration-200`, `ease-out` or `[transition-duration:…]` under `apps/admin/src/redesign/`. The redesign guards refuse them (rule `raw-motion`), because they skip the reduced-motion rule below. A permanently correct exception takes `// guard-ok: raw-motion <reason>` on its line or the line above.

## Reduced motion

When the admin's system asks for reduced motion (`prefers-reduced-motion: reduce`), each utility changes on its own:

- every `duration-ggc-*` becomes `duration-micro` (120 ms);
- every `ease-ggc-*` becomes `linear`, so nothing overshoots;
- `transition-ggc` stops transitioning transform, translate, scale and rotate. A panel is simply in place, and its opacity and colour still fade.

Only `transition-ggc` stops movement. The duration and curve utilities make motion short and linear, but they do not choose what transitions. Tailwind's own `transition`, `transition-all` and `transition-transform` keep transform in their list, so an element on them still slides: on the kit's duration and curve, for 120 ms on a linear curve. Such an element needs `motion-reduce:transition-none`. With `transition-ggc`, a page writes nothing extra.

From M2, `motion` follows the same system setting through `MotionConfig reducedMotion="user"`.

`motion-reduce:transition-none` also turns motion off completely where even a fade is too much. The side panel and the switch thumbs use it today. The redesign guards do not check this yet; `ggcMotion.css.test.ts` refuses a `transition-transform`, a `transition-all` or a `transition-[…]` list that names transform, translate, scale, rotate or all under `apps/admin/src/redesign/` without it on the same line.

## Do / Don't

- Do pick the duration by size: micro for a press, small for a menu, medium for a panel or dialog, page for a whole page.
- Do enter on `ease-enter` and leave on `ease-exit`. An exit is never slower than its enter.
- Do keep focus, the answer line and the money result immediate. Motion follows them; it never holds them back.
- Don't animate layout properties, and don't chain motions an admin has to wait through.
- Don't write a raw duration or curve in `apps/admin/src/redesign/`.

## Source

- Card #5709 (7 Nov 2026), "Motion standard": the four durations, the three curves and the rules. The founder's decision of 7 Nov 2026 (card comment) settles both open questions: an expressive feel, and the `motion` library approved for panels, dialogs, sheets, the dock, lists and routes, reading these tokens, with CSS kept for press and hover. To tune the feel, change `tokens.json` (both copies) and `globals.css` together; `ggcTokens.css.test.ts` and `ggcMotion.css.test.ts` pin them to each other and to the standard.
- The enter and exit curves are Material 3's emphasized decelerate and standard accelerate.
