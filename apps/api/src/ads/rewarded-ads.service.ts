import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Types, isValidObjectId } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import { POINT_IDEMPOTENCY_KEY_CONFLICT } from 'src/point/point-ledger-idempotency';
import type {
  MemberLockedCreditRecord,
  MemberLockedCreditRefusals,
} from 'src/point/point-store.port';
import { PointService } from 'src/point/point.service';

import {
  RewardedAdPermitPort,
  type PermitSettledReason,
  type StoredRewardedAdPermit,
  type UnsettledCursor,
} from './rewarded-ad-permit.port';
import { bangkokDayKey } from './rewarded-ads-day';
import {
  AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
  AD_REWARD_PLACEMENT_DOUBLE_REWARD,
  DOUBLE_REWARD_ACTIONS,
  grantRefFromIdentity,
  isDoubleRewardSource,
  isRewardedAdsDoubleEnabled,
  parseDoubleRewardGrantRef,
  parseRewardedAdsDoubleMaxPoints,
  type DoubleRewardGrantRef,
} from './rewarded-ads-double';
import {
  RewardedAdsDoubleService,
  type DoubleRewardOffer,
  type ResolvedDoubleGrant,
} from './rewarded-ads-double.service';
import {
  AD_REWARD_ACTION,
  AD_REWARD_CONVERSION_ID,
  AD_REWARD_PERMIT_TTL_MS,
  AD_REWARD_PLACEMENT_DAILY_BONUS,
  adRewardIdempotencyKey,
  isRewardedAdsEnabled,
  parseRewardedAdUnitAllowlist,
  parseRewardedAdsDailyCap,
  parseRewardedAdsPoints,
  rewardedAdUnitKey,
} from './rewarded-ads-enabled';
import {
  RewardedAdsSsvError,
  type VerifiedRewardedSsv,
} from './rewarded-ads-ssv';
import { RewardedAdsSsvVerifier } from './rewarded-ads-ssv-verifier';

export type RewardedAdPermitResult = {
  permitId: string;
  remainingToday: number;
  expiresAt: string;
  /** Double reward only: the points this ad will add. */
  rewardPoints?: number;
};

export type RewardedAdSsvResult = {
  ok: true;
  minted: boolean;
  replay?: boolean;
  reason?:
    | 'daily_cap'
    | 'permit_consumed'
    | 'expired'
    | 'disabled'
    | 'misconfigured'
    | 'already_doubled'
    | 'grant_ineligible'
    | 'no_permit'
    | 'member_merged'
    | 'member_closed'
    | 'member_missing';
};

/**
 * One settlement run, in counts only. `final` permits are marked settled
 * without a write (their key holds another amount, a double lacks its amount,
 * or the member was merged into another account, closed or is gone), or
 * after a quest double whose reversal check a merge may have undercut.
 * `failed` ones are those the run could not see through: a write that threw,
 * gave no answer within the per-permit bound, or answered after its attempt
 * was stopped. A failed permit is not one known unpaid: a write that landed
 * late, or whose answer was lost, may have committed the points with their
 * paid mark, or a closed member's refusal (logged as final), and no later
 * scan reaches it then. One left unmarked is reached again by a later scan.
 * Its points row and mark say which (#9164 review). `deferred` doubles wait
 * for the double to be on. `stopped` when the run's signal ended it early
 * (the cron's bound): it then leaves the walk's place as it was.
 */
export type RewardedAdsSettlementResult = {
  skipped?: 'disabled' | 'misconfigured';
  stopped?: 'deadline';
  scanned: number;
  settled: number;
  final: number;
  failed: number;
  deferred: number;
};

/**
 * How long a consumed permit belongs to its own callback before the sweep
 * finishes it. The callback writes the points within seconds of consuming.
 */
const AD_REWARD_SETTLE_GRACE_MS = 10 * 60 * 1000;
const SETTLE_PAGE_SIZE = 100;
const SETTLE_MAX_PAGES = 10;
/**
 * After this many runs in a row that resumed the walk, one run retries from
 * the oldest and leaves the walk's place to the run after it. So the oldest
 * unpaid permits are retried at least every sixth run (an hour at the cron's
 * 10 minutes), even while newer permits fill every run, and however many stay
 * unpaid, the walk still reaches the newer ones.
 */
const SETTLE_RESUMES_BEFORE_RETRY = 5;
/** The sweep's cursor before its oldest permit. */
const SETTLE_FROM_OLDEST: UnsettledCursor = {
  updatedAt: new Date(0),
  permitId: '',
};

/** `GET /ads/rewarded/status` `double`: `null` while the double is off. */
export type RewardedAdsDoubleStatus = {
  maxPoints: number;
  offers: DoubleRewardOffer[];
} | null;

type DoubleRefusalCode =
  'REWARDED_ADS_DOUBLE_UNAVAILABLE' | 'DAILY_CHECKIN_BOOST_UNAVAILABLE';

type PermitRequest =
  | { kind: 'daily_bonus' }
  | {
      kind: 'double';
      ref: DoubleRewardGrantRef;
      refusalCode: DoubleRefusalCode;
    };

type PermitLike = {
  permit_id: string;
  placement_id?: string;
  grant_key?: string;
  expires_at: Date;
};

/**
 * The amount a consumed daily permit pays: the one fixed when it was consumed,
 * or today's rate for a permit consumed before amounts were stored.
 */
function dailyRewardPoints(
  permit: StoredRewardedAdPermit,
  todaysRate: number,
): number {
  const stored = permit.reward_points;
  return typeof stored === 'number' &&
    Number.isSafeInteger(stored) &&
    stored >= 1
    ? stored
    : todaysRate;
}

/**
 * How long the sweep waits on one permit before it moves to the next
 * (#9046 review). A write with no answer must not hold back the permits
 * after it: this one counts as failed, and a later run finishes it under
 * its own key. The write already sent is not cancelled; if it lands late, it
 * lands under that key and adds no second row (a daily permit's write lands
 * with its paid mark), and the attempt starts nothing after it
 * (`SettleAttemptStoppedError`). Well inside the cron's 5-minute run bound.
 */
const SETTLE_PERMIT_MAX_MS = 30_000;

/** The sweep stopped waiting on one permit (`SETTLE_PERMIT_MAX_MS`). */
class SettlePermitTimedOutError extends Error {
  override readonly name = 'SettlePermitTimedOutError';
}

/**
 * A sweep attempt whose write answered after its permit's bound passed or
 * its run was told to stop (#9046 review): it starts no reversal check and
 * no mark after that write. A permit whose mark waits on that check (a
 * quest double) stays unmarked for a later run, which replays the paid key
 * and finishes it; any other permit was marked by the write itself.
 */
class SettleAttemptStoppedError extends Error {
  override readonly name = 'SettleAttemptStoppedError';
}

/** Throws `SettleAttemptStoppedError` once the attempt's signal is aborted. */
function assertAttemptGoesOn(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new SettleAttemptStoppedError();
}

/**
 * `work`'s answer, or a rejection once `ms` pass first. `work` is handed a
 * signal that aborts when `ms` pass or `runSignal` aborts, so it starts no
 * further write, check or mark after its write answers late. A step already
 * sent keeps running: the race keeps a handler on it, so a late failure is
 * not unhandled, and its timer never outlives the answer.
 */
async function settleWithin<T>(
  work: (signal: AbortSignal) => Promise<T>,
  ms: number,
  runSignal?: AbortSignal,
): Promise<T> {
  const attempt = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const bound = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      attempt.abort();
      reject(new SettlePermitTimedOutError());
    }, ms);
  });
  const signal = runSignal
    ? AbortSignal.any([attempt.signal, runSignal])
    : attempt.signal;
  try {
    return await Promise.race([work(signal), bound]);
  } finally {
    clearTimeout(timer);
  }
}

/** A locked write: paid (written now or already), or the member it cannot pay. */
type LockedCredit =
  'paid' | 'member_merged' | 'member_closed' | 'member_missing';

/** A refusal the permit had stored, read by its locked write under the lock. */
type StoodRefusal = { stood: Exclude<LockedCredit, 'paid'> };

/** What a permit's locked write ends in. */
type PermitCredit = LockedCredit | StoodRefusal;

/**
 * The rule (founder decision, 12 Dec 2026, recorded in #9046): no rewarded-ad
 * points to an account that is merged away, missing or closed (anonymized, or
 * a deletion scheduled).
 *
 * The SSV callback's refusals under it: a merged, missing or closed member is
 * paid nothing, as the sweep already refuses one. A key paid before the member
 * was closed still replays as paid. The refusal is final for that permit: the
 * write stores a closed member's refusal under the member lock, and every
 * later write of the permit reads it there and keeps it
 * (`PermitCreditRecord`).
 */
const CALLBACK_REFUSALS: MemberLockedCreditRefusals = { closed: true };
/**
 * The sweep's refusals, under the same rule (founder decision, 12 Dec 2026,
 * recorded in #9046; first approved for the sweep in #9046 brief B, 11 Dec
 * 2026): it pays late, so it skips a merged, closed or missing member.
 */
const SWEEP_REFUSALS: MemberLockedCreditRefusals = { closed: true };

/**
 * The reasons the locked write refuses a member with (`LockedCredit`), as a
 * permit stores them. A permit marked with one was paid nothing, and a
 * retried callback of it pays nothing either (#9095).
 */
const REFUSAL_REASONS: ReadonlySet<PermitSettledReason> = new Set<
  Exclude<LockedCredit, 'paid'>
>(['member_merged', 'member_closed', 'member_missing']);

function isRefusalReason(
  reason: PermitSettledReason | null,
): reason is Exclude<LockedCredit, 'paid'> {
  return reason !== null && REFUSAL_REASONS.has(reason);
}

/**
 * The permit's settle record, handed to its locked points write as the
 * write's `MemberLockedCreditRecord` (#9095 follow-up: the founder chose to
 * close the residuals, 12 Dec 2026). The write reads the permit's stored
 * refusal, stores a closed member's refusal, and writes the paid mark in its
 * own transaction, under the member lock, so a refusal and a payment of the
 * same permit can no longer pass each other: a stored refusal stands against
 * every later write of the permit, and a paid write commits with its mark,
 * which the status reads as the member's last grant.
 *
 * A quest double's paid mark waits for its reversal check (#4012): marked at
 * the write, a check that never ran (a crash, a stopped sweep attempt) would
 * never run again (`marksPaid` false). A Postgres database that migration
 * 0067 has not reached holds no mark: none is written and the points are
 * paid as before, and a closed member's refusal cannot be stored there.
 */
class PermitCreditRecord implements MemberLockedCreditRecord {
  /** The refusal the write read under the lock, when one stood. */
  stood: Exclude<LockedCredit, 'paid'> | null = null;
  private markable: boolean | null = null;
  private storeFailure: { error: unknown } | null = null;
  /**
   * What the write's attempt stored on the permit in its own transaction:
   * the paid mark (reason null) or a closed member's refusal. Cleared at
   * each attempt's first read under the lock, since a store may run a whole
   * attempt again (MongoDB on a write conflict or a commit that fails as
   * transient, Postgres on a deadlock), and a mark of an attempt that did
   * not commit counts for nothing. Cleared on a replay too, whose attempt
   * returns before that read (`replayed`).
   */
  private stored: { reason: PermitSettledReason | null } | null = null;

  constructor(
    private readonly permits: RewardedAdPermitPort,
    private readonly permitId: string,
    private readonly at: Date,
    private readonly marksPaid: boolean,
  ) {}

  async refusedBefore(tx: TransactionToken | null): Promise<boolean> {
    this.stored = null;
    const mark = await this.permits.findSettleMark(this.permitId, tx);
    this.markable = mark.markable;
    this.stood = isRefusalReason(mark.reason) ? mark.reason : null;
    return this.stood !== null;
  }

  async storeClosedRefusal(tx: TransactionToken | null): Promise<void> {
    try {
      await this.permits.markSettled(
        this.permitId,
        this.at,
        'member_closed',
        tx,
      );
    } catch (error) {
      this.storeFailure = { error };
      throw error;
    }
    this.stored = { reason: 'member_closed' };
  }

  async markPaid(tx: TransactionToken | null): Promise<void> {
    if (!this.marksPaid) return;
    const markable =
      this.markable ??
      (await this.permits.findSettleMark(this.permitId, tx)).markable;
    if (markable) {
      await this.permits.markSettled(this.permitId, this.at, null, tx);
      this.stored = { reason: null };
    }
  }

  /**
   * The write answered a key paid before it (a replay). The attempt that
   * committed returned before it read or wrote this record, so what an
   * earlier attempt of the same write stored rolled back with that attempt
   * and counts for nothing: a MongoDB commit that fails as transient runs
   * the whole attempt again, and the key may be paid in between (#9164
   * review).
   */
  replayed(): void {
    this.stored = null;
  }

  /** True when `error` is the rejection of this record's refusal store. */
  storeFailed(error: unknown): boolean {
    return this.storeFailure !== null && this.storeFailure.error === error;
  }

  /**
   * True when the write's own transaction stored `reason` on the permit
   * (null: its paid mark), so no mark is left to write after it (#9164
   * review). False for a key paid before the write (a replay), a quest
   * double whose mark waits for its reversal check, and a reason the write
   * does not store.
   */
  settled(reason: PermitSettledReason | null): boolean {
    return this.stored !== null && this.stored.reason === reason;
  }
}

/**
 * Whether a permit's paid mark waits for a reversal check after its write:
 * a quest double, whose check reads the award its grant names (#4012).
 */
function markWaitsForReversalCheck(permit: StoredRewardedAdPermit): boolean {
  return permit.grant_source === 'quest_task' && Boolean(permit.grant_key);
}

/**
 * The error's class and code only (a Mongo number or a Postgres SQLSTATE),
 * never an id or the message.
 */
export function describeError(error: unknown): string {
  const name = error instanceof Error ? error.name : typeof error;
  const code = (error as { code?: unknown } | null)?.code;
  const plainCode =
    typeof code === 'number' ||
    (typeof code === 'string' && /^\w{1,40}$/.test(code));
  return `name=${name}${plainCode ? ` code=${String(code)}` : ''}`;
}

function isPointKeyConflict(error: unknown): boolean {
  if (!(error instanceof ConflictException)) return false;
  const response = error.getResponse();
  return (
    typeof response === 'object' &&
    response !== null &&
    (response as { code?: unknown }).code === POINT_IDEMPOTENCY_KEY_CONFLICT
  );
}

function invalidGrant(message: string): BadRequestException {
  return new BadRequestException({
    code: 'REWARDED_ADS_GRANT_INVALID',
    message,
  });
}

/**
 * What a permit request asks for. `double_reward` must name an allowlisted
 * grant; the Daily Rewards card's `daily_checkin_boost` means "double today's
 * check-in" and keeps the refusal code the card already handles; the daily
 * bonus names nothing.
 */
function parsePermitRequest(
  placementId: string,
  grant: unknown,
): PermitRequest {
  if (placementId === AD_REWARD_PLACEMENT_DAILY_BONUS) {
    if (grant !== undefined) {
      throw invalidGrant('The daily bonus does not double a reward.');
    }
    return { kind: 'daily_bonus' };
  }
  if (placementId === AD_REWARD_PLACEMENT_DOUBLE_REWARD) {
    const ref = parseDoubleRewardGrantRef(grant);
    if (!ref)
      throw invalidGrant('Name a check-in or quest task reward to double.');
    return {
      kind: 'double',
      ref,
      refusalCode: 'REWARDED_ADS_DOUBLE_UNAVAILABLE',
    };
  }
  if (placementId === AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST) {
    const ref =
      grant === undefined
        ? ({ source: 'daily_checkin' } as const)
        : parseDoubleRewardGrantRef(grant);
    if (ref?.source !== 'daily_checkin') {
      throw invalidGrant("The check-in boost doubles today's check-in only.");
    }
    return {
      kind: 'double',
      ref,
      refusalCode: 'DAILY_CHECKIN_BOOST_UNAVAILABLE',
    };
  }
  throw new BadRequestException({
    code: 'REWARDED_ADS_UNKNOWN_PLACEMENT',
    message: 'Unknown rewarded-ad placement.',
  });
}

@Injectable()
export class RewardedAdsService {
  private readonly logger = new Logger(RewardedAdsService.name);
  /**
   * The settlement walk's place: after the last permit a run read when it
   * spent its page budget or was told to stop, or null (the oldest) once a
   * run reached the end. In memory only: a restart starts from the oldest,
   * which is safe (each write is keyed), and each worker keeps its own.
   */
  private settleResumeAfter: UnsettledCursor | null = null;
  /** Runs since the last one that started from the oldest. */
  private settleResumedRuns = 0;
  /**
   * Runs started, so a run told to stop can tell whether a later run has
   * started and taken over the walk's place (#9046 round 4).
   */
  private settleWalkRuns = 0;

  constructor(
    private readonly permits: RewardedAdPermitPort,
    private readonly pointService: PointService,
    private readonly ssv: RewardedAdsSsvVerifier,
    private readonly double: RewardedAdsDoubleService,
  ) {}

  /**
   * One permit (a nonce the ad carries as SSV `custom_data`). A double permit
   * is refused unless the named grant can be doubled right now (owned,
   * allowlisted, granted today, not reversed, not doubled); the SSV callback
   * checks all of it again before it mints.
   */
  async issuePermit(
    userId: string,
    placementId: string,
    now: Date = new Date(),
    grant?: unknown,
  ): Promise<RewardedAdPermitResult> {
    const userObjectId = this.requireUserObjectId(userId);
    const request = parsePermitRequest(placementId, grant);
    if (request.kind === 'double' && !isRewardedAdsDoubleEnabled()) {
      throw new NotFoundException({
        code: 'REWARDED_ADS_DISABLED',
        message: 'Not found',
      });
    }
    const { cap } = this.requireMintConfig();
    const dayKey = bangkokDayKey(now);

    let double: ResolvedDoubleGrant | null = null;
    if (request.kind === 'double') {
      const resolution = await this.double.resolve(
        userObjectId,
        request.ref,
        dayKey,
        this.requireDoubleMaxPoints(),
      );
      if (!resolution.ok) {
        throw new ForbiddenException({
          code: request.refusalCode,
          message: 'This reward cannot be doubled.',
        });
      }
      double = resolution.grant;
    }
    const placement = double
      ? AD_REWARD_PLACEMENT_DOUBLE_REWARD
      : AD_REWARD_PLACEMENT_DAILY_BONUS;
    const answer = (
      permit: Pick<PermitLike, 'permit_id' | 'expires_at'>,
      remainingToday: number,
    ): RewardedAdPermitResult => ({
      permitId: permit.permit_id,
      remainingToday,
      expiresAt: permit.expires_at.toISOString(),
      ...(double ? { rewardPoints: double.rewardPoints } : {}),
    });
    const sameRequest = (permit: PermitLike) =>
      permit.placement_id === placement &&
      (permit.grant_key ?? null) === (double?.identity ?? null);

    await this.expireStaleIssuedPermits(userObjectId, now);
    const consumed = await this.countConsumed(userObjectId, dayKey);
    const outstanding = await this.findOutstanding(userObjectId, now);
    if (outstanding && sameRequest(outstanding)) {
      return answer(outstanding, Math.max(0, cap - consumed - 1));
    }
    if (consumed >= cap) {
      throw new ForbiddenException({
        code: 'REWARDED_ADS_DAILY_CAP',
        message: 'Daily rewarded-ad cap reached.',
        remainingToday: 0,
      });
    }
    if (outstanding) {
      // A live permit for another placement or grant is replaced, never
      // reused: its ad would otherwise mint the wrong reward.
      await this.expirePermit(outstanding.permit_id);
    }

    const permitId = randomUUID();
    const expiresAt = new Date(now.getTime() + AD_REWARD_PERMIT_TTL_MS);
    const issued = await this.permits.issue({
      permit_id: permitId,
      user_id: userObjectId,
      placement_id: placement,
      status: 'issued',
      day_key: dayKey,
      expires_at: expiresAt,
      ...(double
        ? {
            grant_source: double.source,
            grant_key: double.identity,
            reward_points: double.rewardPoints,
          }
        : {}),
    });
    if (issued === 'duplicate') {
      const raced = await this.findOutstanding(userObjectId, now);
      if (raced && sameRequest(raced)) {
        return answer(raced, Math.max(0, cap - consumed - 1));
      }
      if (raced) {
        throw new ConflictException({
          code: 'REWARDED_ADS_PERMIT_BUSY',
          message: 'Another rewarded ad is starting. Please try again.',
        });
      }
      // The one-issued-permit fence refused this permit, yet no live permit
      // is there now (the one that won was consumed or expired meanwhile).
      // As before the move: an unanswered 500 that writes nothing. Only the
      // log line differs: it no longer carries the store's duplicate-key text.
      throw new Error('rewarded_ads_permit_refused_without_live_permit');
    }
    return answer(
      { permit_id: permitId, expires_at: expiresAt },
      cap - consumed - 1,
    );
  }

  async getStatus(userId: string, now: Date = new Date()) {
    const userObjectId = this.requireUserObjectId(userId);
    const { cap, points } = this.requireMintConfig();
    // Never rejects (a failed read is null), so it runs beside the permit reads.
    const earned = this.earnedPoints(userObjectId);
    const dayKey = bangkokDayKey(now);
    const consumed = await this.countConsumed(userObjectId, dayKey);
    const outstanding = await this.findOutstanding(userObjectId, now);
    // The last ad whose points were written (#9095): a consumed permit that
    // was refused, or is still being written, is no grant to the app.
    const last = await this.permits.findLastGranted(userObjectId);
    return {
      remainingToday: Math.max(0, cap - consumed - (outstanding ? 1 : 0)),
      lastGrantAt: last?.updatedAt?.toISOString() ?? null,
      dailyCap: cap,
      pointsPerAd: points,
      earnedPoints: await earned,
      double: await this.doubleStatus(userObjectId, now),
    };
  }

  /**
   * The member's rewarded-ad points so far: `ad_reward` rows only, so a
   * double (`daily_checkin_boost`, `quest_task_ad_double`) is not in it. Null
   * when the ledger read fails, logged, so the status and its Watch ads card
   * still answer.
   */
  private async earnedPoints(
    userObjectId: Types.ObjectId,
  ): Promise<number | null> {
    try {
      return await this.pointService.netPointsForAction(
        String(userObjectId),
        AD_REWARD_ACTION,
      );
    } catch (error) {
      // The error's class and Mongo code only (a maxTimeMS timeout is code
      // 50), never an id or the message.
      const name = error instanceof Error ? error.name : typeof error;
      const code = (error as { code?: unknown } | null)?.code;
      this.logger.warn(
        `rewarded_ads_earned_points_unavailable name=${name}${
          typeof code === 'number' ? ` code=${code}` : ''
        }`,
      );
      return null;
    }
  }

  async handleSsv(input: {
    queryString: string;
    now?: Date;
  }): Promise<RewardedAdSsvResult> {
    const now = input.now ?? new Date();
    let verified: VerifiedRewardedSsv;
    try {
      verified = await this.ssv.verify(input.queryString);
    } catch (error) {
      // Google expects 200 and retries anything else. A signed callback with
      // no permit can never mint, and the console's Verify URL check must
      // pass before SSV setup can finish, so answer it 200 with no mint.
      if (error instanceof RewardedAdsSsvError && error.code === 'no_permit') {
        this.logger.log('rewarded_ads_ssv_no_permit');
        return { ok: true, minted: false, reason: 'no_permit' };
      }
      throw error;
    }
    const ourAdUnits = parseRewardedAdUnitAllowlist();
    if (
      ourAdUnits.size > 0 &&
      !ourAdUnits.has(rewardedAdUnitKey(verified.ad_unit ?? ''))
    ) {
      throw new RewardedAdsSsvError(
        'foreign_ad_unit',
        'SSV callback ad unit is not one of ours.',
      );
    }
    let cap: number;
    let points: number;
    try {
      ({ cap, points } = this.requireMintConfig());
    } catch {
      return { ok: true, minted: false, reason: 'misconfigured' };
    }
    const permit = await this.permits.findByPermitId(verified.custom_data);
    if (!permit) {
      throw new RewardedAdsSsvError(
        'mismatch',
        'SSV callback permit is unknown.',
      );
    }
    if (String(permit.user_id) !== verified.user_id) {
      throw new RewardedAdsSsvError(
        'mismatch',
        'SSV callback user does not match permit.',
      );
    }
    const isDouble = permit.placement_id === AD_REWARD_PLACEMENT_DOUBLE_REWARD;
    if (isDouble && !isRewardedAdsDoubleEnabled()) {
      // The double's own brake: nothing it would pay is minted, replays included.
      return { ok: true, minted: false, reason: 'disabled' };
    }

    const idempotencyKey = adRewardIdempotencyKey(verified.transaction_id);
    if (
      permit.status === 'consumed' &&
      permit.ssv_transaction_id === verified.transaction_id
    ) {
      if (isDouble) return this.replayDouble(permit, verified.user_id, now);
      const refused = await this.storedRefusal(permit, idempotencyKey);
      if (refused) return this.refusalStands(refused);
      const credit = await this.callbackWrite(permit, now, (record) =>
        this.mintUnderMemberLock(
          verified.user_id,
          dailyRewardPoints(permit, points),
          AD_REWARD_ACTION,
          idempotencyKey,
          CALLBACK_REFUSALS,
          record,
        ),
      );
      if (credit !== 'paid') {
        return this.refusedCallback(permit.permit_id, credit, now);
      }
      await this.markSettled(permit.permit_id, now);
      return { ok: true, minted: true, replay: true };
    }
    if (permit.status === 'consumed') {
      return { ok: true, minted: false, reason: 'permit_consumed' };
    }
    if (
      permit.status === 'expired' ||
      permit.expires_at.getTime() <= now.getTime()
    ) {
      if (permit.status === 'issued') await this.expirePermit(permit.permit_id);
      return { ok: true, minted: false, reason: 'expired' };
    }

    const consumed = await this.countConsumed(permit.user_id, permit.day_key);
    if (consumed >= cap) {
      await this.expirePermit(permit.permit_id);
      return { ok: true, minted: false, reason: 'daily_cap' };
    }
    if (isDouble) return this.consumeDouble(permit, verified, now);

    const claimed = await this.permits.consumeDailyBonus(
      permit.permit_id,
      now,
      {
        ssvTransactionId: verified.transaction_id,
        pointIdempotencyKey: idempotencyKey,
        rewardPoints: points,
      },
    );
    if (!claimed) {
      const current = await this.permits.findByPermitId(permit.permit_id);
      if (
        current?.status === 'consumed' &&
        current.ssv_transaction_id === verified.transaction_id
      ) {
        const refused = await this.storedRefusal(current, idempotencyKey);
        if (refused) return this.refusalStands(refused);
        const credit = await this.callbackWrite(current, now, (record) =>
          this.mintUnderMemberLock(
            verified.user_id,
            dailyRewardPoints(current, points),
            AD_REWARD_ACTION,
            idempotencyKey,
            CALLBACK_REFUSALS,
            record,
          ),
        );
        if (credit !== 'paid') {
          return this.refusedCallback(current.permit_id, credit, now);
        }
        await this.markSettled(current.permit_id, now);
        return { ok: true, minted: true, replay: true };
      }
      return { ok: true, minted: false, reason: 'permit_consumed' };
    }

    const credit = await this.callbackWrite(permit, now, (record) =>
      this.mintUnderMemberLock(
        verified.user_id,
        points,
        AD_REWARD_ACTION,
        idempotencyKey,
        CALLBACK_REFUSALS,
        record,
      ),
    );
    if (credit !== 'paid') {
      return this.refusedCallback(permit.permit_id, credit, now);
    }
    await this.markSettled(permit.permit_id, now);
    return { ok: true, minted: true };
  }

  /**
   * The callback consumed a permit whose member the locked write refused:
   * merged into another account, closed (anonymized, or a deletion
   * scheduled), or gone. Nothing is paid, now or by the sweep, and the
   * refusal is logged without ids.
   *
   * A closure can be undone (a cancelled deletion), so the write stored a
   * closed refusal in its own transaction, under the member lock (#9095
   * follow-up): it is answered as final only because it is stored, and a
   * retry and the sweep read it back under the same lock, so neither can
   * pay past it. A merge or a missing member cannot be undone and a retry
   * refuses it again, so that mark stays best effort, after the write. A
   * refusal an earlier delivery stored stands (`stood`): nothing is written.
   */
  private async refusedCallback(
    permitId: string,
    refusal: Exclude<PermitCredit, 'paid'>,
    now: Date,
  ): Promise<RewardedAdSsvResult> {
    if (typeof refusal === 'object') return this.refusalStands(refusal.stood);
    if (refusal !== 'member_closed') {
      await this.markSettled(permitId, now, refusal);
    }
    this.logger.error(`rewarded_ads_ssv_unpaid reason=${refusal}`);
    return { ok: true, minted: false, reason: refusal };
  }

  /**
   * One locked write of the callback, handed the permit's record. When the
   * write could not store a closed member's refusal (a store error, or a
   * Postgres database that migration 0067 has not reached), nothing of it
   * committed, and the callback answers an error, logged without ids, so
   * Google retries: never a final refusal that no retry or sweep can read
   * back. No refusal was made then, so a later delivery decides again, as a
   * first delivery arriving then would.
   */
  private async callbackWrite<T>(
    permit: StoredRewardedAdPermit,
    now: Date,
    write: (record: PermitCreditRecord) => Promise<T>,
  ): Promise<T> {
    const record = this.creditRecord(permit, now);
    try {
      return await write(record);
    } catch (error) {
      if (!record.storeFailed(error)) throw error;
      this.logger.error(
        `rewarded_ads_ssv_refusal_unrecorded reason=member_closed ${describeError(error)}`,
      );
      throw new ServiceUnavailableException({
        code: 'REWARDED_ADS_REFUSAL_UNRECORDED',
        message: 'Rewarded ads are temporarily unavailable.',
      });
    }
  }

  /** A permit's record for one locked write at `now` (`PermitCreditRecord`). */
  private creditRecord(
    permit: StoredRewardedAdPermit,
    now: Date,
  ): PermitCreditRecord {
    return new PermitCreditRecord(
      this.permits,
      permit.permit_id,
      now,
      !markWaitsForReversalCheck(permit),
    );
  }

  /**
   * The refusal a retried callback of this permit must keep, or null (#9095,
   * the founder's rule of 12 Dec 2026: "a refusal is final"). A permit the
   * locked write refused stores its reason. A later delivery of the same ad
   * pays nothing, even when the member is no longer closed (a cancelled
   * deletion): the stored refusal stands. Points written under the permit's
   * key meanwhile still replay as paid, so a paid key is answered paid before
   * any refusal. Null when no refusal is stored: the retry writes again
   * under its key, and the write reads the permit's refusal once more under
   * the member lock, so one stored after this read stands too (#9095
   * follow-up). This read only spares a retry the lock.
   */
  private async storedRefusal(
    permit: StoredRewardedAdPermit,
    key: string,
  ): Promise<Exclude<LockedCredit, 'paid'> | null> {
    const reason = await this.permits.findSettledReason(permit.permit_id);
    if (!isRefusalReason(reason)) return null;
    if (await this.double.pointsWrittenUnder(key)) return null;
    return reason;
  }

  /** A retried callback answered with its permit's stored refusal: nothing written. */
  private refusalStands(
    reason: Exclude<LockedCredit, 'paid'>,
  ): RewardedAdSsvResult {
    this.logger.warn(`rewarded_ads_ssv_refusal_stands reason=${reason}`);
    return { ok: true, minted: false, reason };
  }

  /**
   * C1: finish every permit the callback consumed but may not have paid. The
   * callback consumes, then writes the points; a crash or a failed write in
   * between left a consumed permit with no points. Each consumed permit with a
   * ledger key, no settle mark and more than 10 minutes old is written again
   * under its own key and amount (no change where the points landed), then
   * marked. Ads off or misconfigured: nothing runs. Double off: doubles wait.
   * An aborted `signal` (the cron's bound passed) stops the run before its
   * next page read or permit. Unless a later run has started by then, the
   * stopped run keeps the walk's place after the last permit it tried, as a
   * run that spent its budget does, so the next run goes on past a slow
   * stretch instead of starting it again. A permit with no answer within
   * `permitMaxMs` counts as failed, and the run goes on to the next; once
   * its bound passes or the run is told to stop, that attempt starts no
   * reversal check and no mark after its write. A page read that fails
   * ends the run with its error, after keeping the walk's place after the
   * last permit the run tried, as a stopped run does.
   */
  async settleUnsettledPermits(
    now: Date = new Date(),
    limits: {
      pageSize?: number;
      maxPages?: number;
      signal?: AbortSignal;
      permitMaxMs?: number;
    } = {},
  ): Promise<RewardedAdsSettlementResult> {
    const result: RewardedAdsSettlementResult = {
      scanned: 0,
      settled: 0,
      final: 0,
      failed: 0,
      deferred: 0,
    };
    if (!isRewardedAdsEnabled()) return { ...result, skipped: 'disabled' };
    let points: number;
    try {
      ({ points } = this.requireMintConfig());
    } catch {
      return { ...result, skipped: 'misconfigured' };
    }
    this.settleWalkRuns += 1;
    const walkRun = this.settleWalkRuns;
    const pageSize = limits.pageSize ?? SETTLE_PAGE_SIZE;
    const maxPages = limits.maxPages ?? SETTLE_MAX_PAGES;
    const permitMaxMs = limits.permitMaxMs ?? SETTLE_PERMIT_MAX_MS;
    const doubleOn = isRewardedAdsDoubleEnabled();
    const before = new Date(now.getTime() - AD_REWARD_SETTLE_GRACE_MS);
    // Resume the walk where a run spent its budget: permits that stay unpaid
    // (a write that keeps failing, doubles while the double is off) then
    // never hold back the ones after them. Reaching the end sends the walk
    // back to the oldest. After SETTLE_RESUMES_BEFORE_RETRY resumed runs in a
    // row, one run retries from the oldest and keeps the walk's place.
    const retry =
      this.settleResumeAfter !== null &&
      this.settleResumedRuns >= SETTLE_RESUMES_BEFORE_RETRY;
    const resumeFrom = retry ? null : this.settleResumeAfter;
    let cursor = resumeFrom ?? SETTLE_FROM_OLDEST;
    let lastTried: UnsettledCursor | null = null;
    let reachedEnd = false;
    let stopped = false;
    const { signal } = limits;
    /**
     * Keeps the walk's place after `place` for the next run, unless a later
     * run has started and owns it, and counts this run among the resumed
     * ones. A retry from the oldest keeps the place where it was.
     */
    const keepWalkPlace = (place: UnsettledCursor | null) => {
      if (walkRun !== this.settleWalkRuns) return;
      if (!retry && place !== null) this.settleResumeAfter = place;
      this.settleResumedRuns =
        resumeFrom === null ? 0 : this.settleResumedRuns + 1;
    };
    for (let page = 0; page < maxPages; page += 1) {
      if (signal?.aborted) {
        stopped = true;
        break;
      }
      let permits: StoredRewardedAdPermit[];
      try {
        permits = await this.permits.findUnsettled(cursor, before, pageSize);
      } catch (error) {
        // A page read that failed (or hit its bound) ends the run. The pages
        // before it are done, so the next run goes on after the last permit
        // this one tried, not from where this run started (#9046 review).
        keepWalkPlace(lastTried);
        throw error;
      }
      for (const permit of permits) {
        if (signal?.aborted) break;
        result.scanned += 1;
        if (permit.updatedAt instanceof Date) {
          lastTried = {
            updatedAt: permit.updatedAt,
            permitId: permit.permit_id,
          };
        }
        if (
          permit.placement_id === AD_REWARD_PLACEMENT_DOUBLE_REWARD &&
          !doubleOn
        ) {
          result.deferred += 1;
          continue;
        }
        try {
          result[
            await settleWithin(
              (attempt) => this.settlePermit(permit, points, now, attempt),
              permitMaxMs,
              signal,
            )
          ] += 1;
        } catch (error) {
          result.failed += 1;
          this.logger.warn(
            `rewarded_ads_settlement_failed ${describeError(error)}`,
          );
        }
      }
      if (signal?.aborted) {
        stopped = true;
        break;
      }
      const last = permits[permits.length - 1];
      if (permits.length < pageSize || !(last?.updatedAt instanceof Date)) {
        reachedEnd = true;
        break;
      }
      cursor = { updatedAt: last.updatedAt, permitId: last.permit_id };
    }
    if (stopped) {
      // The cron gave up on this run and freed its guard. Until a later run
      // starts, this one still owns the walk's place: it keeps it after the
      // last permit it tried (a retry run keeps it where it was) and counts
      // itself, so a run that is always stopped never sends every next run
      // back to the same slow stretch, and the retry from the oldest still
      // comes round. A later run that has started owns the place, so this
      // one leaves it alone (#9046 round 4).
      keepWalkPlace(lastTried);
      result.stopped = 'deadline';
      this.logger.warn(
        `rewarded_ads_settlement_stopped scanned=${result.scanned} settled=${result.settled} final=${result.final} failed=${result.failed} deferred=${result.deferred}`,
      );
      return result;
    }
    if (reachedEnd) this.settleResumeAfter = null;
    else if (!retry) this.settleResumeAfter = cursor;
    this.settleResumedRuns =
      resumeFrom === null ? 0 : this.settleResumedRuns + 1;
    if (result.scanned > 0) {
      this.logger.log(
        `rewarded_ads_settlement scanned=${result.scanned} settled=${result.settled} final=${result.final} failed=${result.failed} deferred=${result.deferred}`,
      );
    }
    return result;
  }

  /**
   * One sweep permit: write its points again under its own key, then mark it.
   * A key already bound to another amount, a double with no amount, or a
   * member merged into another account, closed (anonymized or a deletion
   * scheduled) or gone since the callback consumed the permit can never be
   * paid here: marked final, logged without ids. The write takes the member
   * lock with NOT_MERGED and refuses a closed member on the locked row, so it
   * never lands on a merged or closed account; a key already paid still
   * replays first. A quest double paid here whose member was merged before
   * its reversal check could be trusted is marked final too
   * (`double_reversal_unverified`): its points stand, logged for review.
   * A refusal a retried callback stored stands (#9095 review): nothing is
   * written over it, even for a member open again by then, and the callback
   * has logged it already. The write reads it again under the member lock,
   * in its own transaction, so a refusal stored after the re-read here (by a
   * deletion then cancelled before the locked write) stands too (#9095
   * follow-up). A closed member's refusal is stored by the write itself, and
   * a daily permit or a double with no reversal check is marked paid by it:
   * no mark is written after it then, so none can count a settled permit
   * failed (#9164 review). Once `attempt` aborts (the permit's bound passed,
   * or the run was told to stop), it starts no write, reversal check or mark
   * after the read or write under way. A late first read thus stores no
   * refusal for a run that has counted the permit failed (#9164 review), and
   * a quest double stays unmarked, so a later run replays its key and runs
   * its check. A closed member's refusal that a write under way
   * stored after the bound passed is final all the same, and no later run
   * picks the permit up: the run still counts it failed, but logs it as
   * final with `late=true`, so it is found for review (#9164 review). So
   * does a write that threw after its refusal committed, its answer lost
   * (`logRefusalOfAWriteThatThrew`): the one step it takes after a stop is
   * that read of the permit's stored reason, which writes nothing.
   */
  private async settlePermit(
    permit: StoredRewardedAdPermit,
    todaysRate: number,
    now: Date,
    attempt?: AbortSignal,
  ): Promise<'settled' | 'final'> {
    const stored = await this.permits.findSettledReason(permit.permit_id);
    if (isRefusalReason(stored)) return this.settlementRefusalStands(stored);
    assertAttemptGoesOn(attempt);
    const userId = String(permit.user_id);
    const record = this.creditRecord(permit, now);
    let reason: PermitSettledReason | null = null;
    try {
      if (permit.placement_id === AD_REWARD_PLACEMENT_DOUBLE_REWARD) {
        const repaid = await this.repayDouble(
          permit,
          userId,
          SWEEP_REFUSALS,
          record,
          attempt,
        );
        if (typeof repaid === 'object') {
          return this.settlementRefusalStands(repaid.stood);
        }
        if (repaid === 'incomplete') reason = 'double_incomplete';
        else if (repaid === 'reversal_unverified') {
          reason = 'double_reversal_unverified';
        } else if (repaid !== 'paid') reason = repaid;
      } else {
        const credit = await this.mintUnderMemberLock(
          userId,
          dailyRewardPoints(permit, todaysRate),
          AD_REWARD_ACTION,
          permit.point_idempotency_key ?? '',
          SWEEP_REFUSALS,
          record,
        );
        if (typeof credit === 'object') {
          return this.settlementRefusalStands(credit.stood);
        }
        if (credit !== 'paid') reason = credit;
      }
    } catch (error) {
      if (!isPointKeyConflict(error)) {
        await this.logRefusalOfAWriteThatThrew(
          permit.permit_id,
          record,
          attempt,
        );
        throw error;
      }
      reason = 'key_conflict';
    }
    if (attempt?.aborted && reason !== null && record.settled(reason)) {
      this.logger.error(
        `rewarded_ads_settlement_final reason=${reason} late=true`,
      );
    }
    assertAttemptGoesOn(attempt);
    if (!record.settled(reason)) {
      await this.permits.markSettled(permit.permit_id, now, reason, null);
    }
    if (reason === null) return 'settled';
    this.logger.error(`rewarded_ads_settlement_final reason=${reason}`);
    return 'final';
  }

  /**
   * A write that threw may still have committed: its COMMIT reply can be
   * lost after the database took it. A closed member's refusal it stored is
   * then final, and no later run reads the permit again, so nothing else
   * would log it (#9164 review). After a write that threw having stored that
   * refusal in its own transaction, the permit's stored reason is read back,
   * and the refusal is logged as final only when the store holds it, with
   * `late=true` once the attempt was stopped, as a write that answered would
   * log it. The read writes nothing, so it runs after a stop too: it decides
   * only whether a refusal the store already holds is logged. What the
   * attempt stored proves nothing alone: it may have rolled back. The run
   * still counts the permit failed, and nothing is written or tried again.
   * A read back that fails too is logged without ids, and the refusal then
   * goes unlogged; the store still holds it.
   */
  private async logRefusalOfAWriteThatThrew(
    permitId: string,
    record: PermitCreditRecord,
    attempt: AbortSignal | undefined,
  ): Promise<void> {
    if (!record.settled('member_closed')) return;
    let stored: PermitSettledReason | null;
    try {
      stored = await this.permits.findSettledReason(permitId);
    } catch (error) {
      this.logger.warn(
        `rewarded_ads_settlement_state_unread ${describeError(error)}`,
      );
      return;
    }
    if (stored !== 'member_closed') return;
    this.logger.error(
      `rewarded_ads_settlement_final reason=${stored}${
        attempt?.aborted ? ' late=true' : ''
      }`,
    );
  }

  /**
   * A refusal the permit stored stands: the sweep writes nothing over it,
   * and the callback that stored it has logged it already.
   */
  private settlementRefusalStands(
    reason: Exclude<LockedCredit, 'paid'>,
  ): 'final' {
    this.logger.warn(`rewarded_ads_settlement_refusal_stands reason=${reason}`);
    return 'final';
  }

  /**
   * Record that a permit's points are written (or refused, with `reason`),
   * so the sweep leaves it. Best effort: a permit left unmarked is only
   * written again under its own key (no change) and marked by the sweep.
   */
  private async markSettled(
    permitId: string,
    at: Date,
    reason?: PermitSettledReason,
  ): Promise<void> {
    try {
      await this.permits.markSettled(permitId, at, reason ?? null, null);
    } catch (error) {
      this.logger.warn(
        `rewarded_ads_settle_mark_failed ${describeError(error)}`,
      );
    }
  }

  /**
   * Mint a double: re-resolve the grant on the permit's own Bangkok day (a
   * permit issued at 23:55 still pays after midnight, against that day's cap),
   * consume the permit with the amount fixed, then write one Point row under
   * the grant's double key. Two fences keep a grant to one double whatever
   * races: one consumed permit per `grant_key` (unique index) and one ledger
   * row per idempotency key.
   */
  private async consumeDouble(
    permit: StoredRewardedAdPermit,
    verified: { transaction_id: string; user_id: string },
    now: Date,
  ): Promise<RewardedAdSsvResult> {
    const maxPoints = parseRewardedAdsDoubleMaxPoints();
    if (maxPoints === null) {
      return { ok: true, minted: false, reason: 'misconfigured' };
    }
    const ref = grantRefFromIdentity(
      permit.grant_source,
      permit.grant_key,
      String(permit.user_id),
    );
    const resolution = ref
      ? await this.double.resolve(
          permit.user_id,
          ref,
          permit.day_key,
          maxPoints,
        )
      : null;
    if (!resolution?.ok || resolution.grant.identity !== permit.grant_key) {
      await this.expirePermit(permit.permit_id);
      return {
        ok: true,
        minted: false,
        reason:
          resolution?.ok === false && resolution.reason === 'already_doubled'
            ? 'already_doubled'
            : 'grant_ineligible',
      };
    }
    const grant = resolution.grant;

    const claimed = await this.permits.consumeDouble(permit.permit_id, now, {
      ssvTransactionId: verified.transaction_id,
      pointIdempotencyKey: grant.doubleLedgerKey,
      rewardPoints: grant.rewardPoints,
    });
    if (claimed.outcome === 'duplicate') {
      // Another permit for this grant was consumed first: it is doubled.
      await this.expirePermit(permit.permit_id);
      return { ok: true, minted: false, reason: 'already_doubled' };
    }
    if (claimed.outcome === 'not_issued') {
      const current = await this.permits.findByPermitId(permit.permit_id);
      if (
        current?.status === 'consumed' &&
        current.ssv_transaction_id === verified.transaction_id
      ) {
        return this.replayDouble(current, verified.user_id, now);
      }
      return { ok: true, minted: false, reason: 'permit_consumed' };
    }

    const credit = await this.callbackWrite(permit, now, (record) =>
      this.mintUnderMemberLock(
        verified.user_id,
        grant.rewardPoints,
        grant.action,
        grant.doubleLedgerKey,
        CALLBACK_REFUSALS,
        record,
      ),
    );
    if (credit !== 'paid') {
      return this.refusedCallback(permit.permit_id, credit, now);
    }
    const unverified =
      grant.source === 'quest_task' &&
      (await this.reverseDoubleAfterMint(permit.user_id, grant.identity)) ===
        'unverified';
    if (unverified) {
      this.logger.error('rewarded_ads_double_reversal_unverified');
    }
    await this.markSettled(
      permit.permit_id,
      now,
      unverified ? 'double_reversal_unverified' : undefined,
    );
    return { ok: true, minted: true };
  }

  /** Google retried a callback this permit already consumed: same row, same amount. */
  private async replayDouble(
    permit: StoredRewardedAdPermit,
    userId: string,
    now: Date,
  ): Promise<RewardedAdSsvResult> {
    const key = permit.point_idempotency_key;
    const refused = key ? await this.storedRefusal(permit, key) : null;
    if (refused) return this.refusalStands(refused);
    const repaid = await this.callbackWrite(permit, now, (record) =>
      this.repayDouble(permit, userId, CALLBACK_REFUSALS, record),
    );
    if (repaid === 'incomplete') {
      this.logger.error('rewarded_ads_double_replay_incomplete');
      return { ok: true, minted: false, reason: 'permit_consumed' };
    }
    if (repaid === 'reversal_unverified') {
      this.logger.error('rewarded_ads_double_reversal_unverified');
    } else if (repaid !== 'paid') {
      return this.refusedCallback(permit.permit_id, repaid, now);
    }
    await this.markSettled(
      permit.permit_id,
      now,
      repaid === 'reversal_unverified'
        ? 'double_reversal_unverified'
        : undefined,
    );
    return { ok: true, minted: true, replay: true };
  }

  /**
   * Write a consumed double's points again from what its permit stored (the
   * same row and amount), then reverse it if its quest task reward was.
   * `incomplete` when the permit lacks the amount, key or source to do so.
   * The write takes the member lock (`mintUnderMemberLock`), so it also
   * answers a member it refuses, with nothing written.
   * `reversal_unverified`: paid, but a merge landed before the reversal check
   * could be trusted. A sweep attempt passes its `attempt` signal: aborted by
   * the time the write answers, it starts no reversal check and throws
   * `SettleAttemptStoppedError` (the callback passes none).
   */
  private async repayDouble(
    permit: StoredRewardedAdPermit,
    userId: string,
    refusals: MemberLockedCreditRefusals,
    record: PermitCreditRecord,
    attempt?: AbortSignal,
  ): Promise<'incomplete' | PermitCredit | 'reversal_unverified'> {
    const points = permit.reward_points;
    const key = permit.point_idempotency_key;
    const source = permit.grant_source;
    if (
      !Number.isSafeInteger(points) ||
      (points as number) < 1 ||
      !key ||
      !isDoubleRewardSource(source)
    ) {
      return 'incomplete';
    }
    const credit = await this.mintUnderMemberLock(
      userId,
      points as number,
      DOUBLE_REWARD_ACTIONS[source],
      key,
      refusals,
      record,
    );
    if (credit !== 'paid') return credit;
    if (source === 'quest_task' && permit.grant_key)
      assertAttemptGoesOn(attempt);
    if (
      source === 'quest_task' &&
      permit.grant_key &&
      (await this.reverseDoubleAfterMint(permit.user_id, permit.grant_key)) ===
        'unverified'
    ) {
      return 'reversal_unverified';
    }
    return 'paid';
  }

  /** Offers for the app; never able to fail the daily-bonus status. */
  private async doubleStatus(
    userObjectId: Types.ObjectId,
    now: Date,
  ): Promise<RewardedAdsDoubleStatus> {
    if (!isRewardedAdsDoubleEnabled()) return null;
    const maxPoints = parseRewardedAdsDoubleMaxPoints();
    if (maxPoints === null) return null;
    try {
      return {
        maxPoints,
        offers: await this.double.listOffers(userObjectId, now, maxPoints),
      };
    } catch {
      this.logger.warn('rewarded_ads_double_offers_unavailable');
      return null;
    }
  }

  /**
   * Every rewarded-ad points write, the callback's and the sweep's (#9046):
   * a key already paid replays first; a new row locks the member with
   * NOT_MERGED and refuses any merge pointer, then a refusal the permit's
   * `record` already holds (`stood`), and a closed member when
   * `refusals.closed`, whose refusal the record stores under the lock. A
   * refused or missing member is answered, never written; a new row commits
   * with the record's paid mark (#9095 follow-up).
   */
  private async mintUnderMemberLock(
    userId: string,
    points: number,
    action: string,
    idempotencyKey: string,
    refusals: MemberLockedCreditRefusals,
    record: PermitCreditRecord,
  ): Promise<PermitCredit> {
    const outcome = await this.pointService.addPointsUnderMemberLock(
      userId,
      points,
      AD_REWARD_CONVERSION_ID,
      action,
      idempotencyKey,
      { ...refusals, record },
    );
    if (outcome === 'merged') return 'member_merged';
    if (outcome === 'closed') return 'member_closed';
    if (outcome === 'missing') return 'member_missing';
    if (outcome === 'refused') {
      // The store answers `refused` only once the record read a refusal.
      if (record.stood === null) {
        throw new Error('rewarded_ads_refusal_not_read');
      }
      return { stood: record.stood };
    }
    if (outcome === 'replayed') record.replayed();
    return 'paid';
  }

  /**
   * #4012: a double minted after its quest task reward was reversed is reversed
   * at once. Only the call that wrote the reversal row logs, and only the event
   * is logged, never an id.
   *
   * The check reads the award on the member the double paid. A merge that
   * lands after the paying write moves this month's points rows, the award
   * among them, to the kept account, and the check then finds none (#9046
   * review). A merge pointer is set for good, so a member still unmerged after
   * the check was unmerged during it: `checked`. Merged by then: `unverified`,
   * for an operator to review on the kept account (the award's key names the
   * closed account, so reading it there is the merge work's, slice B2).
   */
  private async reverseDoubleAfterMint(
    member: Types.ObjectId,
    identity: string,
  ): Promise<'checked' | 'unverified'> {
    const { created } = await this.double.reverseDoubleIfAwardReversed(
      member,
      identity,
    );
    if (created) this.logger.warn('rewarded_ads_double_reversed_after_mint');
    return (await this.pointService.memberMergeState(String(member))) ===
      'merged'
      ? 'unverified'
      : 'checked';
  }

  private findOutstanding(userId: Types.ObjectId, now: Date) {
    return this.permits.findOutstanding(userId, now);
  }

  private expirePermit(permitId: string) {
    return this.permits.expire(permitId);
  }

  private expireStaleIssuedPermits(userId: Types.ObjectId, now: Date) {
    return this.permits.expireStale(userId, now);
  }

  private countConsumed(userId: Types.ObjectId, dayKey: string) {
    return this.permits.countConsumedOnDay(userId, dayKey);
  }

  private requireUserObjectId(userId: string): Types.ObjectId {
    if (!userId || !isValidObjectId(userId)) {
      throw new UnauthorizedException('Missing authenticated user');
    }
    return new Types.ObjectId(userId);
  }

  private requireMintConfig(): { points: number; cap: number } {
    const points = parseRewardedAdsPoints();
    const cap = parseRewardedAdsDailyCap();
    if (points == null || cap == null) {
      throw new ServiceUnavailableException({
        code: 'REWARDED_ADS_MISCONFIGURED',
        message: 'Rewarded ads are temporarily unavailable.',
      });
    }
    return { points, cap };
  }

  private requireDoubleMaxPoints(): number {
    const maxPoints = parseRewardedAdsDoubleMaxPoints();
    if (maxPoints === null) {
      throw new ServiceUnavailableException({
        code: 'REWARDED_ADS_MISCONFIGURED',
        message: 'Rewarded ads are temporarily unavailable.',
      });
    }
    return maxPoints;
  }
}
