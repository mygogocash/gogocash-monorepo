/**
 * #3984 — automatic Grab Coupon / Extra cashback brand card tags.
 *
 * Off by default. Only the literal `"1"` makes public offer responses replace
 * the hand-set `extra_cashback_tag` and `grab_coupon_tag` with live answers
 * (upsize window / shop-visible coupon with a code). Unset, `0`, `true`, and
 * any other value leave the stored switches alone. Read per request so
 * flipping the env needs no new image. Brand info Upsize/Coupon rows are
 * always computed; this switch only gates the app tags.
 */
export const AUTO_BRAND_CARD_TAGS_ENABLED_ENV = 'AUTO_BRAND_CARD_TAGS_ENABLED';

export function isAutoBrandCardTagsEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[AUTO_BRAND_CARD_TAGS_ENABLED_ENV] === '1';
}
