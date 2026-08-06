/**
 * Translatable copy templates for the My Rating Score page.
 *
 * #1426 — Thai was broken on this page for every member whose figures were not
 * the demo's. `translateCopy` resolves by REVERSE LOOKUP on the whole English
 * sentence (apps/app/src/i18n/messages.ts:44-63): the catalog key *is* the
 * sentence. `mapRatingToViewModel` used to compose its sentences by template
 * literal with the live figures already baked in, so `"88 more points to Gold"`
 * was a value nobody had authored and the lookup returned English verbatim. The
 * mobile overlay had been written character-for-character against the demo
 * constants, so `"41 more points to Silver"` translated perfectly while every
 * real value silently did not — which is why this went unnoticed for so long.
 *
 * The fix is the house pattern from apps/app/src/wallet/transactionPagination.ts:
 * translate the TEMPLATE, then fill the placeholders. Interpolating first can
 * never hit the index; interpolating after always can. The rule is written down
 * at apps/app/src/screens/CustomerMoneyActionScreen.tsx:1103-1104.
 *
 * These helpers take the ALREADY-TRANSLATED template so they stay pure and
 * React-free — the screen passes `tc(TEMPLATE)`. Placeholders are filled with
 * `replaceAll` so a translation that repeats a token cannot leak `{tier}` to a
 * member.
 *
 * `translateCopy` does NO ICU processing, so `{name}` is plain string
 * substitution — never `{name, number}`.
 */

/**
 * Reused from the WEB catalog verbatim: `creditScore.row_spend_sub` and
 * `creditScore.row_transactions_sub` already ship these exact English templates
 * with human Thai ("฿{amount} ในเดือนนี้", "{count} รายการในเดือนนี้"), so they
 * need no mobile-overlay entry at all. Do not "improve" the wording — changing a
 * character detaches it from the catalog key and silently reverts to English.
 */
export const RATING_SPEND_SUB_TEMPLATE = "฿{amount} this month";
export const RATING_TXN_SUB_TEMPLATE = "{count} transactions this month";

/**
 * The web catalog parameterises `{points}` but hardcodes the tier as "Silver"
 * (`creditScore.pointsToTrusted`, `creditScore.boostTitle`,
 * `creditScore.sectionLocked`) because the web only ever modelled Bronze→Silver.
 * Tier names are admin-configurable data, so these need `{tier}` too — hence new
 * mobile-overlay keys, whose Thai is derived from the web's human translations by
 * substituting the placeholder for "Silver".
 */
export const RATING_POINTS_TO_NEXT_TEMPLATE = "{points} more points to {tier}";
export const RATING_BOOST_TEMPLATE = "You're {points} points from {tier}!";
export const RATING_UNLOCK_AT_TEMPLATE = "Unlock at {tier}";

/**
 * Top of the ladder. The web's nearest string is `creditScore.alreadyTrusted`
 * ("You're at Silver or higher! 🎉"), which says something different, so these
 * two are newly composed Thai rather than derived — FLAGGED for native review.
 */
export const RATING_AT_TOP_TIER_TEMPLATE = "You're at {tier}!";
export const RATING_TOP_TIER_MEMBER_TEMPLATE = "You're a {tier} member!";

/**
 * `{max}` is a placeholder, NOT a hardcoded 1000. The web's
 * `creditScore.progressLabel` bakes in 1000 while the API computes
 * `config.max_score ?? 1000`, so that entry is already wrong for any non-default
 * configuration and must not be reused here.
 */
export const RATING_PROGRESS_LABEL_TEMPLATE = "{current} / {max} pts";

/** Per-row award. The bare "pts" was previously never passed through tc() at all. */
export const RATING_ROW_POINTS_TEMPLATE = "+{points} pts";

/**
 * A tier's score band on the ladder, e.g. "201 – 500 pts" (#1426). Reuses
 * `{current}`/`{max}` so `fillProgressLabel` covers it — the band is a range, not
 * money, so it stays ungrouped for the same reason.
 */
export const RATING_TIER_RANGE_TEMPLATE = "{current} – {max} pts";

/**
 * Grouped thousands with Arabic digits in BOTH locales — the house convention,
 * see apps/app/src/wallet/transactionPagination.ts:71-79. Do not switch to Thai
 * numerals.
 */
function formatNumber(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

/** Fill `{points}` and `{tier}` — points-to-next and the boost headline. */
export function fillPointsAndTier(
  template: string,
  values: { points: number; tier: string },
): string {
  return template
    .replaceAll("{points}", formatNumber(values.points))
    .replaceAll("{tier}", values.tier);
}

/** Fill `{tier}` alone — at-top-tier and unlock-at labels. */
export function fillTier(template: string, tier: string): string {
  return template.replaceAll("{tier}", tier);
}

/** Fill `{amount}` (monthly spend) or `{count}` (transactions) for a row sub-label. */
export function fillRowSubLabel(template: string, value: number): string {
  return template
    .replaceAll("{amount}", formatNumber(value))
    .replaceAll("{count}", formatNumber(value));
}

/**
 * Fill `{current}` and `{max}` for the running total.
 *
 * Deliberately UNGROUPED, unlike the other helpers: the web catalog's
 * `creditScore.progressLabel` ships "{current} / 1000 pts" / "{current} / 1000
 * คะแนน" with a bare 1000, so grouping the denominator here would render
 * "160 / 1,000 pts" and desync mobile from the catalog it mirrors. A score out of
 * a ceiling reads as a ratio, not as money.
 */
export function fillProgressLabel(
  template: string,
  values: { current: number; max: number },
): string {
  return template
    .replaceAll("{current}", String(Math.round(values.current)))
    .replaceAll("{max}", String(Math.round(values.max)));
}

/** Fill `{points}` for a row's award. */
export function fillRowPoints(template: string, points: number): string {
  return template.replaceAll("{points}", formatNumber(points));
}
