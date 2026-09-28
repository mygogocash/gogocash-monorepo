import type { ClientSession, Connection, Types } from 'mongoose';
import { normalizeGoGoPassPeriodType } from '@gogocash/contracts';
import {
  goGoPassPayoutAccountFingerprint,
  resolveGoGoPassPeriodBenefits,
  resolveGoGoPassTrialBenefitPolicy,
  type GoGoPassTrialBenefitContext,
} from './gogopass-benefits';
import {
  GOGOPASS_BILLING_LEDGER_COLLECTION,
  GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION,
} from './gogopass-billing-ledger.contract';
import { createGoGoPassBillingLedgerOptions } from './gogopass-billing-ledger.options';

/**
 * The one resolver behind the free-trial benefit decision (owner decisions,
 * brief sections 5.2 and 5.8). The withdraw path uses it to grant or refuse a
 * trial fee waiver, the Quest and rating boosts use it for trial members, and
 * the status uses it for `trialFeeWaiverAllowance`. The status has no payout
 * account, so its allowance is an upper bound: the per-account claim is
 * checked when the member withdraws, and a bank account that already had a
 * trial waiver from another GoGoCash account gets none.
 *
 * - `limited` (default): one waiver during the trial, and one trial waiver
 *   per payout bank account ever, across GoGoCash accounts (the account's
 *   canonical digits are fingerprinted, whatever bank name was typed; see
 *   gogopass-payout-identity).
 * - Two or more refunds (ledger `refund` rows minus `refund_reversed`) bar
 *   every trial benefit, boosts included.
 * - Fail closed: with the billing ledger off, refunds cannot be counted, and
 *   without the fingerprint key the per-account rule cannot be enforced, so
 *   no trial context exists and the trial gets no waiver and no boosts.
 *
 * Claims live in their own collection keyed by `_id` (`member:<user id>` and
 * `payout_account:<HMAC>`), so the always-present `_id` index makes a second
 * claim for the same member or bank account impossible without any index
 * migration. The payout-correction re-check and the release look claims up
 * by `withdraw_id`, served by `gogopass_trial_waiver_claims_withdraw` from
 * `migrate:gogopass-billing-ledger` (read-path support: correct without it,
 * only slower). The claim is written inside the withdrawal transaction: two
 * concurrent claims on one account conflict, the transaction retries, and
 * the retry sees the first claim. The raw account number is never stored or
 * logged; only the keyed HMAC is.
 */
export { GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION };

/** Owner decision: 2+ refunds bar future trial benefits. */
const GOGOPASS_TRIAL_BENEFIT_REFUND_BAR = 2;
const GOGOPASS_PAYOUT_FINGERPRINT_MIN_KEY_LENGTH = 32;

type Env = Record<string, string | undefined>;
type ClaimDb = Pick<Connection, 'collection'>;

type GoGoPassTrialWaiverClaim = {
  _id: string;
  claimed_at: Date;
  kind: 'member' | 'payout_account';
  membership_id: Types.ObjectId;
  user_id: Types.ObjectId;
  withdraw_id: Types.ObjectId;
};

function payoutFingerprintKey(env: Env): string | null {
  const key = env.GOGOPASS_PAYOUT_FINGERPRINT_SECRET?.trim() ?? '';
  return key.length >= GOGOPASS_PAYOUT_FINGERPRINT_MIN_KEY_LENGTH ? key : null;
}

function memberClaimId(userId: Types.ObjectId): string {
  return `member:${userId.toHexString()}`;
}

function payoutAccountClaimId(fingerprint: string): string {
  return `payout_account:${fingerprint}`;
}

function sessionOption(session?: ClientSession): { session?: ClientSession } {
  return session ? { session } : {};
}

/**
 * Keyed fingerprint of the payout bank account a withdrawal pays to (its
 * account number; the bank name is deliberately not read), or `undefined`
 * when the key (`GOGOPASS_PAYOUT_FINGERPRINT_SECRET`, at least 32
 * characters) is missing or the account number is unreadable. `undefined`
 * means no trial waiver can be claimed; it never falls back to an unkeyed
 * value.
 */
export function goGoPassTrialPayoutFingerprint(
  account: { accountNumber: string },
  env: Env = process.env,
): string | undefined {
  const secret = payoutFingerprintKey(env);
  if (!secret) return undefined;
  try {
    return goGoPassPayoutAccountFingerprint({
      accountNumber: account.accountNumber,
      secret,
    });
  } catch {
    return undefined;
  }
}

/**
 * The member's refunds on the billing ledger (`refund` rows minus
 * `refund_reversed`), never below zero. Reads run one after another: inside
 * a transaction a session must not carry concurrent operations.
 */
export async function countGoGoPassNetRefunds(
  db: ClaimDb,
  input: { session?: ClientSession; userId: Types.ObjectId },
): Promise<number> {
  const options = sessionOption(input.session);
  const ledger = db.collection(GOGOPASS_BILLING_LEDGER_COLLECTION);
  // Restates the partial filter of `gogopass_billing_user_events` so MongoDB
  // can use it (it never infers `$type` from an equality); otherwise these
  // counts walk every member's refund rows on each trial status or withdrawal.
  const member = { $eq: input.userId, $type: 'objectId' as const };
  const refunds = await ledger.countDocuments(
    { event_type: 'refund', user_id: member },
    options,
  );
  const reversals = await ledger.countDocuments(
    { event_type: 'refund_reversed', user_id: member },
    options,
  );
  return Math.max(0, refunds - reversals);
}

/**
 * Owner decision: at this many net refunds the member loses every future
 * trial benefit and the account goes to ops review.
 */
export function goGoPassRefundBarReached(netRefunds: number): boolean {
  return netRefunds >= GOGOPASS_TRIAL_BENEFIT_REFUND_BAR;
}

/**
 * The trial facts for one member, or `undefined` when a prerequisite is
 * missing (then {@link resolveGoGoPassPeriodBenefits} grants a trial nothing).
 * `requirePayoutFingerprint` is set on the withdrawal claim, where the
 * per-account rule must be checked; the preview and the status have no payout
 * account, so they check the member claim only and the claim stays
 * authoritative. Reads run one after another: inside a transaction a session
 * must not carry concurrent operations.
 */
export async function loadGoGoPassTrialBenefitContext(
  db: ClaimDb,
  input: {
    payoutFingerprint?: string;
    requirePayoutFingerprint?: boolean;
    session?: ClientSession;
    userId: Types.ObjectId;
  },
  env: Env = process.env,
): Promise<GoGoPassTrialBenefitContext | undefined> {
  if (createGoGoPassBillingLedgerOptions(env).ledgerMode === 'off') {
    return undefined;
  }
  const policy = resolveGoGoPassTrialBenefitPolicy(env);
  if (
    policy === 'limited' &&
    (!payoutFingerprintKey(env) ||
      (input.requirePayoutFingerprint && !input.payoutFingerprint))
  ) {
    return undefined;
  }
  const options = sessionOption(input.session);
  const netRefunds = await countGoGoPassNetRefunds(db, input);
  const claimIds = [
    memberClaimId(input.userId),
    ...(input.payoutFingerprint
      ? [payoutAccountClaimId(input.payoutFingerprint)]
      : []),
  ];
  const claim = await db
    .collection<GoGoPassTrialWaiverClaim>(
      GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION,
    )
    .findOne(
      { _id: { $in: claimIds } },
      { projection: { _id: 1 }, ...options },
    );
  return {
    benefitsBarred: goGoPassRefundBarReached(netRefunds),
    policy,
    waiverAlreadyClaimed: Boolean(claim),
  };
}

/**
 * Whether the member's current store period earns the GoGoPass boosts (Quest
 * points and rating). A paid period always does and reads nothing more. A
 * trial earns them only through the same policy as the trial waiver: never
 * after 2+ refunds, and never when the trial context cannot be loaded (ledger
 * off, or `limited` without the fingerprint key), so one fail-closed rule
 * covers every GoGoPass benefit. The provider period is the membership's
 * current one; entitlement periods carry no period type.
 */
export async function resolveGoGoPassBoostsActive(
  db: ClaimDb,
  input: {
    periodType: unknown;
    session?: ClientSession;
    userId: Types.ObjectId;
  },
  env: Env = process.env,
): Promise<boolean> {
  const periodType = normalizeGoGoPassPeriodType(input.periodType);
  const trial =
    periodType === 'trial'
      ? await loadGoGoPassTrialBenefitContext(
          db,
          { session: input.session, userId: input.userId },
          env,
        )
      : undefined;
  return resolveGoGoPassPeriodBenefits({ periodType, trial }).boostsActive;
}

/** Fee waivers the trial still grants; 0 without a trial context. */
export function resolveGoGoPassTrialFeeWaiverAllowance(
  context: GoGoPassTrialBenefitContext | undefined,
): number {
  return resolveGoGoPassPeriodBenefits({ periodType: 'trial', trial: context })
    .withdrawWaiverSlots;
}

/**
 * Records a limited-policy trial waiver for the member and the payout
 * account, in the withdrawal's transaction. A concurrent claim for the same
 * `_id` makes this write conflict, so the transaction retries and re-reads.
 */
export async function claimGoGoPassTrialWaiver(
  db: ClaimDb,
  input: {
    membershipId: Types.ObjectId;
    now: Date;
    payoutFingerprint: string;
    session?: ClientSession;
    userId: Types.ObjectId;
    withdrawId: Types.ObjectId;
  },
): Promise<void> {
  const shared = {
    claimed_at: input.now,
    membership_id: input.membershipId,
    user_id: input.userId,
    withdraw_id: input.withdrawId,
  };
  await db
    .collection<GoGoPassTrialWaiverClaim>(
      GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION,
    )
    .insertMany(
      [
        { _id: memberClaimId(input.userId), kind: 'member', ...shared },
        {
          _id: payoutAccountClaimId(input.payoutFingerprint),
          kind: 'payout_account',
          ...shared,
        },
      ],
      { ordered: true, ...sessionOption(input.session) },
    );
}

/**
 * Re-checks the payout-account claim of a trial waiver when the member
 * corrects the payout details of the withdrawal holding it, inside the
 * correction's transaction. The claim must follow the account the money now
 * goes to, or a member could claim on a made-up account and then correct the
 * payout to a real account that already used its trial waiver.
 *
 * - `none`: the withdrawal holds no payout-account claim (no limited-policy
 *   trial waiver), so there is nothing to re-check.
 * - `unchanged`: the corrected details are the same account.
 * - `moved`: the new account had no trial claim; the claim now keys it and
 *   the old account is free again.
 * - `taken`: the new account already had a trial waiver.
 * - `unverifiable`: the new account cannot be fingerprinted (no key, or an
 *   unreadable account), so the rule cannot be checked (fail closed).
 *
 * On `taken` and `unverifiable` nothing is written; the caller removes the
 * waiver and charges the normal fee.
 *
 * Reads happen before the write in the same snapshot: a concurrent claim on
 * the new account write-conflicts, the transaction retries, and the retry
 * sees it.
 */
export async function moveGoGoPassTrialPayoutClaim(
  db: ClaimDb,
  input: {
    newPayoutFingerprint: string | undefined;
    now: Date;
    session: ClientSession;
    withdrawId: Types.ObjectId;
  },
): Promise<'moved' | 'none' | 'taken' | 'unchanged' | 'unverifiable'> {
  const claims = db.collection<GoGoPassTrialWaiverClaim>(
    GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION,
  );
  const options = sessionOption(input.session);
  const current = await claims.findOne(
    { withdraw_id: input.withdrawId, kind: 'payout_account' },
    options,
  );
  if (!current) return 'none';
  if (!input.newPayoutFingerprint) return 'unverifiable';
  const nextId = payoutAccountClaimId(input.newPayoutFingerprint);
  if (current._id === nextId) return 'unchanged';
  if (
    await claims.findOne(
      { _id: nextId },
      { projection: { _id: 1 }, ...options },
    )
  ) {
    return 'taken';
  }
  await claims.deleteOne({ _id: current._id }, options);
  await claims.insertOne(
    {
      _id: nextId,
      claimed_at: input.now,
      kind: 'payout_account',
      membership_id: current.membership_id,
      user_id: current.user_id,
      withdraw_id: current.withdraw_id,
    },
    options,
  );
  return 'moved';
}

/**
 * Frees the trial claim of a withdrawal whose waiver was released and
 * returns how many claim rows went (0 when the waiver was not a trial one).
 */
export async function releaseGoGoPassTrialWaiver(
  db: ClaimDb,
  input: { session?: ClientSession; withdrawId: Types.ObjectId },
): Promise<number> {
  const result = await db
    .collection<GoGoPassTrialWaiverClaim>(
      GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION,
    )
    .deleteMany(
      { withdraw_id: input.withdrawId },
      sessionOption(input.session),
    );
  return Number(result?.deletedCount ?? 0);
}
