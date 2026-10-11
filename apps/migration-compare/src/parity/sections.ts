/**
 * Section names for the per-user parity oracle (#3011 PAR2, plan §9.5).
 * Kept in lockstep with apps/api RAW_GATHER_SECTIONS; the unit test fails on
 * drift by reading that file as text. Collection is the Mongo/raw.docs ns
 * suffix; a `:subset` name still reads the whole collection and filters in
 * process.
 */

export const PARITY_SECTIONS = [
  "users",
  "usermycashbacks",
  "withdrawmethods",
  "withdraws",
  "favoriteoffers",
  "missionorders",
  "points",
  "socialrewards",
  "deeplinks",
  "affiliate_mint_reservations",
  "gogosense_activation_events:manual",
  "gogosense_user_settings",
  "terms_acceptances",
  "terms_decisions",
  "memberships",
  "gogopass_enrollment_permits",
  "spend_wallets",
  "spend_categories",
  "spend_txs",
  "commerce_orders",
  "support_threads",
  "support_messages",
  "play_integrity_challenges",
  "play_integrity_verdicts",
  "daily_checkins",
  "withdraw_fee_coupons:daily_checkin",
  "campaign_inbox_items",
  "campaign_inbox_cursors",
  "saved_items",
  "conversions",
  "quest_task_progress",
  "walletadjustments",
  "gogopass_billing_events",
  "referralpayouts",
] as const;

export type ParitySectionName = (typeof PARITY_SECTIONS)[number];

export function collectionForSection(section: ParitySectionName): string {
  const cut = section.indexOf(":");
  return cut < 0 ? section : section.slice(0, cut);
}
