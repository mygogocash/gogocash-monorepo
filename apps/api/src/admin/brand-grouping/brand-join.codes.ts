/**
 * #5486 slice C: the join's refusal codes, sent as `code: NAME` so the
 * feature-code scan (`sanitised-exception.filter.spec.ts`) finds each one.
 * `brand-join.service.spec.ts` pins this list to the contract's
 * `ADMIN_V2_BRAND_JOIN_ERROR_CODES`, and every one is in
 * `FEATURE_ERROR_CODES`, so the filter passes it to the admin.
 */
export const BRAND_JOIN_DIFFERENT_BRANDS = 'BRAND_JOIN_DIFFERENT_BRANDS';
export const BRAND_JOIN_CAMPAIGN_NOT_FOUND = 'BRAND_JOIN_CAMPAIGN_NOT_FOUND';
export const BRAND_JOIN_LINK_HELD = 'BRAND_JOIN_LINK_HELD';
export const BRAND_JOIN_COUNTRY_NOT_IN_CAMPAIGN =
  'BRAND_JOIN_COUNTRY_NOT_IN_CAMPAIGN';
export const BRAND_JOIN_COUNTRY_LEFT_OUT = 'BRAND_JOIN_COUNTRY_LEFT_OUT';
export const BRAND_JOIN_BRAND_NOT_FOUND = 'BRAND_JOIN_BRAND_NOT_FOUND';
export const BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM =
  'BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM';
export const BRAND_JOIN_BRAND_SWITCHED_OFF = 'BRAND_JOIN_BRAND_SWITCHED_OFF';
export const BRAND_JOIN_CHANGED = 'BRAND_JOIN_CHANGED';
export const BRAND_JOIN_REQUEST_REUSED = 'BRAND_JOIN_REQUEST_REUSED';
/**
 * #4336: a retry of a join that went through, by an admin whose markets no
 * longer hold every country of it. The join ran (it may have been undone
 * since); only its result is withheld (the sibling of
 * `MEMBER_MERGE_REPLAY_OUT_OF_SCOPE`).
 */
export const BRAND_JOIN_REPLAY_OUT_OF_SCOPE = 'BRAND_JOIN_REPLAY_OUT_OF_SCOPE';
export const BRAND_JOIN_NOT_FOUND = 'BRAND_JOIN_NOT_FOUND';
export const BRAND_JOIN_UNDO_CHANGED = 'BRAND_JOIN_UNDO_CHANGED';

export const BRAND_JOIN_CODES = [
  BRAND_JOIN_DIFFERENT_BRANDS,
  BRAND_JOIN_CAMPAIGN_NOT_FOUND,
  BRAND_JOIN_LINK_HELD,
  BRAND_JOIN_COUNTRY_NOT_IN_CAMPAIGN,
  BRAND_JOIN_COUNTRY_LEFT_OUT,
  BRAND_JOIN_BRAND_NOT_FOUND,
  BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM,
  BRAND_JOIN_BRAND_SWITCHED_OFF,
  BRAND_JOIN_CHANGED,
  BRAND_JOIN_REQUEST_REUSED,
  BRAND_JOIN_REPLAY_OUT_OF_SCOPE,
  BRAND_JOIN_NOT_FOUND,
  BRAND_JOIN_UNDO_CHANGED,
] as const;
