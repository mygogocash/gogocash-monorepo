/**
 * Floating widget copy. English is the `tc()` key; the TH and VI lines live in
 * `src/messages/mobile-overlay.{en,th,vi}.json` (`homeV2FloatingWidget*`), and
 * "Dismiss" reuses a shared `packages/i18n` entry. The coverage test
 * `i18n-screen-copy-coverage.test.ts` fails on a missing translation. The
 * bubble's own label is the admin-written widget label and is shown as-is.
 */
export const FLOATING_WIDGET_COPY = {
  /** The × badge: hides this widget until the next Bangkok day. */
  dismiss: "Hide until tomorrow",
  /** Screen-reader custom action on the bubble; same effect as ×. */
  dismissAction: "Dismiss",
} as const;
