import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { DailyCheckinBoost } from '@gogocash/contracts';
import { Model, Types } from 'mongoose';

import { pointLedgerKeyFilter } from 'src/point/point-ledger-idempotency';
import { Point } from 'src/point/schemas/point.schema';
import { bangkokDayKey, nextBangkokDayStart } from 'src/utils/bangkok-day';

import { reverseQuestTaskAdDouble } from './ad-double-reversal';
import {
  DOUBLEABLE_SOURCE_ACTIONS,
  DOUBLE_REWARD_ACTIONS,
  dailyCheckinGrantLedgerKey,
  doubleRewardLedgerKey,
  doubleRewardPoints,
  isRewardedAdsDoubleEnabled,
  parseQuestTaskAwardKey,
  parseRewardedAdsDoubleMaxPoints,
  questTaskGrantIdentity,
  type DoubleRewardGrantRef,
  type DoubleRewardSource,
} from './rewarded-ads-double';
import {
  isRewardedAdsEnabled,
  parseRewardedAdsDailyCap,
} from './rewarded-ads-enabled';
import {
  RewardedAdPermit,
  type RewardedAdPermitDocument,
} from './schemas/rewarded-ad-permit.schema';

/** A grant that may be doubled now, and what the double books. */
export type ResolvedDoubleGrant = {
  readonly source: DoubleRewardSource;
  /** One double per identity (`rewarded-ads-double.ts`). */
  readonly identity: string;
  /** The source grant's own Point idempotency key. */
  readonly ledgerKey: string;
  readonly basePoints: number;
  readonly rewardPoints: number;
  readonly action: string;
  readonly doubleLedgerKey: string;
};

export type DoubleRewardRefusal =
  | 'not_found'
  | 'not_today'
  | 'reversed'
  | 'nothing_to_double'
  | 'already_doubled';

export type DoubleRewardResolution =
  | { readonly ok: true; readonly grant: ResolvedDoubleGrant }
  | { readonly ok: false; readonly reason: DoubleRewardRefusal };

export type DoubleRewardOffer =
  | { readonly source: 'daily_checkin'; readonly points: number }
  | {
      readonly source: 'quest_task';
      readonly questId: string;
      readonly taskKey: string;
      readonly points: number;
    };

type LedgerRow = {
  user_id?: unknown;
  point?: unknown;
  type?: unknown;
  action?: unknown;
  idempotency_key?: unknown;
  createdAt?: unknown;
};

/** Grant candidates read per member per day; far above any real day. */
const OFFER_SCAN_LIMIT = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

function sameMember(row: LedgerRow, member: Types.ObjectId): boolean {
  return row.user_id != null && String(row.user_id) === member.toHexString();
}

function positiveInteger(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

/**
 * Reads the points ledger and the permit store for the rewarded-ad double. It
 * writes only a double's reversal (`reverseQuestTaskAdDouble`). The SSV handler
 * in `RewardedAdsService` is the only mint; it re-resolves the grant through
 * `resolve` at mint time.
 *
 * Exported through `RewardedAdsDoubleModule` so the Daily Rewards status can
 * report its `boost` from the same rules that pay it.
 */
@Injectable()
export class RewardedAdsDoubleService {
  private readonly logger = new Logger(RewardedAdsDoubleService.name);

  constructor(
    @InjectModel(Point.name)
    private readonly pointModel: Model<Point>,
    @InjectModel(RewardedAdPermit.name)
    private readonly permitModel: Model<RewardedAdPermitDocument>,
  ) {}

  /**
   * The grant `ref` names for `member`, if it may be doubled on `dayKey`. The
   * ledger key is derived from the session member, so a member can only ever
   * reach their own grants; the row's owner is checked as well.
   */
  async resolve(
    member: Types.ObjectId,
    ref: DoubleRewardGrantRef,
    dayKey: string,
    maxPoints: number,
  ): Promise<DoubleRewardResolution> {
    const memberHex = member.toHexString();
    const found =
      ref.source === 'daily_checkin'
        ? await this.findCheckinGrant(member, memberHex, dayKey)
        : await this.findQuestTaskGrant(
            member,
            questTaskGrantIdentity(ref.questId, ref.taskKey, memberHex),
            dayKey,
          );
    if (found.ok === false) return { ok: false, reason: found.reason };
    const { identity, ledgerKey, basePoints } = found;
    const rewardPoints = doubleRewardPoints(ref.source, basePoints, maxPoints);
    if (rewardPoints <= 0) return { ok: false, reason: 'nothing_to_double' };
    if (await this.isDoubled(identity)) {
      return { ok: false, reason: 'already_doubled' };
    }
    return {
      ok: true,
      grant: {
        source: ref.source,
        identity,
        ledgerKey,
        basePoints,
        rewardPoints,
        action: DOUBLE_REWARD_ACTIONS[ref.source],
        doubleLedgerKey: doubleRewardLedgerKey(identity),
      },
    };
  }

  /** Doubled already: the double's row exists, or a permit for it was consumed. */
  async isDoubled(identity: string): Promise<boolean> {
    const minted = await this.pointModel
      .findOne(pointLedgerKeyFilter(doubleRewardLedgerKey(identity)))
      .lean()
      .exec();
    if (minted) return true;
    const consumed = await this.permitModel
      .findOne({ grant_key: identity, status: 'consumed' })
      .exec();
    return consumed !== null;
  }

  /**
   * Every grant `member` could double today, for `GET /ads/rewarded/status`.
   * Whether an ad slot is left is the status's own `remainingToday`.
   */
  async listOffers(
    member: Types.ObjectId,
    now: Date,
    maxPoints: number,
  ): Promise<DoubleRewardOffer[]> {
    const memberHex = member.toHexString();
    const dayKey = bangkokDayKey(now);
    const dayEnd = nextBangkokDayStart(now);
    const dayStart = new Date(dayEnd.getTime() - DAY_MS);
    const rows = (await this.pointModel
      .find({
        user_id: member,
        type: 'add',
        action: {
          $in: [
            DOUBLEABLE_SOURCE_ACTIONS.daily_checkin,
            DOUBLEABLE_SOURCE_ACTIONS.quest_task,
          ],
        },
        createdAt: { $gte: dayStart, $lt: dayEnd },
      })
      .sort({ createdAt: -1 })
      .limit(OFFER_SCAN_LIMIT)
      .lean()
      .exec()) as LedgerRow[];

    type Candidate = {
      offer: DoubleRewardOffer;
      identity: string;
      ledgerKey: string;
      epoch: number;
    };
    const candidates = new Map<string, Candidate>();
    const checkinKey = dailyCheckinGrantLedgerKey(memberHex, dayKey);
    for (const row of rows) {
      if (!sameMember(row, member)) continue;
      const basePoints = positiveInteger(row.point);
      if (basePoints === null) continue;
      if (
        row.action === DOUBLEABLE_SOURCE_ACTIONS.daily_checkin &&
        row.idempotency_key === checkinKey
      ) {
        const points = doubleRewardPoints(
          'daily_checkin',
          basePoints,
          maxPoints,
        );
        if (points > 0) {
          candidates.set(checkinKey, {
            offer: { source: 'daily_checkin', points },
            identity: checkinKey,
            ledgerKey: checkinKey,
            epoch: 0,
          });
        }
        continue;
      }
      if (row.action !== DOUBLEABLE_SOURCE_ACTIONS.quest_task) continue;
      const parsed = parseQuestTaskAwardKey(row.idempotency_key, memberHex);
      if (!parsed) continue;
      const existing = candidates.get(parsed.identity);
      if (existing && existing.epoch >= parsed.epoch) continue;
      const points = doubleRewardPoints('quest_task', basePoints, maxPoints);
      if (points <= 0) continue;
      candidates.set(parsed.identity, {
        offer: {
          source: 'quest_task',
          questId: parsed.questId,
          taskKey: parsed.taskKey,
          points,
        },
        identity: parsed.identity,
        ledgerKey: row.idempotency_key as string,
        epoch: parsed.epoch,
      });
    }
    if (candidates.size === 0) return [];

    const list = [...candidates.values()];
    const [reversed, minted, consumed] = await Promise.all([
      this.pointModel
        .find({
          idempotency_key: {
            $in: list
              .filter((candidate) => candidate.offer.source === 'quest_task')
              .map((candidate) => `${candidate.ledgerKey}:compensation`),
            $type: 'string',
          },
        })
        .lean()
        .exec() as Promise<LedgerRow[]>,
      this.pointModel
        .find({
          idempotency_key: {
            $in: list.map((candidate) =>
              doubleRewardLedgerKey(candidate.identity),
            ),
            $type: 'string',
          },
        })
        .lean()
        .exec() as Promise<LedgerRow[]>,
      this.permitModel
        .find({
          grant_key: { $in: list.map((candidate) => candidate.identity) },
          status: 'consumed',
        })
        .lean()
        .exec() as Promise<{ grant_key?: unknown }[]>,
    ]);
    const reversedKeys = new Set(
      reversed.map((row) => String(row.idempotency_key)),
    );
    const doubled = new Set<string>([
      ...minted.map((row) => String(row.idempotency_key)),
      ...consumed.map((permit) =>
        doubleRewardLedgerKey(String(permit.grant_key)),
      ),
    ]);
    return list
      .filter(
        (candidate) =>
          !reversedKeys.has(`${candidate.ledgerKey}:compensation`) &&
          !doubled.has(doubleRewardLedgerKey(candidate.identity)),
      )
      .map((candidate) => candidate.offer);
  }

  /**
   * The Daily Rewards status `boost` (contract D4): `null` unless both
   * rewarded-ad switches are on and configured; otherwise what doubling
   * today's check-in pays, whether it is offered now (today claimed, not yet
   * doubled, an ad slot left under the shared daily cap) and whether it is
   * already claimed. Never throws: a read failure answers `null`, so the
   * boost can never fail a check-in status or claim.
   */
  async dailyCheckinBoost(input: {
    userId: Types.ObjectId;
    dayKey: string;
    claimedToday: boolean;
    basePoints: number;
  }): Promise<DailyCheckinBoost | null> {
    if (!isRewardedAdsEnabled() || !isRewardedAdsDoubleEnabled()) return null;
    const maxPoints = parseRewardedAdsDoubleMaxPoints();
    const cap = parseRewardedAdsDailyCap();
    if (maxPoints === null || cap === null) return null;
    try {
      const points = doubleRewardPoints(
        'daily_checkin',
        input.basePoints,
        maxPoints,
      );
      if (!input.claimedToday || points <= 0) {
        return { available: false, points, claimed: false };
      }
      const identity = dailyCheckinGrantLedgerKey(
        input.userId.toHexString(),
        input.dayKey,
      );
      if (await this.isDoubled(identity)) {
        return { available: false, points, claimed: true };
      }
      const consumedToday = await this.permitModel.countDocuments({
        user_id: input.userId,
        status: 'consumed',
        day_key: input.dayKey,
      });
      return { available: consumedToday < cap, points, claimed: false };
    } catch {
      this.logger.warn('rewarded_ads_double_boost_unavailable');
      return null;
    }
  }

  private async findCheckinGrant(
    member: Types.ObjectId,
    memberHex: string,
    dayKey: string,
  ): Promise<
    | { ok: true; identity: string; ledgerKey: string; basePoints: number }
    | { ok: false; reason: DoubleRewardRefusal }
  > {
    const ledgerKey = dailyCheckinGrantLedgerKey(memberHex, dayKey);
    const row = (await this.pointModel
      .findOne(pointLedgerKeyFilter(ledgerKey))
      .lean()
      .exec()) as LedgerRow | null;
    const basePoints = row ? positiveInteger(row.point) : null;
    if (
      !row ||
      !sameMember(row, member) ||
      row.type !== 'add' ||
      row.action !== DOUBLEABLE_SOURCE_ACTIONS.daily_checkin ||
      basePoints === null
    ) {
      return { ok: false, reason: 'not_found' };
    }
    return { ok: true, identity: ledgerKey, ledgerKey, basePoints };
  }

  /**
   * The member's current award for a plain quest task: the highest-epoch
   * `quest_task_v2` add row under `{identity}:epoch:`, and whether that epoch
   * was reversed (a `:compensation` row exists for it). Null when there is none.
   */
  private async currentQuestTaskAward(
    member: Types.ObjectId,
    identity: string,
  ): Promise<{ row: LedgerRow; ledgerKey: string; reversed: boolean } | null> {
    const prefix = `${identity}:epoch:`;
    const rows = (await this.pointModel
      .find({
        idempotency_key: {
          $gte: prefix,
          $lt: `${prefix}\uffff`,
          $type: 'string',
        },
        user_id: member,
      })
      .lean()
      .exec()) as LedgerRow[];
    const memberHex = member.toHexString();
    let award: { row: LedgerRow; epoch: number } | null = null;
    for (const row of rows) {
      const parsed = parseQuestTaskAwardKey(row.idempotency_key, memberHex);
      if (
        !parsed ||
        parsed.identity !== identity ||
        row.type !== 'add' ||
        row.action !== DOUBLEABLE_SOURCE_ACTIONS.quest_task ||
        !sameMember(row, member)
      ) {
        continue;
      }
      if (!award || parsed.epoch > award.epoch)
        award = { row, epoch: parsed.epoch };
    }
    if (!award) return null;
    const ledgerKey = award.row.idempotency_key as string;
    const reversed = rows.some(
      (row) => row.idempotency_key === `${ledgerKey}:compensation`,
    );
    return { row: award.row, ledgerKey, reversed };
  }

  /**
   * The member's current award for a plain quest task, when it may be doubled
   * on `dayKey`: granted that day and not reversed.
   */
  private async findQuestTaskGrant(
    member: Types.ObjectId,
    identity: string,
    dayKey: string,
  ): Promise<
    | { ok: true; identity: string; ledgerKey: string; basePoints: number }
    | { ok: false; reason: DoubleRewardRefusal }
  > {
    const award = await this.currentQuestTaskAward(member, identity);
    if (!award) return { ok: false, reason: 'not_found' };
    if (award.reversed) return { ok: false, reason: 'reversed' };
    const grantedAt = award.row.createdAt;
    if (!(grantedAt instanceof Date) || bangkokDayKey(grantedAt) !== dayKey) {
      return { ok: false, reason: 'not_today' };
    }
    const basePoints = positiveInteger(award.row.point);
    if (basePoints === null) return { ok: false, reason: 'not_found' };
    return { ok: true, identity, ledgerKey: award.ledgerKey, basePoints };
  }

  /**
   * #4012: a double minted after its quest task reward was already reversed is
   * reversed at once. The award is read with the rules `findQuestTaskGrant`
   * uses, without the day check, and the double is reversed only when that
   * award carries a reversal.
   */
  async reverseDoubleIfAwardReversed(
    member: Types.ObjectId,
    identity: string,
  ): Promise<{ reversed: boolean; points: number; created: boolean }> {
    const award = await this.currentQuestTaskAward(member, identity);
    if (!award?.reversed) {
      return { reversed: false, points: 0, created: false };
    }
    return reverseQuestTaskAdDouble({
      pointModel: this.pointModel,
      awardIdentity: identity,
    });
  }
}
