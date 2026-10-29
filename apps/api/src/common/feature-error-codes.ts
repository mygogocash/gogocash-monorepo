/**
 * #4558: app-authored, stable error codes outside the sign-in flows that a
 * client (the app or the admin) branches on. The global error filter passes
 * only allowlisted codes to the client, so each one must be listed here.
 */
export const FEATURE_ERROR_CODES = [
  // Affiliate click-out (apps/app/src/api/affiliateDeeplink.ts).
  'MINT_IDENTITY_INVALID',
  'OFFER_NOT_ACTIVE',
  'OFFER_NOT_AVAILABLE',
  'OFFER_MANUAL_NO_PROVIDER',
  'AFFILIATE_DESTINATION_UNVERIFIED',
  'INVOLVE_MINT_QUOTA_RATIONED',
  // GoGoTrack kill switch (apps/app/src/gototrack/useGoGoTrackSettings.ts).
  'GOTOTRACK_DISABLED',
  // Withdraw replay refused as settled (apps/app/src/withdraw/staleWithdrawCommand.ts).
  'IDEMPOTENCY_KEY_ALREADY_SETTLED',
  // Spend import and bank link (apps/app/src/screens/CustomerSpendImportScreen.tsx).
  'BANK_LINK_UNAVAILABLE',
  'IN_FLIGHT',
  // Policy category retire and delete content (apps/admin/src/components/policy/PolicyTable.tsx).
  'POLICY_CATEGORY_REVISION_CONFLICT',
  // Quest referral task rules (apps/admin/src/components/quest/QuestTable.tsx).
  'QUEST_REFERRAL_CAP_REQUIRED',
  'QUEST_REFERRAL_TASK_DUPLICATE',
  // Quest task config and task-v2 (apps/admin/src/components/quest/QuestTable.tsx).
  'QUEST_TASK_CONFIG_FROZEN',
  'QUEST_CONFIG_REVISION_CONFLICT',
  'QUEST_TASK_V2_UNAVAILABLE',
  // Reward grant actor check (apps/admin/src/redesign/rewards/RewardsPage.tsx).
  'ADMIN_ACTOR_PRECONDITION_FAILED',
] as const;
