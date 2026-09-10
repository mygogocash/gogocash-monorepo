/**
 * English source strings for the iOS click-out Live Activity.
 *
 * WHY A FROZEN TABLE RATHER THAN INLINE LITERALS
 * ----------------------------------------------
 * The widget renders in a SEPARATE PROCESS (a WidgetKit app extension). It has
 * no React runtime, so `useCopy()` is unreachable, and `translateCopy` is not
 * importable there either. The app therefore translates first and passes
 * finished strings across as props. Keeping the English in one exported table
 * lets the i18n tests assert Thai and Vietnamese coverage against the exact
 * strings the widget will show, instead of against a hand-maintained list that
 * can drift.
 *
 * THE INVARIANT THESE STRINGS EXIST TO PROTECT
 * --------------------------------------------
 * Real attribution is 30 days tracking + 30 days confirm
 * (`apps/api/src/offer/tracking-period.util.ts`). A Live Activity lives hours.
 * So the card must never present itself as the tracking window: if it read
 * "Tracking active" and then vanished after 40 minutes, the honest customer
 * reading is "my cashback stopped tracking", which is false and unrecoverable.
 *
 * Two rules follow, and both are enforced by tests:
 *   1. Every headline is PAST TENSE and describes the LINK, not the tracking.
 *      A saved link is a completed fact that a disappearing card cannot
 *      contradict. "Tracking is active" is a status, and status changes.
 *   2. The day count is printed ON THE CARD, in every state, so the real
 *      timescale travels with the surface.
 *
 * Never reword these in place — `translateCopy` is keyed BY THE ENGLISH STRING,
 * so editing one here silently orphans its Thai and Vietnamese translations and
 * the card falls back to English. Add the new English plus both translations to
 * `src/messages/mobile-overlay.{en,th,vi}.json` in the same change.
 */

/** Lock Screen / Dynamic Island headline while the trip is in progress. */
export const LIVE_ACTIVITY_ACTIVE_HEADLINE = "Cashback link saved";

/** Body under the active headline. `{window}` is the tracking-day phrase. */
export const LIVE_ACTIVITY_ACTIVE_BODY =
  "Tracking can take up to {window}. Nothing to keep open.";

/**
 * Terminal headline. Deliberately OPENS WITH THE SAME CLAUSE as the active
 * headline so the transition reads as a continuation, never as a status change.
 */
export const LIVE_ACTIVITY_DONE_HEADLINE =
  "Cashback link saved — nothing more to do";

/** Terminal body. States outright that dismissal is harmless. */
export const LIVE_ACTIVITY_DONE_BODY =
  "Closing this banner does not affect your cashback. Tracking can take up to {window}.";

/** Cashback rate chip. `{rate}` is already formatted, e.g. "5%". */
export const LIVE_ACTIVITY_RATE = "Up to {rate}";

/**
 * Day-count phrases. The singular/plural split exists ONLY because English
 * inflects; Thai and Vietnamese use one form and their catalog entries are
 * intentionally identical. A test pins that identity so nobody "fixes" it.
 */
export const LIVE_ACTIVITY_DAY_ONE = "1 day";
export const LIVE_ACTIVITY_DAY_MANY = "{n} days";

/**
 * Step labels, reused verbatim from the shop page's tracking strip so the card
 * speaks the app's existing vocabulary. All three already resolve in `th` and
 * `vi`, so they add no translation debt.
 */
export const LIVE_ACTIVITY_STEP_PURCHASE = "Purchase";
export const LIVE_ACTIVITY_STEP_TRACKING = "Tracking";
export const LIVE_ACTIVITY_STEP_CONFIRM = "Confirm";

/** Every English string the widget can display. Drives the i18n tests. */
export const LIVE_ACTIVITY_ENGLISH_STRINGS = [
  LIVE_ACTIVITY_ACTIVE_HEADLINE,
  LIVE_ACTIVITY_ACTIVE_BODY,
  LIVE_ACTIVITY_DONE_HEADLINE,
  LIVE_ACTIVITY_DONE_BODY,
  LIVE_ACTIVITY_RATE,
  LIVE_ACTIVITY_DAY_ONE,
  LIVE_ACTIVITY_DAY_MANY,
] as const;
