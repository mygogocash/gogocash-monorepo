/**
 * The referral screens' table chrome and tile frame, in one place.
 *
 * The owner named two references on 2026-09-13: the GoGoCash Users table for
 * the tables, and the Inviter reward tiles for the tiles. Both referral tables
 * and the member tiles read from here rather than each carrying its own copy,
 * so a change reaches every screen at once — the two referral tables sit on
 * different pages and nobody sees them side by side, which is exactly how two
 * copies drift apart unnoticed.
 *
 * Values are copied from `UsersTable.tsx` and `InviterRewardSection.tsx`
 * character for character; `referralTableStyle.source.test.ts` fails if they
 * stop matching.
 *
 * design-ok: these are the classes the reference screens already use. The
 * design set is still a worklist — nothing in admin has been converted — so
 * moving the referral tables to it alone would make them the only screens in
 * the app at the new sizes rather than the first of many.
 */

/**
 * The heading over a Referrals section, on both screens.
 *
 * The owner's call, 2026-09-13: one style across the programme's page and a
 * member's own tab. On the member's page that is louder than the small capitals
 * its neighbouring tabs use — chosen deliberately, so the two Referrals screens
 * read as the same thing rather than each matching its own surroundings.
 *
 * A design-set role rather than `text-lg`, which is the same 18px and one fewer
 * raw size in the app.
 */
export const REFERRAL_SECTION_HEADING =
  "text-head-md font-semibold text-gray-900 dark:text-white";

/** The table element. */
export const REFERRAL_TABLE =
  "min-w-full divide-y divide-gray-200 dark:divide-gray-700";

/** The header band. */
export const REFERRAL_THEAD = "bg-gray-50 dark:bg-white/[0.02]";

/**
 * One column header. `whitespace-nowrap` is the one addition to the reference:
 * these tables sit in a narrower card than the Users page, and without it
 * "Create Ac." breaks across two lines while the row beneath stays on one. The
 * table scrolls sideways in its own container instead, which is what that
 * container is for.
 */
// design-ok: UsersTable's column header, character for character.
export const REFERRAL_TH =
  "px-6 py-3 text-left text-xs font-medium tracking-wider whitespace-nowrap text-gray-500 uppercase dark:text-gray-400";

/** The body, which owns the row dividers and the resting background. */
export const REFERRAL_TBODY =
  "divide-y divide-gray-200 bg-white dark:divide-gray-700 dark:bg-gray-900";

/**
 * One row. Highlight on hover as the Users table does — it tracks the eye
 * across a wide row. No `cursor-pointer`: these rows open nothing by
 * themselves, and a pointer promising a click that never comes is worse than
 * no affordance at all.
 */
export const REFERRAL_TR = "hover:bg-gray-50 dark:hover:bg-gray-800";

/** One body cell. */
export const REFERRAL_TD = "px-6 py-4 whitespace-nowrap";

/**
 * A headline tile. Shape, spacing and border are one object; only the fill
 * differs between the two screens, by the owner's call on 2026-09-13.
 */
const TILE_SHAPE =
  "flex flex-col rounded-2xl border border-gray-200 p-4 dark:border-gray-800";

/** The programme's own tiles on the Referral page: the card surface. */
export const REFERRAL_TILE = `${TILE_SHAPE} bg-white dark:bg-white/[0.03]`;

/**
 * One member's tiles, on their own page. A SOLID fill, deliberately a different
 * colour from the programme's tiles above — the owner's call on 2026-09-13,
 * after three rounds of these reading as frames around nothing.
 *
 * Why a wash could not do it: dark-mode surfaces here are thin washes of white
 * that ADD. A tile painted the same way as the card behind it lands a couple of
 * percent apart — a difference you can measure and cannot see. Only an opaque
 * colour steps clear of the surface underneath.
 *
 * `dark:bg-gray-800` is off the surface scale, which offers only
 * `dark:bg-white/[0.03]` and `dark:bg-white/[0.02]` — both washes, and both the
 * thing that failed here. `bg-gray-100 dark:bg-gray-800` is the app's most-used
 * block-inside-a-card fill, so this is a colour the screens around it already
 * speak, not a new one. Owner decision, made with the tradeoff stated.
 */
// control-ok: opaque on purpose — the surface scale is washes only, and a wash
// is what read as invisible here. Owner's call, 2026-09-13.
export const REFERRAL_MEMBER_TILE = `${TILE_SHAPE} bg-gray-100 dark:bg-gray-800`;

/** Design-set roles, not raw sizes: label, figure, then the note under it. */
export const REFERRAL_TILE_LABEL =
  "text-head-md-desc text-gray-600 dark:text-gray-400";
export const REFERRAL_TILE_VALUE =
  "text-head-lg mt-1 font-semibold tabular-nums text-gray-900 dark:text-white";
export const REFERRAL_TILE_FOOT =
  "text-head-sm-desc mt-auto pt-2 text-gray-600 dark:text-gray-400";
