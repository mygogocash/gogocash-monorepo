/**
 * The dark-mode kill switch. NOW ON.
 *
 * A leaf module rather than a constant in `index.ts`, because `ThemeProvider`
 * needs it and `index.ts` re-exports `ThemeProvider` — importing the barrel from
 * inside it is a cycle.
 *
 * WHY IT WAS OFF, and what changed:
 *
 * None of the 36 pre-migration screens set a text `color`, and React Native's
 * default `Text` colour is black. With a `#090D16` canvas, every unmigrated
 * screen rendered black-on-black — which reads as "the new design is broken"
 * rather than "the migration is half done", so it would have been reverted
 * instead of finished.
 *
 * The `UNMIGRATED` ratchet in `src/__tests__/theme-contract.test.ts` reached
 * ZERO across #1677, #1678 and #1679: all 36 files now declare an explicit
 * themed `color` on every `Text`, and the gate fails the build if a new one does
 * not. That is the precondition, and it is the reason this is now `true`.
 *
 * IF YOU NEED TO TURN IT BACK OFF, set this to `false` — the clamp lives in
 * `ThemeProvider`, which still computes `resolved` honestly and only overrides
 * the palette. Nothing else has to change, and no screen loses its colours.
 */
export const DARK_MODE_ENABLED = true;
