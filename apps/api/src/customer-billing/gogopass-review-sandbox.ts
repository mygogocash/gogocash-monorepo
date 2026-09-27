import type {
  RevenueCatEnvironment,
  RevenueCatOptions,
} from './revenuecat.types';

/**
 * App Review sandbox (owner decision 8, brief section 5.10). App Store and
 * Play reviewers buy with sandbox money, which a production API normally
 * refuses. For the few accounts in `REVENUECAT_REVIEW_SANDBOX_USER_IDS`:
 *
 * - their sandbox purchase is recorded, tagged `provider_environment:
 *   'sandbox'` on the Membership row and its periods;
 * - the status shows it as active (and a second purchase is refused);
 * - no money benefit ever qualifies it. Benefit eligibility, withdrawal-fee
 *   waivers, rating and Quest boosts and tier-gated Quest audiences all
 *   still require `acceptedEnvironment`, which stays `production`. Nothing
 *   in this file is ever passed to a benefit path.
 *
 * Every other sandbox purchase is still refused. Pure: no I/O here.
 */

type ReviewSandboxOptions = Pick<
  RevenueCatOptions,
  'acceptedEnvironment' | 'reviewSandboxUserIds'
>;

/**
 * True only on a production-truth API and only for an allowlisted account.
 * On a sandbox-truth API (staging) sandbox is already the accepted
 * environment, so the allowlist grants nothing extra.
 */
export function isGoGoPassReviewSandboxAccount(
  options: ReviewSandboxOptions,
  userId: unknown,
): boolean {
  if (options.acceptedEnvironment !== 'production') return false;
  const id = String(userId ?? '')
    .trim()
    .toLowerCase();
  return Boolean(id) && (options.reviewSandboxUserIds ?? []).includes(id);
}

/** Whether a provider purchase in `environment` may be recorded for this account. */
export function revenueCatEnvironmentRecordable(
  options: ReviewSandboxOptions,
  userId: unknown,
  environment: unknown,
): boolean {
  if (environment === options.acceptedEnvironment) return true;
  return (
    environment === 'sandbox' && isGoGoPassReviewSandboxAccount(options, userId)
  );
}

/**
 * The environment a membership row is judged in for DISPLAY only: the status
 * `isActive` and the double-purchase guard. Benefit eligibility must keep
 * using `options.acceptedEnvironment`.
 */
export function goGoPassStatusEnvironment(
  options: ReviewSandboxOptions,
  userId: unknown,
  membership: { provider_environment?: unknown } | null | undefined,
): RevenueCatEnvironment {
  return membership?.provider_environment === 'sandbox' &&
    isGoGoPassReviewSandboxAccount(options, userId)
    ? 'sandbox'
    : options.acceptedEnvironment;
}

/**
 * Audience rule for tier-gated Quests: a RevenueCat membership counts only in
 * the accepted environment, so a review sandbox row never unlocks a
 * members-only Quest (points or referral cash). Manual memberships are
 * unaffected.
 */
export function revenueCatMembershipInAcceptedEnvironment(
  membership:
    { provider_environment?: unknown; source?: unknown } | null | undefined,
  options: Pick<RevenueCatOptions, 'acceptedEnvironment'>,
): boolean {
  if (!membership) return false;
  if (membership.source !== 'revenuecat') return true;
  return membership.provider_environment === options.acceptedEnvironment;
}
