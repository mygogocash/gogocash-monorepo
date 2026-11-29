/**
 * #4336 slice B1: every stored field that holds a member's user id, and what
 * a merge does with it. `member-merge-collection-inventory.spec.ts` scans
 * every `@Prop` in apps/api/src and fails on a member-id field this table
 * does not name, and on a row whose field is gone, so a new collection that
 * holds a user id cannot ship without a decision for merged accounts.
 *
 * - `move`: the merge re-points the closed account's rows to the kept
 *   account inside its transaction. The slice named builds the mover. The
 *   write frame refuses to run (501) until every `move` row has a mover
 *   (`member-merge-movers.ts`), so a merged account whose data did not move
 *   cannot happen.
 * - `forward`: the rows stay under the closed id; anything that arrives for
 *   it later (a sign-in, a click's conversion, an invite code, a store
 *   event) is resolved through `users.merged_into_user_id` to the kept
 *   account. Built in the slice named.
 * - `keep`: the rows stay under the closed id: history, audit and legal
 *   evidence, short-lived tokens, or a field that is not a member id.
 * - `remove`: the merge deletes the closed account's rows inside its
 *   transaction, as a sign-out would: they belong to a session the merge
 *   ends, not to the member's data (#4336 push-device review M-D1). Like a
 *   `move` row it needs a mover before the write frame runs.
 *
 * Rows: `field | disposition[:slice] | why`. The field is
 * `<file relative to apps/api/src>::<Class>.<property>`.
 */

export const MEMBER_MERGE_DISPOSITIONS = [
  'move',
  'forward',
  'keep',
  'remove',
] as const;
export type MemberMergeDisposition = (typeof MEMBER_MERGE_DISPOSITIONS)[number];

export type MemberMergeInventoryRow = {
  field: string;
  disposition: MemberMergeDisposition;
  /** The slice that builds the move or the forwarding; null for `keep`. */
  slice: 'B2' | 'C' | null;
  why: string;
};

const TABLE = `
admin/credit-scores/schemas/credit-score-audit.schema.ts::CreditScoreAudit.user_id | keep | Audit of the closed account's own score; the kept account keeps its score (AC 13).
admin/member-merge/schemas/member-merge.schema.ts::MemberMerge.closed_user_id | keep | The merge's own record of which account closed; the audit trail.
admin/member-merge/schemas/member-merge.schema.ts::MemberMerge.kept_user_id | keep | The merge's own record of which account was kept; the audit trail.
admin/membership/schemas/membership.schema.ts::Membership.provider_app_user_id | forward:C | The RevenueCat app user id is the closed id; its store events land on the kept account (AC 11).
admin/membership/schemas/membership.schema.ts::Membership.user_id | move:C | A renewing GoGoPass serves the kept account when the outcome is moved (AC 11); one row per user.
admin/referrals/schemas/referral-attribution-repair.schema.ts::ReferralAttributionRepair.friend_id | keep | Append-only, hash-chained record of past inviter repairs.
admin/rewards/schemas/reward-key.schema.ts::RewardKeyRefusal.user_id | keep | The server's record of who was named by a refused send of a reward key (#5484), kept as written: it names the asker and the member to lock, and proves nothing about payment. A release proves the key holds no reward for every member (conversions, reward records, later payouts), so a record a merge moved to the kept account is still seen.
admin/rewards/schemas/reward-key.schema.ts::RewardKeyRelease.user_id | keep | Audit of a released reward key and the member its refusal named (#5484); the release voids the key for every member, so nothing follows a merge.
admin/rewards/schemas/scheduled-reward.schema.ts::ScheduledReward.user_id | keep | A later reward payout stays on the account it was scheduled for; at its time a payout of a merged (closed) account is not given and nothing is paid (#3504 S2a), so an admin gives it again to the kept account.
admin/subscriptions/schemas/subscription.schema.ts::Subscription.user_id | keep | Admin plan subscription history; GoGoPass is read from memberships.
admin/wallets/schemas/wallet-adjustment.schema.ts::WalletAdjustment.user_id | move:B2 | Wallet money: credits and debits are part of the balance that moves (AC 6).
ads/schemas/rewarded-ad-permit.schema.ts::RewardedAdPermit.user_id | keep | A permit issued for one ad view; points granted move as points.
analytics/schemas/analytics-outbox.schema.ts::AnalyticsOutbox.distinct_id | keep | Analytics events queued as they happened, under the id PostHog knows them by; short-lived.
analytics/schemas/posthog-person-deletion.schema.ts::PosthogPersonDeletion.distinct_id | keep | An erasure request must keep naming the PostHog person it deletes.
auth/schemas/mobile-auth-handoff.schema.ts::MobileAuthHandoff.user_id | keep | Single-use sign-in code with a short TTL; the closed account's sessions end.
auth/schemas/reauth-proof.schema.ts::ReauthProof.user_id | keep | Short-lived proof for one contact change.
auth/schemas/siwe-nonce.schema.ts::SiweNonce.user_id | keep | Short-lived wallet sign-in nonce.
catalog/schemas/cart.schema.ts::Cart.user_id | keep | An open shop cart; not money, abandoned with the closed account.
catalog/schemas/inventory-reservation.schema.ts::InventoryReservation.user_id | keep | Short-lived stock hold for one checkout.
catalog/schemas/order.schema.ts::CommerceOrder.user_id | keep | A paid shop order stays with the account that paid, beside its payment attempts.
catalog/schemas/payment-attempt.schema.ts::PaymentAttempt.user_id | keep | Payment provider record of the account that paid.
customer-billing/schemas/gogopass-billing-ledger.schema.ts::GoGoPassBillingEvent.app_user_id | forward:C | Store events for the closed account's app user id land on the kept account (AC 11).
customer-billing/schemas/gogopass-billing-ledger.schema.ts::GoGoPassBillingEvent.user_id | keep | Billing history as it happened; new events forward through the app user id.
customer-billing/schemas/gogopass-enrollment-permit.schema.ts::GoGoPassEnrollmentPermit.app_user_id | forward:C | A pilot slot's store id is the closed id; its purchase events land on the kept account.
customer-billing/schemas/gogopass-enrollment-permit.schema.ts::GoGoPassEnrollmentPermit.user_id | move:C | The pilot slot follows the pass when the outcome is moved; otherwise C releases it.
daily-checkin/schemas/daily-checkin.schema.ts::DailyCheckin.user_id | keep | Check-in and streak history; the points it granted move as points.
daily-checkin/schemas/daily-checkin-fence.schema.ts::DailyCheckinFence.user_id | keep | The first-claim fence (#6610): a technical row with no member data. The kept account has its own or needs none.
gototrack/schemas/gototrack-activation-event.schema.ts::GototrackActivationEvent.user_id | keep | Click and activation evidence as it happened, read by claim tracing.
gototrack/schemas/gototrack-detection-event.schema.ts::GototrackDetectionEvent.user_id | keep | Purchase detection evidence as it happened.
gototrack/schemas/gototrack-screenshot-job.schema.ts::GototrackScreenshotJob.user_id | keep | Short-lived OCR job with a TTL.
gototrack/schemas/gototrack-user-settings.schema.ts::GototrackUserSettings.user_id | keep | The closed account's own settings; the kept account keeps its own.
involve/schemas/affiliate-mint-reservation.schema.ts::AffiliateMintReservation.user_id | forward:C | A click minted for the closed account; its conversion lands on the kept account (AC 7).
involve/schemas/deeplink.schema.ts::Deeplink.user_id | forward:C | A tracked link of the closed account; a re-pull or postback lands on the kept account (AC 7).
legal-documents/schemas/terms-acceptance.schema.ts::TermsAcceptance.user_id | keep | Legal evidence of what this account accepted, kept as written.
legal-documents/schemas/terms-decision.schema.ts::TermsDecision.user_id | keep | Legal decision evidence, kept on purpose after erasure too.
member-sign-in/schemas/member-sign-in-event.schema.ts::MemberSignInEvent.user_id | keep | Security log of the closed account's own sign-ins as they happened; sign-ins forwarded after the merge are logged on the kept account. Expires after 90 days.
notification-campaign/schemas/campaign-inbox-cursor.schema.ts::CampaignInboxCursor.user_id | keep | Read position of the closed account's own feed.
notification-campaign/schemas/campaign-inbox-item.schema.ts::CampaignInboxItem.user_id | keep | Messages delivered to the closed account.
notification-campaign/schemas/campaign-recipient.schema.ts::CampaignRecipient.user_id | keep | Who a past campaign was sent to.
notification/schemas/notification-delivery.schema.ts::NotificationDelivery.user_id | keep | Delivery history.
notification/schemas/notification-preference.schema.ts::NotificationPreference.user_id | keep | The closed account's choices; the kept account keeps its own.
notification/schemas/push-device.schema.ts::PushDevice.user_id | remove:C | A device registration is a session, not member data: the merge ends the closed account's sessions, so it deletes its devices at the merge, like sign-out (review M-D1, a change from spec step 8); the next sign-in forwarded to the kept account registers the device for it.
notification/schemas/push-outbox.schema.ts::PushOutbox.user_id | keep | Queued sends; short-lived.
offer/schemas/coupon-activity.schema.ts::CouponActivity.user_id | keep | Append-only coupon analytics facts.
offer/schemas/favorite-offer.schema.ts::FavoriteOffer.user_id | keep | A preference, not money; the kept account keeps its own favourites.
offer/schemas/missing-order.schema.ts::MissionOrder.user_id | move:B2 | An open missing-order claim pays the kept account when approved (AC 7).
partner/schemas/partner-event-receipt.schema.ts::PartnerEventReceipt.external_user_id | keep | A partner's own user id, not a GoGoCash member id.
partner/schemas/partner-event-receipt.schema.ts::PartnerEventReceipt.user_id | keep | Idempotency receipts of partner events as received.
pdpa/schemas/data-export-request.schema.ts::DataExportRequest.userId | keep | The record of a data request this account made.
pdpa/schemas/pdpa-consent.schema.ts::PdpaConsent.userId | move:C | Consent and account-link rows move (AC 14); account-link ids are re-keyed.
play-integrity/schemas/play-integrity-challenge.schema.ts::PlayIntegrityChallenge.user_id | keep | Short-lived device challenge.
play-integrity/schemas/play-integrity-verdict.schema.ts::PlayIntegrityVerdict.user_id | keep | Device attestation history.
point/schemas/admin-point-grant.schema.ts::AdminPointGrant.user_id | keep | A grant stays on the account it was asked for. When it falls due on a merged account it ends could_not_give with account_merged (#6151); nothing is moved or redirected.
point/schemas/point.schema.ts::Point.referral_id | keep | Which friend earned an inviter a point, as it happened; the friend's own points move by user_id.
point/schemas/point.schema.ts::Point.user_id | move:B2 | This Bangkok month's quest points move; earlier months stay (AC 9).
point/schemas/referral-payout.schema.ts::ReferralPayout.referee_id | keep | Referral payout records stay as paid (spec).
point/schemas/referral-payout.schema.ts::ReferralPayout.referrer_id | keep | Referral payout records stay as paid (spec); no bonus is redirected (AC 10).
point/schemas/social-reward.schema.ts::SocialReward.user_id | move:B2 | Claimed social rewards count for the kept account; left on the closed id, the kept account could claim the same quest's rewards again (the payout key names the account).
policy/schemas/policy-media-cleanup.schema.ts::PolicyMediaCleanup.owner_id | keep | The owner of policy media, not a member id.
policy/schemas/policy-media-write-command.schema.ts::PolicyMediaWriteCommand.owner_id | keep | The owner of policy media, not a member id.
product-access/schemas/product-access-grant.schema.ts::ProductAccessGrant.user_id | keep | An admin's per-account access grant; granted again on the kept account if wanted.
quest-provisional-score/schemas/quest-conversion-score-event.schema.ts::QuestConversionScoreEvent.user_id | keep | Scoring events as they happened.
quest-provisional-score/schemas/quest-conversion-score-state.schema.ts::QuestConversionScoreState.user_id | keep | Derived scoring state of past conversions.
quest-provisional-score/schemas/quest-user-score-projection.schema.ts::QuestUserScoreProjection.user_id | keep | A derived projection, rebuilt from the rows that move.
quest-task-engine/schemas/quest-account-transition.schema.ts::QuestAccountTransition.referrer_id | keep | Account history as it happened.
quest-task-engine/schemas/quest-account-transition.schema.ts::QuestAccountTransition.user_id | keep | Account history as it happened.
quest-task-engine/schemas/quest-task-progress.schema.ts::QuestTaskProgress.beneficiary_user_id | keep | Past quest progress and awards; this month's points move as points.
quest-task-engine/schemas/quest-task-progress.schema.ts::QuestTaskProgress.referee_user_id | keep | Past quest progress for a friend.
saved/schemas/saved-item.schema.ts::SavedItem.user_id | keep | A preference, not money; the kept account keeps its own saves.
spend-data/schemas/spend-bank-connection.schema.ts::SpendBankConnection.saltedge_customer_id | keep | A Salt Edge customer id, not a GoGoCash member id.
spend-data/schemas/spend-bank-connection.schema.ts::SpendBankConnection.user_id | keep | Spend tracker data, not cashback; erased with the account (C follows the pointer).
spend-data/schemas/spend-category.schema.ts::SpendCategory.user_id | keep | Spend tracker data, not cashback.
spend-data/schemas/spend-import-job.schema.ts::SpendImportJob.user_id | keep | Spend tracker data, not cashback.
spend-data/schemas/spend-tx.schema.ts::SpendTx.user_id | keep | Spend tracker data, not cashback.
spend-data/schemas/spend-wallet.schema.ts::SpendWallet.user_id | keep | Spend tracker data, not the cashback wallet.
sponsor/schemas/attribution-event.schema.ts::AttributionEvent.user_ref | keep | Sponsor billing analytics as recorded.
support-inbox/schemas/support-member-note.schema.ts::SupportMemberNote.user_id | forward:C | Founder decision 4A (6 Nov 2026, #4273): a note addressed to the closed account lands on the kept account, and the kept account reads the closed one's older notes; the rows stay.
support-inbox/schemas/support-thread.schema.ts::SupportThread.channel_user_id | keep | A chat channel's own user id, not a member id.
support-inbox/schemas/support-thread.schema.ts::SupportThread.gogocash_user_id | keep | Support history as it happened.
tasks/schemas/legacy-reward-manifest.schema.ts::LegacyRewardManifestRecipientRecord.user_id | keep | A one-off legacy reward manifest, already paid.
tracking-tap/schemas/tracking-tap.schema.ts::TrackingTap.user_id | keep | Tap analytics; the click's attribution forwards through its deeplink.
user/schemas/mycashback-claim-otp.schema.ts::MyCashbackClaimOtp.userId | keep | Short-lived code.
user/schemas/referral-claim.schema.ts::ReferralClaim.claimant_id | forward:C | A pending claim naming the closed account as the friend: approval follows the pointer and writes referred_by on the kept account, never the closed one (AC 10).
user/schemas/referral-claim.schema.ts::ReferralClaim.inviter_id | forward:C | A pending "I invited this friend" claim by the closed account resolves to the kept account (AC 10).
user/schemas/referral-code-entry.schema.ts::ReferralCodeEntry.resolved_inviter_id | forward:C | A friend who types the closed account's code is invited by the kept account (AC 10).
user/schemas/referral-code-entry.schema.ts::ReferralCodeEntry.user_id | keep | Evidence of what a friend typed, kept as typed.
user/schemas/referral-share.schema.ts::ReferralShare.referrer_id | keep | Invite funnel analytics.
user/schemas/referral-visit.schema.ts::ReferralVisit.converted_user_id | keep | Invite funnel analytics.
user/schemas/user-identity.schema.ts::UserIdentity.external_user_id | keep | The provider's subject id, not a member id; the row moves by user_id.
user/schemas/user-identity.schema.ts::UserIdentity.user_id | move:C | Live sign-in identities open the kept account (AC 12, 14).
user/schemas/user.schema.ts::User.merged_account_ids | keep | On a kept account, the closed accounts merged straight into it, written by the merge transaction (slice B1's frame, an addToSet); erasure finds them by it (slice C). A closed account keeps its own list.
user/schemas/user.schema.ts::User.deletion_follows_user_id | keep | On a closed account, the kept account whose deletion its own follows (slice C); written by erasure, not moved.
user/schemas/user.schema.ts::User.merged_into_user_id | forward:C | The pointer itself, written by the merge; every forward reads it and follows chains (AC 16).
user/schemas/user.schema.ts::User.referred_by | move:B2 | Friends of the closed account move to the kept account; the kept account keeps its inviter (AC 10).
user/schemas/user.schema.ts::User.revenuecat_app_user_id | forward:C | Unique and written once; store events for the closed id forward instead of re-pointing it.
withdraw/schemas/conversion.schema.ts::Conversion.merged_from_user_id | keep | The account whose tag or click made a moved or forwarded order; the referral bonus reads it, so it never moves (slice C).
withdraw/schemas/conversion.schema.ts::Conversion.user_id | move:B2 | Every conversion moves unchanged, string ids and aff_sub1-only rows included (AC 7).
withdraw/schemas/gogopass-benefit-redemption.schema.ts::GoGoPassBenefitRedemption.user_id | move:B2 | Benefit slots used this month count once for the member (unique monthly slot).
withdraw/schemas/payout-record.schema.ts::PayoutRecord.user_id | move:B2 | Payout records follow the money they record (spec step 4).
withdraw/schemas/user-contact-otp.schema.ts::UserContactOtp.userId | keep | Short-lived code.
withdraw/schemas/withdraw-fee-coupon-redemption.schema.ts::WithdrawFeeCouponRedemption.user_id | move:B2 | Follows the withdrawals it paid for, so a per-member coupon cap still counts it.
withdraw/schemas/withdraw.schema.ts::Withdraw.user_id | move:B2 | Withdrawal history moves; a pending one stays pending with its bank details (AC 8).
withdraw/schemas/withdrawMethod.schema.ts::WithdrawMethod.user_id | move:B2 | Payout methods move; the kept default stays; a shared bank account is not copied twice (AC 8).
`;

function parseRow(line: string): MemberMergeInventoryRow {
  const [field, kind, why] = line.split('|').map((cell) => cell.trim());
  const [disposition, slice] = kind.split(':');
  return {
    field,
    disposition: disposition as MemberMergeDisposition,
    slice: (slice ?? null) as MemberMergeInventoryRow['slice'],
    why,
  };
}

export const MEMBER_MERGE_COLLECTION_INVENTORY: readonly MemberMergeInventoryRow[] =
  TABLE.split('\n')
    .filter((line) => line.trim() !== '')
    .map(parseRow);

/**
 * The fields a complete merge must handle: what the movers must cover. The
 * `move` rows it re-points, and the `remove` rows it deletes.
 */
export const MEMBER_MERGE_MOVE_FIELDS: readonly string[] =
  MEMBER_MERGE_COLLECTION_INVENTORY.filter(
    (row) => row.disposition === 'move' || row.disposition === 'remove',
  ).map((row) => row.field);
