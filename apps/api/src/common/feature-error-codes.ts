/**
 * #4558: app-authored, stable error codes outside the sign-in flows that a
 * client (the app or the admin) branches on. The global error filter passes
 * only allowlisted codes to the client, so each one must be listed here.
 */
export const FEATURE_ERROR_CODES = [
  // Affiliate click-out (apps/app/src/api/affiliateDeeplink.ts).
  'MINT_IDENTITY_INVALID',
  'OFFER_NOT_ACTIVE',
  // Policy category save (apps/admin/src/components/policy/PolicyTable.tsx).
  'POLICY_CATEGORY_REVISION_CONFLICT',
  // Quest referral task rules (apps/admin/src/components/quest/QuestTable.tsx).
  'QUEST_REFERRAL_CAP_REQUIRED',
  'QUEST_REFERRAL_TASK_DUPLICATE',
] as const;
