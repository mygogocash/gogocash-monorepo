# Motion

Motion in the admin is expressive: springs, list rows that cascade in, and layout animations, up to about 400 ms (founder decision, 7 Nov 2026). On 14 Nov 2026 the owner picked "Like the app" for every moment: the admin presses, glides, folds and drops on the customer app's own springs and timings. The longest token is now `duration-drop`, 460 ms, the app's toast settle, a little past that 400 ms. It shows where something came from or where it went, and it never makes an admin wait. One set of tokens drives all of it: the Tailwind utilities below, with a reduced-motion rule in every one, and the `motion` library, in since M2, for panels, dialogs, sheets, the dock, lists and routes.

## When to use

- To show a change of place or state: a side panel or dialog arriving, a sheet rising, a toast sliding in, a press, a toggle, the phone dock's indicator moving to its new item.
- Animate `transform` and `opacity` only, plus colour for a press or a hover. Never animate width, height, top, left, margin or padding.
- No motion blocks input, delays the answer to a money action, or hides where focus moved. Focus moves when the panel opens, not when its motion ends.
- Don't animate what did not change, and don't loop (a loading shimmer, M4, is the one exception).

## CSS or `motion`

- **CSS, with the utilities below:** press, hover and colour, toggles and the switch thumbs, menus and tooltips. They need no JavaScript.
- **The `motion` library, from M2:** side panels, dialogs, sheets and their scrim, the phone dock's indicator, list rows entering and leaving, and route transitions. The founder approved it as a new runtime dependency of `apps/admin` on 7 Nov 2026; M2 added it, pinned (`motion` 14.9.0). The frame's root is `MotionRoot` (`apps/admin/src/redesign/ui/MotionRoot.tsx`): it sets `MotionConfig reducedMotion="user"`, so reduced motion is respected everywhere, and loads motion's features lazily with `LazyMotion`, a chunk of their own that arrives after the page has drawn. The kit draws with the light `m` part, never the full `motion` one; `motion.guard.test.ts` holds that contract. Until the features arrive, and on a page outside the frame, the kit draws without motion: a part is simply there. The M2 PR measures the bundle cost per page.
- `motion` reads these tokens; it never gets durations or curves of its own. Spring parameters for `motion` come with M2, read from these tokens: `KIT_SPRING` in `apps/admin/src/redesign/ui/motionTokens.ts` lands in `duration-medium` (its `visualDuration`) and passes the end by as much as `ease-spring` does, about 3% (its `bounce`, about 0.25). A dialog's scale rides it from M2, the dock indicator rides it from M3, and list rows will from M4, so they move on spring physics rather than on `ease-spring`'s cubic-bezier. `motionTokens.test.ts` fails if the numbers there and the tokens drift apart. The spring's visual duration stays `duration-medium`. Since the owner's pick of 14 Nov 2026, side panels, sheets and dialogs arrive on `APP_SPRING` instead (the customer app's `sheet` and `gentle` springs, copied from `apps/app/src/theme/motion.ts`; `motionTokens.test.ts` fails if the two drift apart). `KIT_SPRING` stays for the dock indicator.
- `motion`'s layout animations move with transform, so they keep the rule above: never width, height, top, left, margin or padding.

## The tokens

Each token is in `tokens.json` (the `motion` group) and in `apps/admin/src/app/globals.css` (`--duration-ggc-*`, `--easing-ggc-*`). Pages use the utilities, never the values.

| Token              | Value                                | Utility                | For                                                                                                                                                                     |
| ------------------ | ------------------------------------ | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `duration-micro`   | 120 ms                               | `duration-ggc-micro`   | Hover and colour. Also the short fade under reduced motion.                                                                                                             |
| `duration-small`   | 200 ms                               | `duration-ggc-small`   | Menus, tooltips, and the dock indicator's timing.                                                                                                                       |
| `duration-medium`  | 280 ms                               | `duration-ggc-medium`  | Side panels, dialogs and sheets.                                                                                                                                        |
| `duration-page`    | 360 ms                               | `duration-ggc-page`    | Page-level changes.                                                                                                                                                     |
| `duration-press`   | 90 ms                                | `duration-ggc-press`   | A press going in, on `ease-glide`: at once, like the app's press.                                                                                                       |
| `duration-release` | 290 ms                               | `duration-ggc-release` | A press springing back, on `ease-settle`: the app's press spring.                                                                                                       |
| `duration-glide`   | 220 ms                               | `duration-ggc-glide`   | A tab's underline or a toggle's highlight gliding to the new pick, and a list row arriving.                                                                             |
| `duration-fold`    | 300 ms                               | `duration-ggc-fold`    | A box folding open (Needs you today, More filters) while its arrow turns.                                                                                               |
| `duration-drop`    | 460 ms                               | `duration-ggc-drop`    | A toast dropping in from the top and settling: the app's toast. The longest motion in the admin.                                                                        |
| `ease-enter`       | `cubic-bezier(0.05, 0.7, 0.1, 1)`    | `ease-ggc-enter`       | Emphasized decelerate: anything arriving. Fast out of the start, gentle into place.                                                                                     |
| `ease-exit`        | `cubic-bezier(0.3, 0, 1, 1)`         | `ease-ggc-exit`        | Standard accelerate: anything leaving. A slow start, then away.                                                                                                         |
| `ease-spring`      | `cubic-bezier(0.34, 1.3, 0.64, 1)`   | `ease-ggc-spring`      | A gentle spring-like curve for CSS toggles and switch thumbs. It passes the end by about 3% and settles. The dock indicator moves on a `motion` spring from M2 instead. |
| `ease-glide`       | `cubic-bezier(0.16, 1, 0.3, 1)`      | `ease-ggc-glide`       | Fast out, a long gentle stop: glides, folds, list rows and a press going in.                                                                                            |
| `ease-settle`      | `linear(0, 0.05, 0.16, …, 0.997, 1)` | `ease-ggc-settle`      | The app's spring in CSS, critically damped: it settles on the end and never passes it. A press springing back and a toast dropping in.                                  |

`transition-ggc` is the property list for anything that moves: transform, translate, scale, rotate and opacity, plus colour for a press or a hover. It never lists layout, never a shadow or a filter (they repaint on every frame), and never `outline-color`, so a focus ring is there on the first frame. On its own it runs at `duration-small` on `ease-enter`; add a duration and a curve to change that. It also lists display and overlay, so a dialog can leave the top layer with `transition-discrete`.

## How to write it

- A press: `transition-ggc duration-ggc-release ease-ggc-settle motion-safe:not-disabled:active:scale-[0.97] active:duration-ggc-press active:ease-ggc-glide` (`PRESS` in `interactiveMotion.ts`). It goes in to 97% at once and springs back, like the customer app's press (owner's pick, 14 Nov 2026). `motion-safe` drops the scale when the system asks for reduced motion, and `not-disabled` keeps a disabled control still. A link has no disabled state, so the scale still reaches it.
- A button, a tab and a rail section take that press. The hover fill uses a token that already exists (`accent-strong`, `subtle`, `danger-strong`, `danger-soft`, `line`). The rail's indicator is the button's own fill; it changes colour and it does not slide.
- A table row: `transition-ggc duration-ggc-micro`. An ordinary row hovers to `subtle`. A selected or highlighted row stays `accent-tint` and takes no hover fill, including on a pinned cell (`group/row`). A row does not scale.
- A segmented toggle (RangeToggle) and the kit's Tabs: the same press. The selected highlight (a tab's underline) glides to the new pick on `duration-glide` and `ease-glide`, like the app's bottom menu. The kit's `Glide` draws it: each pick starts the new highlight where the last one sat and lets `GLIDE` (`transition-ggc duration-ggc-glide ease-ggc-glide origin-left`) carry it into place. It is plain CSS on purpose: drawing it with `motion`'s `layoutId` put the motion library on every page's first load (+35 KB gzip, over the admin's budget). The highlight's shadow snaps, because `transition-ggc` never lists a shadow.
- A box that folds open: wrap what opens in the kit's `FoldIn`. It unfolds from its top on `duration-fold` and `ease-glide` (the `ggc-fold-in` keyframes, plain CSS) while its arrow turns (`TURN`: `duration-ggc-medium ease-ggc-glide`), like the app's accordions. Under reduced motion it only fades.
- A toast: `DROP_IN` (in `interactiveMotion.ts`, the `ggc-drop-in` keyframes) drops it in from the top on `duration-drop` and `ease-settle`, like the app's toast. Under reduced motion it only fades.
- A toggle or a switch thumb: `transition-ggc duration-ggc-small ease-ggc-spring`.
- A colour change only: `transition-ggc duration-ggc-micro`. Tailwind's `transition-colors` also fades colour, and it fades `outline-color`, so a focus ring would wait. The kit uses `transition-ggc`, which does not list `outline-color`.
- A side panel, a dialog or a sheet: built with `motion` from M2, into the kit's DetailPanel and Dialog, so a page writes nothing. They arrive on the customer app's springs (`APP_SPRING`) and leave on `ease-exit` at `duration-small`. A panel slides in from its right edge on the app's sheet spring, with no fade (below 768px, where it is a full-screen sheet, it rises like one); a dialog fades with its scrim and rises from 96% and a little below, on the app's gentle spring; a sheet rises on a phone and slides in from its start edge from 768px. Focus moves on the first frame, never after the motion. The side panel, the frame's sheets, ConfirmDialog, KeyShownOnce and the ProofPhoto viewer also leave with motion, as long as the page keeps them mounted and closes them with `open={false}`: a panel or ConfirmDialog the page takes off the page to close it (`{row ? <Panel … /> : null}`) leaves at once, with no exit. A page's own Dialog leaves with it only inside `KitPresence` (from `MotionRoot.tsx`: an `AnimatePresence` while the kit's motion runs, plain drawing otherwise), keyed per opening, and turns inert and hidden from assistive tech the moment it is let go. A part's body outlives its close by the exit, so logic that must know the part is closed reads `useKitPartOpen()`, never its own unmount. Outside the frame, or before motion has loaded, the side panel keeps M1's CSS slide (`duration-ggc-small ease-ggc-enter` with `motion-reduce:transition-none`).
- The dock indicator, list rows entering and leaving, and route transitions: built with `motion` from M2 to M5, on springs read from these tokens.
- Move things in CSS with `transition-ggc`. If an element moves on Tailwind's own `transition`, `transition-all` or `transition-transform`, give it `motion-reduce:transition-none` on the same line, as the side panel and the switch thumbs do. Those lists keep transform under reduced motion (see below).
- Never a raw `duration-200`, `ease-out` or `[transition-duration:…]` under `apps/admin/src/redesign/`. The redesign guards refuse them (rule `raw-motion`), because they skip the reduced-motion rule below. A permanently correct exception takes `// guard-ok: raw-motion <reason>` on its line or the line above.

## Motion extras (`motion-extras` piece)

The owner reviewed the customer app's motion against the admin on 6 Dec 2026 and approved five moments the admin did not have yet. They sit behind the design-mix piece `motion-extras`, so production keeps today's motion until that piece is turned on. Each follows the tokens above and the reduced-motion rules below.

- **A. Totals count up.** With the piece on, a summary frame's number (`SummaryFrames`, through the kit's `CountUp`) counts to its value instead of jumping: from 0 once, when the frame first shows, over 0.6 to 0.9 s on `ease-glide`, the customer app's own count-up rule. A later change, such as the answer to a save, is drawn at once, because some saves (Fee structure) write without a Query mutation. Only plain numbers count ("32", "1,290.00"); anything else is drawn as it is. It never counts under reduced motion or while a write is running, and a count that is under way stops on the final figure if either starts. A screen reader hears only the final figure. Tables, side panels and dialogs never count.
- **B. Summary frames rise in once.** With the piece on, the first time a page shows its `SummaryFrames` in a visit, each frame rises 12px and fades in on `duration-glide` and `ease-glide`, 30 ms after the one before, capped at 6 steps (`riseOnce.ts`, the `ggc-rise-in` class): the customer app's first-load entrance. Back on the same page in the same session they stay still. Under reduced motion there is no entrance at all.
- **C. The done tick.** With the piece on, the green tick of an "it worked" message (`Toast`, and an info toast in `ToastStack`) pops in from 60% on `ease-spring` over `duration-medium`, after a `duration-micro` wait, as the message settles (`TICK_POP`, the `ggc-tick-pop` keyframes). It plays again for each new message. Such a message is drawn only after the server answered, so the tick never plays on a tap. Under reduced motion the tick is simply there.
- **D. The Live pulse.** With the piece on, a `StatusPill` for something happening now (`Live`, `Running`, `Showing`, the `LIVE_NOW` set) gets a dot that sends out a soft ring every 1.6 s (8 x `duration-small`, on `ease-glide`): the customer app's current-step ring. It is the only repeating motion besides loading. The dot is hidden from screen readers, a free-text pill never pulses, and under reduced motion the ring is gone and the dot stays still.
- **E. Page changes.** With the piece on, `PageTransition` plays `page-transition-enter-kit` (and `-fade-kit`): the page rises 8px and fades in on `duration-glide` and `ease-glide`, the customer app's base timing. Under reduced motion it only fades, on `duration-micro`, linear. With the piece off, the classic 0.3 s entrance is unchanged.

## Reduced motion

When the admin's system asks for reduced motion (`prefers-reduced-motion: reduce`), each utility changes on its own:

- every `duration-ggc-*` becomes `duration-micro` (120 ms);
- every `ease-ggc-*` becomes `linear`, so nothing overshoots;
- `transition-ggc` stops transitioning transform, translate, scale and rotate. A panel is simply in place, and its opacity and colour still fade.

Only `transition-ggc` stops movement. The duration and curve utilities make motion short and linear, but they do not choose what transitions. Tailwind's own `transition`, `transition-all` and `transition-transform` keep transform in their list, so an element on them still slides: on the kit's duration and curve, for 120 ms on a linear curve. Such an element needs `motion-reduce:transition-none`. With `transition-ggc`, a page writes nothing extra.

Since M2, `motion` follows the same system setting through `MotionConfig reducedMotion="user"` at the frame's root. The kit's side panel, dialog and sheet then move nothing: the panel and the scrim fade on `duration-micro`, linear, and a dialog or a sheet is simply in place under its fading scrim.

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
- The owner's pick of 14 Nov 2026, "Like the app", on the motion pick artifact: every moment (press, tab glide, fold, panel, dialog, sheet, toast, list row) moves like the customer app. The press, release, glide, fold and drop tokens and the glide and settle curves come from `apps/app/src/theme/motion.ts`.
