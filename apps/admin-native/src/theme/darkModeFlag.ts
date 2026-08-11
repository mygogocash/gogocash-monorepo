/**
 * The dark-mode kill switch.
 *
 * A leaf module rather than a constant in `index.ts`, because `ThemeProvider`
 * needs it and `index.ts` re-exports `ThemeProvider` — importing the barrel from
 * inside it is a cycle.
 *
 * FLIP TO `true` ONLY WHEN the `UNMIGRATED` ratchet in
 * `src/__tests__/theme-contract.test.ts` reaches zero.
 *
 * WHY: not one of the 36 pre-migration screens sets a text `color`, and React
 * Native's default `Text` colour is black. The instant the canvas resolves to
 * `#090D16`, every unmigrated screen renders black-on-black. That reads as "the
 * new design is broken", not as "the migration is half done", so it would get
 * reverted rather than finished.
 *
 * Everything else ships live and testable behind this: preference storage, the
 * `useColorScheme` subscription, the resolver, and every contrast assertion.
 * `ThemeProvider` computes `resolved` honestly and clamps only the COLOURS, so a
 * test can still assert that a dark OS scheme resolves to "dark" today.
 */
export const DARK_MODE_ENABLED = false;
