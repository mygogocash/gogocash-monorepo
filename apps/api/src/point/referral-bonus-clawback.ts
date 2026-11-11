import type { Model } from 'mongoose';
import mongoose, { Types } from 'mongoose';

import {
  CANONICAL_APPROVED_CONVERSION_STATUS,
  approvedConversionStatusMongoMatch,
  canonicalConversionStatus,
  isRejectedConversionStatus,
} from 'src/common/conversion-status';
import { hasOpenPartnerReversal } from 'src/common/partner-reversal';
import {
  lineEffectHash,
  lineEffectOf,
  memberIdOf,
  writeLineOnce,
  type ReversalLineStore,
} from 'src/withdraw/partner-reversal-line';
import type { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';

import {
  friendOrderFor,
  readFriendOrders,
  wonCompareAndSet,
} from './referral-bonus-settle';
import { referralDispatchErrorKind } from './referral-bonus-sweep';
import type { ReferralPayout } from './schemas/referral-payout.schema';

/**
 * 18B (#4812, founder decisions 31 Oct 2026, precedent R111): the nightly
 * referral bonus clawback, right after the settle step. A paid (approved) bonus
 * is taken back when the friend's order that earned it ends rejected or carries
 * an open partner reversal (#3107 D3-B), and given back when that reversal is
 * restored. The bonus keeps its status (statuses only move forward). The
 * take-back is a `walletadjustments` debit on the inviter, so a spent bonus is
 * a deficit the next cashback covers; nobody is asked for cash. When the
 * friend's order ends rejected the take-back is final: the slot in the friend's
 * ten (`voided_at`) is freed, the bonus row records it
 * (`referral_bonus_reversal_final_at`), the line carries `partner_reversal.final`,
 * and it is never given back (#4812: "A final rejection has no restore").
 *
 * Two keyset-paged passes. Give-backs first: bonuses with an open marker; they
 * run whatever the switch says (`dry-run` only counts), so a debit is never
 * stranded. Then take-backs: approved bonuses with no open marker whose friend
 * order may take them back (#5862 R-L3, `takeBackCandidatePipeline`); only
 * `apply` starts one and `dry-run` counts one, and every mode except `dry-run`
 * finishes a take-back a crash left unmarked (found from its line,
 * `finishUnmarkedTakeBacks`, before the candidates). A line is written before its marker opens
 * (a final take-back frees the slot in between) and a give-back before its
 * marker closes. Lines are keyed
 * `referral-bonus-reversal:<bonus _id>:<n>:take_back|restore`, so the next run
 * finishes a half-written pair from the line itself. Lines reuse the D3-B
 * `partner_reversal` record plus `subject: 'referral_bonus'`, so the withdraw
 * gate, the amount still owed, the member lines and the rewards exclusion read
 * them as D3-B lines.
 *
 * Slice 2: the run that writes a line sends the inviter one notice
 * (`referral.bonus_taken_back` or `referral.bonus_restored`), keyed by the line,
 * whatever its marker write then says. A run that finishes a line a crash left
 * (a take-back without its marker, a give-back without its close) sends it again
 * under the same key: the notification ledger claims `<event>:<channel>:<key>`
 * under a unique index, so each channel is delivered at most once. A line a
 * racing run wrote first sends nothing from this run, unless this run's page
 * already showed that line: then it sends again under the same key and the
 * ledger drops it. `dry-run` sends nothing,
 * and a send that throws is counted in `notifyFailed` with its error kind
 * logged, never a failed take-back or give-back.
 */

const PAGE_SIZE = 200;
const MAX_PAGES = 50;
/**
 * #5862 round 3 L-2: bounds the unfinished take-back line aggregation. Its
 * `$lookup` runs per line before `$limit`, in the worker's cron only; 20 s
 * matches the other worker aggregations (`ops-daily-report.service.ts`).
 */
const UNFINISHED_LINE_READ_MAX_TIME_MS = 20_000;
/** The `walletadjustments.amount` schema maximum. */
const MAX_LINE_AMOUNT = 100_000_000;
const ADMIN_ID = 'system:referral-bonus-reversal';
const ADMIN_NAME = 'Referral bonus clawback (automatic)';
/** Never the friend's shop: what the friend bought is not the inviter's business. */
const BRAND = 'Referral bonus';

type Doc = Record<string, unknown>;
type Kind = 'take_back' | 'restore';
type Lines = Map<string, Doc>;
/** Payout keys of the page's bonuses whose slot in the friend's ten is freed. */
type Voided = Set<string>;
type Cursor = { datetime: Date; _id: unknown };

/**
 * `REFERRAL_BONUS_CLAWBACK_ENABLED`, read every run. `off` when the stack does not
 * own the crons (`handleCron` also runs from GET /point/save-points). Exactly
 * `1` applies, exactly `dry-run` only reads, any other value only gives back.
 */
export type ReferralBonusClawbackMode =
  'off' | 'restores-only' | 'dry-run' | 'apply';
export function referralBonusClawbackMode(input: {
  cronEnabled: boolean;
  setting?: string;
}): ReferralBonusClawbackMode {
  if (!input.cronEnabled) return 'off';
  if (input.setting === '1') return 'apply';
  return input.setting === 'dry-run' ? 'dry-run' : 'restores-only';
}

export type TakeBackVerdict =
  | {
      action: 'take_back';
      final: boolean;
      reason: 'source_rejected' | 'source_partner_reversed';
    }
  | { action: 'none' };
/** What the friend's order says about its approved bonus. Pure. */
export function takeBackVerdictFor(order: Doc): TakeBackVerdict {
  if (isRejectedConversionStatus(order.conversion_status))
    return { action: 'take_back', final: true, reason: 'source_rejected' };
  if (hasOpenPartnerReversal(order))
    return {
      action: 'take_back',
      final: false,
      reason: 'source_partner_reversed',
    };
  return { action: 'none' };
}
export type RestoreVerdict = { action: 'restore' | 'free_slot' | 'wait' };
/** What the friend's order says about a bonus that is taken back. Pure. */
export function restoreVerdictFor(order: Doc): RestoreVerdict {
  if (isRejectedConversionStatus(order.conversion_status))
    return { action: 'free_slot' };
  const approved =
    canonicalConversionStatus(order.conversion_status) ===
    CANONICAL_APPROVED_CONVERSION_STATUS;
  return {
    action: approved && !hasOpenPartnerReversal(order) ? 'restore' : 'wait',
  };
}

/** `scanned`: bonuses read in both passes. `skipped`: a bonus the line cannot carry (inviter, currency, amount), logged. `lost`: another run moved the marker first. `notifyFailed`: a notice whose send threw; the step goes on. */
export type ReferralBonusClawbackReport = {
  scanned: number;
  tookBack: number;
  restored: number;
  slotsFreed: number;
  waiting: number;
  unmatched: number;
  skipped: number;
  lost: number;
  failed: number;
  capped: boolean;
  wouldTakeBack: number;
  wouldRestore: number;
  notifyFailed: number;
};
/**
 * Slice 2: the inviter's notice for a take-back or give-back line.
 * `idempotencyKey` is the line's key, the same on every send for that line, so
 * the notification ledger delivers it at most once per channel; `reference` is
 * the friend's conversion id.
 */
export type ReferralBonusClawbackNotifyHook = (input: {
  kind: 'take_back' | 'restore';
  userId: string;
  amount: number;
  currency: 'THB' | 'USD';
  reference: string;
  idempotencyKey: string;
}) => Promise<unknown>;
export type ReferralBonusClawbackDeps = {
  conversionModel: Pick<Model<Conversion>, 'find' | 'updateOne' | 'aggregate'>;
  referralPayoutModel: Pick<Model<ReferralPayout>, 'find' | 'updateOne'>;
  walletAdjustmentModel: ReversalLineStore & {
    find: (
      filter: Doc,
      projection: Doc,
      options?: { sort?: Doc; limit?: number },
    ) => { lean: () => PromiseLike<unknown> };
    /** #5862 L-7: the unfinished take-back line read (`unfinishedTakeBackLinePipeline`). */
    aggregate: (
      pipeline: never,
      options?: { maxTimeMS?: number },
    ) => { exec: () => PromiseLike<unknown> };
  };
  logger?: {
    log(message: string): void;
    warn(message: string): void;
    error(message: string): void;
  };
  /** Slice 2: the inviter's notice; absent sends nothing. */
  notify?: ReferralBonusClawbackNotifyHook;
};
type Deps = ReferralBonusClawbackDeps;
type Report = ReferralBonusClawbackReport;
type Run = {
  mode: Exclude<ReferralBonusClawbackMode, 'off'>;
  now: Date;
  pageSize: number;
};

function emptyReport(): Report {
  return {
    scanned: 0,
    tookBack: 0,
    restored: 0,
    slotsFreed: 0,
    waiting: 0,
    unmatched: 0,
    skipped: 0,
    lost: 0,
    failed: 0,
    capped: false,
    wouldTakeBack: 0,
    wouldRestore: 0,
    notifyFailed: 0,
  };
}
const lineKey = (bonusId: unknown, episode: number, kind: Kind) =>
  `referral-bonus-reversal:${String(bonusId)}:${episode}:${kind}`;
const linesKey = (inviterId: Types.ObjectId, key: string) =>
  `${String(inviterId)}|${key}`;
/** Take-backs written for this bonus so far; 0 when none or unreadable. */
function countOf(bonus: Doc): number {
  const count = bonus.referral_bonus_reversal_count;
  return typeof count === 'number' && Number.isInteger(count) && count > 0
    ? count
    : 0;
}
function wordOf(value: unknown, fallback: string): string {
  const word = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (word || fallback).slice(0, 32);
}
/** True once the take-back is final: it is never given back. */
function isFinal(bonus: Doc): boolean {
  return bonus.referral_bonus_reversal_final_at instanceof Date;
}
/** The finality a take-back line was written with, so a crash cannot change it. */
function finalOf(line: Doc): boolean {
  return (line.partner_reversal as Doc | undefined)?.final === true;
}

type Priced = {
  amount: number;
  currency: 'THB' | 'USD';
  inviterId: Types.ObjectId;
};
/**
 * The bonus as the withdraw gate counts it: the exact stored payout (a bonus
 * capped at a cap with more than 2 decimals keeps them), under the key the gate
 * groups it by (`item.currency || 'USD'`, no trim or upper-case), so the debit
 * cancels it exactly. A line stores its currency upper-cased, so anything but
 * `THB` or `USD` as stored is skipped.
 */
function priceBonus(bonus: Doc): Priced | { skip: string } {
  const inviterId = memberIdOf(bonus);
  if (!inviterId) return { skip: 'no_member' };
  const stored = bonus.currency || 'USD';
  const currency = stored === 'THB' || stored === 'USD' ? stored : null;
  if (currency === null) return { skip: 'currency_unsupported' };
  const amount = bonus.payout;
  if (
    typeof amount !== 'number' ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    amount > MAX_LINE_AMOUNT
  )
    return { skip: 'amount_unreadable' };
  return { amount, currency, inviterId };
}

type LineInput = {
  kind: Kind;
  bonus: Doc;
  order: Doc;
  episode: number;
  amount: number;
  currency: 'THB' | 'USD';
  inviterId: Types.ObjectId;
  partnerStatus: string;
  reason: string;
  /** A take-back line only: true when the friend's order ended rejected. */
  final: boolean;
};
function clawbackLine({
  kind,
  bonus,
  order,
  episode,
  amount,
  currency,
  inviterId,
  partnerStatus,
  reason,
  final,
}: LineInput): Doc {
  return {
    user_id: inviterId,
    type: kind === 'take_back' ? 'debit' : 'credit',
    amount,
    currency,
    reason,
    partner_reversal: {
      kind,
      subject: 'referral_bonus',
      conversion_object_id: order._id,
      bonus_conversion_object_id: bonus._id,
      conversion_id: String(order.conversion_id),
      source: wordOf(order.source, 'involve'),
      episode,
      partner_status: partnerStatus,
      brand: BRAND,
      ...(kind === 'take_back' ? { final } : {}),
    },
    admin_id: ADMIN_ID,
    admin_name: ADMIN_NAME,
    idempotency_key: lineKey(bonus._id, episode, kind),
    idempotency_effect_hash: lineEffectHash({
      amount,
      currency,
      episode,
      kind,
      conversion: String(bonus._id),
    }),
  };
}

/** Opens take-back `episode`, only from the state this run read; a final one is marked final in the same write. */
async function openMarker(
  deps: Deps,
  bonus: Doc,
  episode: number,
  now: Date,
  final: boolean,
): Promise<boolean> {
  return wonCompareAndSet(
    await deps.conversionModel.updateOne(
      {
        _id: bonus._id,
        referral_bonus_reversal_open_at: mongoose.trusted({
          $not: { $type: 'date' },
        }),
        referral_bonus_reversal_count:
          episode === 1 ? mongoose.trusted({ $exists: false }) : episode - 1,
      },
      {
        $set: {
          referral_bonus_reversal_open_at: now,
          referral_bonus_reversal_count: episode,
          ...(final ? { referral_bonus_reversal_final_at: now } : {}),
        },
      },
    ),
  );
}
/** Closes take-back `episode`, only while it is open. */
async function closeMarker(
  deps: Deps,
  bonus: Doc,
  episode: number,
): Promise<boolean> {
  return wonCompareAndSet(
    await deps.conversionModel.updateOne(
      {
        _id: bonus._id,
        referral_bonus_reversal_open_at: mongoose.trusted({ $type: 'date' }),
        referral_bonus_reversal_count: episode,
      },
      { $unset: { referral_bonus_reversal_open_at: '' } },
    ),
  );
}
/** Marks open take-back `episode` final, once; it is then never given back. */
async function finalizeMarker(
  deps: Deps,
  bonus: Doc,
  episode: number,
  now: Date,
): Promise<boolean> {
  return wonCompareAndSet(
    await deps.conversionModel.updateOne(
      {
        _id: bonus._id,
        referral_bonus_reversal_open_at: mongoose.trusted({ $type: 'date' }),
        referral_bonus_reversal_count: episode,
        referral_bonus_reversal_final_at: mongoose.trusted({
          $not: { $type: 'date' },
        }),
      },
      { $set: { referral_bonus_reversal_final_at: now } },
    ),
  );
}
/** Frees the bonus's slot in the friend's ten once; `voided_at` is never cleared. */
async function freeSlot(deps: Deps, bonus: Doc, now: Date): Promise<boolean> {
  return wonCompareAndSet(
    await deps.referralPayoutModel.updateOne(
      {
        idempotency_key: String(bonus.referral_bonus_payout_key),
        voided_at: null,
      },
      { $set: { voided_at: now } },
    ),
  );
}

/** Fresh per call (Mongoose mutates filters). The `$type` clause is the bonus index's own predicate, as the settle step reads it. */
function scanFilter(pass: Kind): Doc {
  const bonuses = {
    referral_bonus_payout_key: mongoose.trusted({ $type: 'string' }),
    offer_name: REFERRAL_BONUS_OFFER_NAME,
  };
  return pass === 'restore'
    ? {
        ...bonuses,
        referral_bonus_reversal_open_at: mongoose.trusted({ $type: 'date' }),
        // A final take-back is never given back, so it is not read again.
        referral_bonus_reversal_final_at: mongoose.trusted({
          $not: { $type: 'date' },
        }),
      }
    : {
        ...bonuses,
        conversion_status: approvedConversionStatusMongoMatch(),
        referral_bonus_reversal_open_at: mongoose.trusted({
          $not: { $type: 'date' },
        }),
      };
}
function pagedFilter(pass: Kind, cursor: Cursor | null): Doc {
  const filter = scanFilter(pass);
  return cursor === null
    ? filter
    : {
        ...filter,
        $or: [
          { datetime_conversion: mongoose.trusted({ $gt: cursor.datetime }) },
          {
            datetime_conversion: cursor.datetime,
            _id: mongoose.trusted({ $gt: cursor._id }),
          },
        ],
      };
}

/** The friend orders joined onto a take-back candidate; removed before the bonus is used. */
const TAKE_BACK_SOURCES = 'take_back_sources';

/**
 * #5862 R-L3: the take-back pass reads only the paid bonuses a friend order
 * may take back, so the page cap counts candidates, not every paid bonus (it
 * used to stop after 10,000 paid bonuses and leave newer ones on rejected
 * orders paid). Each bonus is joined to the orders with its friend order's
 * network id (`conversion_id_1`, the read the settle step's order lookup
 * also uses), and kept when one of them is not stored as approved or carries
 * an open take-back. That keeps more than the verdict takes (another
 * network's order under the same id, an odd status spelling): the verdict and
 * `friendOrderFor` still decide every kept bonus, so a kept bonus that needs
 * nothing only counts as waiting. A bonus with no friend order is not read.
 * No new index: the join reads `conversion_id_1` and the bonus scan keeps the
 * predicate of `uniq_referral_bonus_payout`.
 */
function takeBackCandidatePipeline(
  pageSize: number,
  cursor: Cursor | null,
): Doc[] {
  return [
    { $match: pagedFilter('take_back', cursor) },
    { $sort: { datetime_conversion: 1, _id: 1 } },
    {
      $lookup: {
        from: 'conversions',
        localField: 'referral_bonus_source_conversion_id',
        foreignField: 'conversion_id',
        pipeline: [
          {
            $project: {
              _id: 0,
              conversion_status: 1,
              partner_reversal_open_at: 1,
            },
          },
        ],
        as: TAKE_BACK_SOURCES,
      },
    },
    {
      $match: {
        [TAKE_BACK_SOURCES]: mongoose.trusted({
          $elemMatch: {
            $or: [
              {
                conversion_status: {
                  $nin: approvedConversionStatusMongoMatch().$in,
                },
              },
              { partner_reversal_open_at: { $type: 'date' } },
            ],
          },
        }),
      },
    },
    { $limit: pageSize },
    { $project: { [TAKE_BACK_SOURCES]: 0 } },
  ];
}

async function readPage(
  deps: Deps,
  pass: Kind,
  pageSize: number,
  cursor: Cursor | null,
): Promise<Doc[]> {
  if (pass === 'take_back') {
    return (await deps.conversionModel
      .aggregate(takeBackCandidatePipeline(pageSize, cursor) as never)
      .exec()) as unknown as Doc[];
  }
  return (await deps.conversionModel
    .find(pagedFilter(pass, cursor), null, {
      limit: pageSize,
      sort: { datetime_conversion: 1, _id: 1 },
    })
    .lean()) as unknown as Doc[];
}

/** A take-back line's key: the bonus `_id` and the episode it took back. */
const TAKE_BACK_LINE_KEY =
  /^referral-bonus-reversal:([0-9a-f]{24}):([1-9][0-9]*):take_back$/;

/** The bonus joined onto an unfinished take-back line; never returned. */
const UNFINISHED_BONUS = 'unfinished_bonus';

/** `countOf` in Mongo: the stored count when it is a positive whole number, else 0. */
const STORED_COUNT = mongoose.trusted({
  $cond: [
    {
      // $and stops at the first false, so $trunc only sees a number.
      $and: [
        { $isNumber: '$referral_bonus_reversal_count' },
        { $gt: ['$referral_bonus_reversal_count', 0] },
        {
          $eq: [
            '$referral_bonus_reversal_count',
            { $trunc: '$referral_bonus_reversal_count' },
          ],
        },
      ],
    },
    '$referral_bonus_reversal_count',
    0,
  ],
});

/**
 * #5862 review round 1, L-7: one page of the take-back lines a crash may have
 * left unfinished, oldest first, after `cursor`. Each line is joined to its
 * bonus (the line's `partner_reversal.bonus_conversion_object_id`, on
 * conversions `_id`) and kept only while that bonus is still paid and
 * unmarked (`scanFilter('take_back')`) and its stored count is one behind the
 * line's episode, the test `finishUnmarkedTakeBacks` then repeats from the
 * key. A finished take-back (its marker open or final), and one given back
 * since (its count caught up), drop out of the read before the page limit,
 * so the page cap counts unfinished lines only. It used to read every
 * take-back line, oldest first, and stop after 10,000, so a newer line a
 * crash left was never reached. Both fields are written with the key, from
 * the same bonus and episode (`clawbackLine`).
 */
function unfinishedTakeBackLinePipeline(
  pageSize: number,
  cursor: unknown,
): Doc[] {
  return [
    {
      $match: {
        idempotency_key: mongoose.trusted({ $regex: TAKE_BACK_LINE_KEY }),
        ...(cursor === null ? {} : { _id: mongoose.trusted({ $gt: cursor }) }),
      },
    },
    { $sort: { _id: 1 } },
    {
      $lookup: {
        from: 'conversions',
        localField: 'partner_reversal.bonus_conversion_object_id',
        foreignField: '_id',
        let: { episode: '$partner_reversal.episode' },
        pipeline: [
          { $match: scanFilter('take_back') },
          {
            $match: {
              $expr: { $eq: [{ $add: [STORED_COUNT, 1] }, '$$episode'] },
            },
          },
          { $project: { _id: 1 } },
        ],
        as: UNFINISHED_BONUS,
      },
    },
    { $match: { [UNFINISHED_BONUS]: mongoose.trusted({ $ne: [] }) } },
    { $limit: pageSize },
    { $project: { _id: 1, idempotency_key: 1 } },
  ];
}

/**
 * #5862 R-L3: a take-back line a run wrote before its marker write was lost
 * stands whatever the order says now (see `takeBackOne`). The candidate read
 * above no longer reads a bonus whose friend order was confirmed again since,
 * so this step finds those lines from the line side: every take-back line, by
 * the key prefix (`wallet_adjustment_idempotency_key`), whose bonus is paid,
 * unmarked and one episode behind it. Each is finished by `takeBackOne`, as
 * the take-back pass finished it before. Review round 1, L-7: the read keeps
 * only those lines (`unfinishedTakeBackLinePipeline`), so the page cap counts
 * unfinished lines, not every take-back line ever written. Each take-back is
 * still finished once: its marker's compare-and-set and the line's unique key
 * decide, as before. Returns the bonuses it handled, so the take-back pass
 * does not count them twice in one run.
 */
async function finishUnmarkedTakeBacks(
  deps: Deps,
  run: Run,
  report: Report,
): Promise<Set<string>> {
  const handled = new Set<string>();
  let cursor: unknown = null;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    let found: Doc[];
    let unfinished: Doc[];
    let orders: Map<string, Doc[]>;
    let lines: Lines;
    try {
      found = (await deps.walletAdjustmentModel
        .aggregate(
          unfinishedTakeBackLinePipeline(run.pageSize, cursor) as never,
          { maxTimeMS: UNFINISHED_LINE_READ_MAX_TIME_MS },
        )
        .exec()) as unknown as Doc[];
      const episodes = new Map<string, Set<number>>();
      for (const doc of found) {
        const match = TAKE_BACK_LINE_KEY.exec(String(doc.idempotency_key));
        if (!match) continue;
        const seen = episodes.get(match[1]) ?? new Set<number>();
        seen.add(Number(match[2]));
        episodes.set(match[1], seen);
      }
      const bonuses =
        episodes.size === 0
          ? []
          : ((await deps.conversionModel
              .find({
                ...scanFilter('take_back'),
                _id: mongoose.trusted({
                  $in: [...episodes.keys()].map((id) => new Types.ObjectId(id)),
                }),
              })
              .lean()) as unknown as Doc[]);
      unfinished = bonuses.filter(
        (bonus) =>
          !handled.has(String(bonus._id)) &&
          episodes.get(String(bonus._id))?.has(countOf(bonus) + 1) === true,
      );
      orders = await readFriendOrders(deps.conversionModel, unfinished);
      lines = await readLines(deps, unfinished, 'take_back');
    } catch (error) {
      report.failed += 1;
      deps.logger?.error(
        `Referral bonus clawback could not read a page of take-back lines: ${referralDispatchErrorKind(error)}.`,
      );
      return handled;
    }
    report.scanned += unfinished.length;
    for (const bonus of unfinished) {
      handled.add(String(bonus._id));
      await takeBackOne(deps, bonus, orders, lines, new Set(), run, report);
    }
    if (found.length < run.pageSize) return handled;
    cursor = found[found.length - 1]._id;
  }
  report.capped = true;
  deps.logger?.error(
    `Referral bonus clawback stopped reading unfinished take-back lines at the page cap (${MAX_PAGES} pages of ${run.pageSize}); the lines after it were not read.`,
  );
  return handled;
}
/** The page's lines in one `$in` read on the unique {user_id, idempotency_key} index. */
async function readLines(deps: Deps, rows: Doc[], pass: Kind): Promise<Lines> {
  const wanted: Array<{ inviterId: Types.ObjectId; key: string }> = [];
  for (const bonus of rows) {
    const inviterId = memberIdOf(bonus);
    const count = countOf(bonus);
    if (!inviterId) continue;
    if (pass === 'take_back')
      wanted.push({
        inviterId,
        key: lineKey(bonus._id, count + 1, 'take_back'),
      });
    else if (count > 0)
      wanted.push(
        { inviterId, key: lineKey(bonus._id, count, 'take_back') },
        { inviterId, key: lineKey(bonus._id, count, 'restore') },
      );
  }
  const lines: Lines = new Map();
  if (wanted.length === 0) return lines;
  const found = (await deps.walletAdjustmentModel
    .find(
      {
        user_id: mongoose.trusted({
          $in: wanted.map((entry) => entry.inviterId),
        }),
        idempotency_key: mongoose.trusted({
          $in: wanted.map((entry) => entry.key),
        }),
      },
      {
        user_id: 1,
        idempotency_key: 1,
        amount: 1,
        currency: 1,
        'partner_reversal.final': 1,
        'partner_reversal.conversion_id': 1,
      },
    )
    .lean()) as unknown as Doc[];
  for (const doc of found)
    lines.set(`${String(doc.user_id)}|${String(doc.idempotency_key)}`, doc);
  return lines;
}

/** The page's freed slots in one `$in` read on the unique payout key. */
async function readVoided(deps: Deps, rows: Doc[]): Promise<Voided> {
  const keys = rows.map((bonus) => String(bonus.referral_bonus_payout_key));
  if (keys.length === 0) return new Set();
  const found = (await deps.referralPayoutModel
    .find(
      {
        idempotency_key: mongoose.trusted({ $in: keys }),
        voided_at: mongoose.trusted({ $type: 'date' }),
      },
      { idempotency_key: 1 },
    )
    .lean()) as unknown as Doc[];
  return new Set(found.map((doc) => String(doc.idempotency_key)));
}

/** A stored line, read back by its unique key. It was just found, so it exists. */
async function readLine(
  deps: Deps,
  inviterId: Types.ObjectId,
  key: string,
): Promise<Doc> {
  const line = (await deps.walletAdjustmentModel
    .findOne({ user_id: inviterId, idempotency_key: key })
    .lean()) as Doc | null;
  if (line === null) throw new Error('A stored line could not be read back.');
  return line;
}
function skip(deps: Deps, report: Report, id: string, reason: string): void {
  report.skipped += 1;
  deps.logger?.warn(`Referral bonus clawback skipped ${id}: ${reason}.`);
}
type Notice = { amount: number; currency: 'THB' | 'USD'; reference: string };
/**
 * Slice 2: tells the inviter about a line, keyed by the line. The run that wrote
 * the line calls it, and so does a run that finishes a line a crash left; the
 * notification ledger's unique claim per channel keeps a repeat from reaching
 * the member twice. A send that throws is counted and its error kind logged,
 * never an id or an amount: the line stands either way.
 */
async function announce(
  deps: Deps,
  kind: Kind,
  inviterId: Types.ObjectId,
  key: string,
  notice: Notice,
  report: Report,
): Promise<void> {
  if (!deps.notify) return;
  try {
    await deps.notify({
      kind,
      userId: String(inviterId),
      amount: notice.amount,
      currency: notice.currency,
      reference: notice.reference,
      idempotencyKey: key,
    });
  } catch (error) {
    report.notifyFailed += 1;
    deps.logger?.warn(
      `Referral bonus clawback could not send a notice: ${referralDispatchErrorKind(error)}.`,
    );
  }
}
/**
 * A finish from a line a crash left: the crash may have come before the notice,
 * so tell again under the line's own key, from what the line stored. A line
 * that cannot say its amount or the friend's conversion id sends nothing.
 */
async function announceLine(
  deps: Deps,
  kind: Kind,
  inviterId: Types.ObjectId,
  key: string,
  line: Doc,
  report: Report,
): Promise<void> {
  const effect = lineEffectOf(line);
  const reference = (line.partner_reversal as Doc | undefined)?.conversion_id;
  if (effect === null || typeof reference !== 'string' || reference === '')
    return;
  await announce(deps, kind, inviterId, key, { ...effect, reference }, report);
}
/**
 * After the line: for a final take-back the slot, then the marker, marked final
 * in the same write. A run stopped before the marker is finished from the line,
 * which carries the finality, so a final take-back never reads as open.
 */
async function markTakenBack(
  deps: Deps,
  bonus: Doc,
  episode: number,
  final: boolean,
  now: Date,
  report: Report,
): Promise<void> {
  if (final && (await freeSlot(deps, bonus, now))) report.slotsFreed += 1;
  if (await openMarker(deps, bonus, episode, now, final)) report.tookBack += 1;
  else report.lost += 1;
}

async function restoreOne(
  deps: Deps,
  bonus: Doc,
  orders: Map<string, Doc[]>,
  lines: Lines,
  voided: Voided,
  run: Run,
  report: Report,
): Promise<void> {
  const id = String(bonus._id);
  try {
    const episode = countOf(bonus);
    const inviterId = memberIdOf(bonus);
    if (episode < 1 || !inviterId)
      return skip(
        deps,
        report,
        id,
        episode < 1 ? 'marker_unreadable' : 'no_member',
      );
    // A final take-back is never given back. The give-back read leaves finals
    // out; this guards a stale page.
    if (isFinal(bonus)) {
      report.waiting += 1;
      return;
    }
    const restoreKey = lineKey(bonus._id, episode, 'restore');
    // A give-back an earlier run wrote before its marker close was lost stands:
    // close the marker whatever the order says now, and tell the inviter again
    // under the line's key, in case the crash came before the notice.
    const given = lines.get(linesKey(inviterId, restoreKey));
    if (given) {
      if (run.mode === 'dry-run') {
        report.wouldRestore += 1;
        return;
      }
      await announceLine(deps, 'restore', inviterId, restoreKey, given, report);
      if (await closeMarker(deps, bonus, episode)) report.restored += 1;
      else report.lost += 1;
      return;
    }
    // A give-back never pays a bonus whose slot is freed (the friend could then
    // earn an 11th). Usually this is a final take-back a run stopped before
    // marking; either way it is marked final and never given back.
    if (voided.has(String(bonus.referral_bonus_payout_key))) {
      if (run.mode !== 'dry-run')
        await finalizeMarker(deps, bonus, episode, run.now);
      report.waiting += 1;
      return;
    }
    const order = friendOrderFor(bonus, orders);
    if (order === null) {
      report.unmatched += 1;
      return;
    }
    const verdict = restoreVerdictFor(order);
    if (verdict.action === 'wait') {
      report.waiting += 1;
      return;
    }
    if (verdict.action === 'free_slot') {
      // The friend's order ended rejected, so the take-back turns final: the
      // slot first, then the final mark (the freed-slot rule above finishes a
      // run stopped between the two).
      if (run.mode === 'dry-run') {
        report.waiting += 1;
        return;
      }
      if (await freeSlot(deps, bonus, run.now)) report.slotsFreed += 1;
      if (!(await finalizeMarker(deps, bonus, episode, run.now)))
        report.lost += 1;
      return;
    }
    const effect = lineEffectOf(
      lines.get(
        linesKey(inviterId, lineKey(bonus._id, episode, 'take_back')),
      ) ?? null,
    );
    if (effect === null)
      return skip(deps, report, id, 'take_back_line_missing');
    if (run.mode === 'dry-run') {
      report.wouldRestore += 1;
      deps.logger?.log(
        `Referral bonus clawback (dry-run) would give back ${id}.`,
      );
      return;
    }
    const reason = `Referral bonus given back: the friend's order ${String(order.conversion_id)} was confirmed again`;
    const wrote = await writeLineOnce(
      deps.walletAdjustmentModel,
      inviterId,
      restoreKey,
      clawbackLine({
        kind: 'restore',
        bonus,
        order,
        episode,
        amount: effect.amount,
        currency: effect.currency,
        inviterId,
        partnerStatus: wordOf(order.conversion_status, 'approved'),
        reason,
        final: false,
      }),
    );
    if (wrote === 'created')
      await announce(
        deps,
        'restore',
        inviterId,
        restoreKey,
        { ...effect, reference: String(order.conversion_id) },
        report,
      );
    if (await closeMarker(deps, bonus, episode)) report.restored += 1;
    else report.lost += 1;
  } catch (error) {
    report.failed += 1;
    deps.logger?.error(
      `Referral bonus clawback could not give back one bonus: ${referralDispatchErrorKind(error)}.`,
    );
  }
}

async function takeBackOne(
  deps: Deps,
  bonus: Doc,
  orders: Map<string, Doc[]>,
  lines: Lines,
  _voided: Voided,
  run: Run,
  report: Report,
): Promise<void> {
  const id = String(bonus._id);
  try {
    const episode = countOf(bonus) + 1;
    const key = lineKey(bonus._id, episode, 'take_back');
    const inviterId = memberIdOf(bonus);
    const order = friendOrderFor(bonus, orders);
    const verdict = order === null ? null : takeBackVerdictFor(order);
    // A take-back an earlier run wrote before its marker write was lost stands,
    // whatever the switch or the order says now: mark it as final as its line
    // says, so the give-back pass gives back only a take-back that was not final.
    // The crash may have come before the notice too: tell the inviter again
    // under the line's key.
    const written = inviterId ? lines.get(linesKey(inviterId, key)) : undefined;
    if (written && inviterId) {
      if (run.mode === 'dry-run') {
        report.wouldTakeBack += 1;
        deps.logger?.log(
          `Referral bonus clawback (dry-run) would take back ${id} (unfinished_take_back).`,
        );
        return;
      }
      await announceLine(deps, 'take_back', inviterId, key, written, report);
      return markTakenBack(
        deps,
        bonus,
        episode,
        finalOf(written),
        run.now,
        report,
      );
    }
    if (run.mode === 'restores-only') return; // only `apply` starts a take-back
    if (order === null) {
      report.unmatched += 1;
      return;
    }
    if (verdict === null || verdict.action === 'none') {
      report.waiting += 1;
      return;
    }
    const priced = priceBonus(bonus);
    if ('skip' in priced) return skip(deps, report, id, priced.skip);
    if (run.mode === 'dry-run') {
      report.wouldTakeBack += 1;
      deps.logger?.log(
        `Referral bonus clawback (dry-run) would take back ${id} (${verdict.reason}).`,
      );
      return;
    }
    const orderId = String(order.conversion_id);
    // A D3-B refusal never stores the partner's word on the order, so that line says `reversed`.
    const partnerStatus = verdict.final
      ? wordOf(order.conversion_status, 'rejected')
      : 'reversed';
    const reason = verdict.final
      ? `Referral bonus taken back: the friend's order ${orderId} was rejected`
      : `Referral bonus taken back: the partner reversed the friend's order ${orderId}`;
    const wrote = await writeLineOnce(
      deps.walletAdjustmentModel,
      priced.inviterId,
      key,
      clawbackLine({
        kind: 'take_back',
        bonus,
        order,
        episode,
        amount: priced.amount,
        currency: priced.currency,
        inviterId: priced.inviterId,
        partnerStatus,
        reason,
        final: verdict.final,
      }),
    );
    if (wrote === 'created')
      await announce(
        deps,
        'take_back',
        priced.inviterId,
        key,
        {
          amount: priced.amount,
          currency: priced.currency,
          reference: orderId,
        },
        report,
      );
    // Finality comes from the line as stored, not from this run's read of the
    // order. A line this run created carries this run's verdict; a line a
    // racing run wrote first is read back, so a not-final one frees no slot.
    const final =
      wrote === 'created'
        ? verdict.final
        : finalOf(await readLine(deps, priced.inviterId, key));
    await markTakenBack(deps, bonus, episode, final, run.now, report);
  } catch (error) {
    report.failed += 1;
    deps.logger?.error(
      `Referral bonus clawback could not take back one bonus: ${referralDispatchErrorKind(error)}.`,
    );
  }
}

async function walk(
  deps: Deps,
  run: Run,
  report: Report,
  pass: Kind,
  handled: ReadonlySet<string> = new Set(),
): Promise<void> {
  const handle = pass === 'restore' ? restoreOne : takeBackOne;
  let cursor: Cursor | null = null;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    let rows: Doc[];
    let orders: Map<string, Doc[]>;
    let lines: Lines;
    let voided: Voided;
    try {
      rows = await readPage(deps, pass, run.pageSize, cursor);
      orders = await readFriendOrders(deps.conversionModel, rows);
      lines = await readLines(deps, rows, pass);
      voided = pass === 'restore' ? await readVoided(deps, rows) : new Set();
    } catch (error) {
      report.failed += 1;
      deps.logger?.error(
        `Referral bonus clawback could not read a page of ${pass === 'restore' ? 'taken-back' : 'paid'} bonuses: ${referralDispatchErrorKind(error)}.`,
      );
      return;
    }
    const fresh = rows.filter((bonus) => !handled.has(String(bonus._id)));
    report.scanned += fresh.length;
    for (const bonus of fresh)
      await handle(deps, bonus, orders, lines, voided, run, report);
    if (rows.length < run.pageSize) return;
    const last = rows[rows.length - 1];
    cursor = { datetime: last.datetime_conversion as Date, _id: last._id };
  }
  // Loud, but the run goes on: the bonuses after the cap wait for a saved
  // cursor (#4812 follow-up).
  report.capped = true;
  deps.logger?.error(
    `Referral bonus clawback stopped the ${pass === 'restore' ? 'give-back' : 'take-back'} pass at the page cap (${MAX_PAGES} pages of ${run.pageSize}); the bonuses after it were not read.`,
  );
}

/** One nightly pass. `off` reads and writes nothing. Give-backs run first, so a take-back opened tonight is not read again tonight. A bonus or page that throws is counted and the run goes on. */
export async function clawBackReferralBonuses(
  deps: Deps,
  input: { mode: ReferralBonusClawbackMode; now: Date; batchSize?: number },
): Promise<Report> {
  const report = emptyReport();
  if (input.mode === 'off') return report;
  const run: Run = {
    mode: input.mode,
    now: input.now,
    pageSize: input.batchSize ?? PAGE_SIZE,
  };
  await walk(deps, run, report, 'restore');
  // #5862 R-L3: lines a crash left unmarked first, then the candidates.
  const finished = await finishUnmarkedTakeBacks(deps, run, report);
  await walk(deps, run, report, 'take_back', finished);
  return report;
}
