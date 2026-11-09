import { Types } from 'mongoose';
import { buildReferralBonusClawbackNotifyHook } from 'src/notification/reward-notify.hooks';

import {
  clawBackReferralBonuses,
  referralBonusClawbackMode,
  restoreVerdictFor,
  takeBackVerdictFor,
  type ReferralBonusClawbackMode,
  type ReferralBonusClawbackNotifyHook,
} from './referral-bonus-clawback';

type Doc = Record<string, unknown>;
const NOW = new Date('2026-11-02T17:00:05.000Z');
const LATER = new Date('2026-11-03T17:00:05.000Z');
const INVITER = '64b0000000000000000018b1';
const ORDER = '64b0000000000000000018f1';
const BONUS = '64b0000000000000000018a1';
const oid = (hex: string) => new Types.ObjectId(hex);
const plain = (doc: unknown) => JSON.parse(JSON.stringify(doc)) as Doc;
const friendKey = (id: number) =>
  `legacy:purchase:conversion:involve:default:${id}`;
const bonusKey = (id: number) => `referral:bonus:v1:source:${friendKey(id)}`;
const lineKey = (n: number, kind: string, bonus = BONUS) =>
  `referral-bonus-reversal:${bonus}:${n}:${kind}`;
const EMPTY = {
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

/*
 * In-memory conversions, referralpayouts and walletadjustments with Mongo's
 * semantics for the operators the step uses: the settle spec's fake plus $not,
 * $type 'date', $unset, findOne and the unique {user_id, idempotency_key}.
 */
const same = (a: unknown, b: unknown): boolean =>
  a instanceof Date && b instanceof Date
    ? a.getTime() === b.getTime()
    : a instanceof Types.ObjectId || b instanceof Types.ObjectId
      ? String(a) === String(b)
      : a === b;
const rank = (v: unknown) =>
  v instanceof Date
    ? v.getTime()
    : v instanceof Types.ObjectId
      ? String(v)
      : (v as number | string);
const isOps = (v: unknown): v is Doc =>
  v !== null &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  !(v instanceof Date) &&
  !(v instanceof Types.ObjectId) &&
  Object.keys(v).length > 0 &&
  Object.keys(v).every((k) => k.startsWith('$'));
function fieldMatches(value: unknown, condition: unknown): boolean {
  if (!isOps(condition))
    return condition === null
      ? value === undefined || value === null
      : same(value, condition);
  return Object.entries(condition).every(([op, arg]) => {
    if (op === '$in')
      return (arg as unknown[]).some((item) => same(value, item));
    if (op === '$exists') return (value !== undefined) === arg;
    if (op === '$not') return !fieldMatches(value, arg);
    if (op === '$gt')
      return value !== undefined && value !== null && rank(value) > rank(arg);
    if (op === '$type' && arg === 'string') return typeof value === 'string';
    if (op === '$type' && arg === 'date') return value instanceof Date;
    if (op === '$nin')
      return !(arg as unknown[]).some((item) => same(value, item));
    if (op === '$regex')
      return typeof value === 'string' && (arg as RegExp).test(value);
    // #5862 L-7: `{ $ne: [] }` on a joined array.
    if (op === '$ne')
      return Array.isArray(arg)
        ? JSON.stringify(value) !== JSON.stringify(arg)
        : !same(value, arg);
    if (op === '$elemMatch')
      return (
        Array.isArray(value) &&
        value.some((element) => matches(element as Doc, arg as Doc))
      );
    throw new Error(`the fake does not implement ${op} ${String(arg)}`);
  });
}
/** A dotted path, as Mongo reads `partner_reversal.episode`. */
function pathOf(doc: Doc, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === 'object'
          ? (value as Doc)[key]
          : undefined,
      doc,
    );
}
/*
 * #5862 L-7: the aggregation expressions the unfinished take-back line read
 * sends, with Mongo's semantics: field paths, `$$` variables, $eq, $add, $gt,
 * $and (stops at the first false), $cond, $isNumber and $trunc.
 */
function evaluate(expr: unknown, doc: Doc, vars: Doc): unknown {
  if (typeof expr === 'string') {
    if (expr.startsWith('$$')) return vars[expr.slice(2)];
    if (expr.startsWith('$')) return pathOf(doc, expr.slice(1));
    return expr;
  }
  if (!isOps(expr)) return expr;
  const [[op, raw]] = Object.entries(expr);
  const args = Array.isArray(raw) ? raw : [raw];
  const at = (index: number) => evaluate(args[index], doc, vars);
  if (op === '$eq') {
    const [a, b] = [at(0), at(1)];
    return typeof a === 'number' && typeof b === 'number'
      ? a === b
      : same(a, b);
  }
  if (op === '$add')
    return args.reduce<number>(
      (sum, _arg, index) => sum + (at(index) as number),
      0,
    );
  if (op === '$gt') return (at(0) as number) > (at(1) as number);
  if (op === '$and') return args.every((_arg, index) => Boolean(at(index)));
  if (op === '$cond') return at(0) ? at(1) : at(2);
  if (op === '$isNumber') return typeof at(0) === 'number';
  if (op === '$trunc') return Math.trunc(at(0) as number);
  throw new Error(`the fake does not implement ${op}`);
}
function matches(doc: Doc, filter: Doc, vars: Doc = {}): boolean {
  return Object.entries(filter).every(([key, cond]) =>
    key === '$or'
      ? (cond as Doc[]).some((clause) => matches(doc, clause, vars))
      : key === '$expr'
        ? Boolean(evaluate(cond, doc, vars))
        : fieldMatches(key.includes('.') ? pathOf(doc, key) : doc[key], cond),
  );
}
function sorted(found: Doc[], sort: Record<string, 1 | -1>): Doc[] {
  return [...found].sort((a, b) => {
    for (const [field, dir] of Object.entries(sort))
      if (rank(a[field]) !== rank(b[field]))
        return rank(a[field]) < rank(b[field]) ? -dir : dir;
    return 0;
  });
}
/*
 * #5862 R-L3: the take-back candidate read is an aggregation. The fake runs
 * the stages it sends, with Mongo's semantics: $match, $sort, a $lookup by
 * localField/foreignField on conversions, $limit and a $project. L-7: the
 * unfinished take-back line read joins walletadjustments to conversions
 * (`joined`), by a dotted localField, with `let` variables and a pipeline
 * whose $match stages filter the joined bonuses (a $project there changes no
 * match).
 */
function aggregate(
  docs: Doc[],
  pipeline: Doc[],
  joined: () => Doc[] = () => docs,
): Doc[] {
  let rows = docs.map((doc) => ({ ...doc }));
  for (const stage of pipeline) {
    const [[name, arg]] = Object.entries(stage) as [[string, Doc]];
    if (name === '$match') rows = rows.filter((row) => matches(row, arg));
    else if (name === '$sort')
      rows = sorted(rows, arg as Record<string, 1 | -1>);
    else if (name === '$limit') rows = rows.slice(0, arg as unknown as number);
    else if (name === '$lookup') {
      if (arg.from !== 'conversions')
        throw new Error(
          `the fake joins conversions only, not ${String(arg.from)}`,
        );
      const local = String(arg.localField);
      const foreign = String(arg.foreignField);
      const lets = (arg.let ?? {}) as Doc;
      const stages = (arg.pipeline ?? []) as Doc[];
      rows = rows.map((row) => {
        const key = pathOf(row, local);
        const vars = Object.fromEntries(
          Object.entries(lets).map(([name, expr]) => [
            name,
            evaluate(expr, row, {}),
          ]),
        );
        const found = joined().filter(
          (other) =>
            key !== undefined &&
            same(other[foreign], key) &&
            stages.every(
              (stage) =>
                stage.$match === undefined ||
                matches(other, stage.$match as Doc, vars),
            ),
        );
        return {
          ...row,
          [String(arg.as)]: found.map((other) => ({ ...other })),
        };
      });
    } else if (name === '$project') {
      const keys = Object.keys(arg);
      const dropped = keys.filter((key) => arg[key] === 0);
      if (dropped.length === keys.length)
        rows = rows.map((row) => {
          const kept = { ...row };
          for (const key of dropped) delete kept[key];
          return kept;
        });
      else if (keys.every((key) => arg[key] === 1))
        rows = rows.map((row) =>
          Object.fromEntries(keys.map((key) => [key, row[key]])),
        );
      else
        throw new Error('the fake projects all inclusions or all exclusions');
    } else throw new Error(`the fake does not implement ${name}`);
  }
  return rows;
}
function collection(docs: Doc[], joined?: () => Doc[]) {
  return {
    docs,
    find: jest.fn(
      (
        filter: Doc,
        _projection?: unknown,
        options: { limit?: number; sort?: Record<string, 1 | -1> } = {},
      ) => ({
        lean: async () => {
          const found = sorted(
            docs.filter((doc) => matches(doc, filter)),
            options.sort ?? {},
          );
          return (
            options.limit === undefined ? found : found.slice(0, options.limit)
          ).map((doc) => ({ ...doc }));
        },
      }),
    ),
    aggregate: jest.fn(
      (pipeline: Doc[], _options?: { maxTimeMS?: number }) => ({
        exec: async () => aggregate(docs, pipeline, joined),
      }),
    ),
    findOne: jest.fn((filter: Doc) => ({
      lean: async () => {
        const found = docs.find((doc) => matches(doc, filter));
        return found ? { ...found } : null;
      },
    })),
    create: jest.fn(async (doc: Doc) => {
      if (
        docs.some(
          (d) =>
            same(d.user_id, doc.user_id) &&
            d.idempotency_key === doc.idempotency_key,
        )
      )
        throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
      docs.push({ _id: new Types.ObjectId(), ...doc });
      return doc;
    }),
    updateOne: jest.fn(
      async (filter: Doc, update: { $set?: Doc; $unset?: Doc }) => {
        const doc = docs.find((candidate) => matches(candidate, filter));
        if (!doc) return { matchedCount: 0, modifiedCount: 0 };
        Object.assign(doc, update.$set ?? {});
        for (const field of Object.keys(update.$unset ?? {})) delete doc[field];
        return { matchedCount: 1, modifiedCount: 1 };
      },
    ),
  };
}
const friendOrder = (over: Doc = {}, id = 701, hex = ORDER): Doc => ({
  _id: oid(hex),
  conversion_id: id,
  source: 'involve',
  user_id: oid('64b0000000000000000018b2'),
  conversion_status: 'approved',
  legacy_point_payout_key: friendKey(id),
  ...over,
});
const paidBonus = (over: Doc = {}, id = 701, hex = BONUS): Doc => ({
  _id: oid(hex),
  offer_name: 'referral_bonus_conversion',
  conversion_status: 'approved',
  user_id: oid(INVITER),
  aff_sub1: `user_id:${INVITER}`,
  payout: 10.5,
  currency: 'THB',
  datetime_conversion: new Date('2026-10-29T03:00:00.000Z'),
  referral_bonus_payout_key: bonusKey(id),
  referral_bonus_source_conversion_id: id,
  ...over,
});
/** A line an earlier run wrote, with the bonus and episode `clawbackLine` stores beside its key. */
const line = (
  n: number,
  kind: 'take_back' | 'restore',
  bonus = BONUS,
): Doc => ({
  _id: new Types.ObjectId(),
  user_id: oid(INVITER),
  type: kind === 'take_back' ? 'debit' : 'credit',
  amount: 10.5,
  currency: 'THB',
  idempotency_key: lineKey(n, kind, bonus),
  partner_reversal: {
    kind,
    subject: 'referral_bonus',
    bonus_conversion_object_id: oid(bonus),
    episode: n,
  },
});
const rejected = (over: Doc = {}) =>
  friendOrder({ conversion_status: 'rejected', ...over });
const reversed = () =>
  friendOrder({
    partner_reversal_open_at: new Date('2026-11-01T00:00:00.000Z'),
    partner_reversal_count: 1,
  });
function world(
  input: {
    orders?: Doc[];
    bonuses?: Doc[];
    lines?: Doc[];
    notify?: ReferralBonusClawbackNotifyHook;
  } = {},
) {
  const bonuses = input.bonuses ?? [paidBonus()];
  const conversions = collection([
    ...bonuses,
    ...(input.orders ?? [friendOrder()]),
  ]);
  const payouts = collection(
    bonuses.map((b) => ({
      _id: `payout-${String(b._id)}`,
      idempotency_key: b.referral_bonus_payout_key,
    })),
  );
  const adjustments = collection(
    [...(input.lines ?? [])],
    () => conversions.docs,
  );
  const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const run = (
    mode: ReferralBonusClawbackMode,
    now = NOW,
    batchSize?: number,
  ) =>
    clawBackReferralBonuses(
      {
        conversionModel: conversions as never,
        referralPayoutModel: payouts as never,
        walletAdjustmentModel: adjustments as never,
        logger,
        notify: input.notify,
      },
      { mode, now, batchSize },
    );
  const byId = (hex: string) =>
    conversions.docs.find((doc) => String(doc._id) === hex) as Doc;
  const net = () =>
    adjustments.docs.reduce(
      (sum, doc) => sum + (doc.type === 'credit' ? 1 : -1) * Number(doc.amount),
      0,
    );
  return {
    conversions,
    payouts,
    adjustments,
    logger,
    run,
    net,
    bonus: (hex = BONUS) => byId(hex),
    order: () => byId(ORDER),
  };
}
const TAKE_BACK = {
  _id: expect.any(String),
  user_id: INVITER,
  type: 'debit',
  amount: 10.5,
  currency: 'THB',
  reason: "Referral bonus taken back: the friend's order 701 was rejected",
  partner_reversal: {
    kind: 'take_back',
    subject: 'referral_bonus',
    conversion_object_id: ORDER,
    bonus_conversion_object_id: BONUS,
    conversion_id: '701',
    source: 'involve',
    episode: 1,
    partner_status: 'rejected',
    brand: 'Referral bonus',
    final: true,
  },
  admin_id: 'system:referral-bonus-reversal',
  admin_name: 'Referral bonus clawback (automatic)',
  idempotency_key: lineKey(1, 'take_back'),
  idempotency_effect_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
};

describe('referral bonus clawback (18B, #4812)', () => {
  it('U1 mode > only 1 applies, dry-run reads, any other value gives back only, no cron is off', () => {
    const mode = (setting?: string, cronEnabled = true) =>
      referralBonusClawbackMode({ cronEnabled, setting });
    expect([
      mode('1'),
      mode('dry-run'),
      mode(undefined),
      mode('0'),
      mode('true'),
      mode('DRY-RUN'),
      mode(' 1'),
      mode('1', false),
    ]).toEqual([
      'apply',
      'dry-run',
      'restores-only',
      'restores-only',
      'restores-only',
      'restores-only',
      'restores-only',
      'off',
    ]);
  });

  it('U2 verdicts > a rejected word is final, an open reversal restorable, an approved order with none is given back', () => {
    expect(
      ['rejected', 'cancelled', 'reversed', 'declined', ' Rejected '].map((s) =>
        takeBackVerdictFor({ conversion_status: s }),
      ),
    ).toEqual(
      Array(5).fill({
        action: 'take_back',
        final: true,
        reason: 'source_rejected',
      }),
    );
    expect(
      takeBackVerdictFor({
        conversion_status: 'approved',
        partner_reversal_open_at: NOW,
      }),
    ).toEqual({
      action: 'take_back',
      final: false,
      reason: 'source_partner_reversed',
    });
    expect(
      [
        { conversion_status: 'approved' },
        { conversion_status: 'pending' },
        {
          conversion_status: 'approved',
          partner_reversal_open_at: '2026-11-01',
        },
      ].map((o) => takeBackVerdictFor(o)),
    ).toEqual(Array(3).fill({ action: 'none' }));
    expect(
      ['approved', 'paid', 'rejected', 'pending'].map(
        (s) => restoreVerdictFor({ conversion_status: s }).action,
      ),
    ).toEqual(['restore', 'restore', 'free_slot', 'wait']);
    expect(
      restoreVerdictFor({
        conversion_status: 'approved',
        partner_reversal_open_at: NOW,
      }),
    ).toEqual({ action: 'wait' });
  });

  it('U3 a final rejection > one debit on the inviter, the marker marked final, the slot freed; a second run reads nothing', async () => {
    const w = world({ orders: [rejected()] });
    expect(await w.run('apply')).toEqual({
      ...EMPTY,
      scanned: 1,
      tookBack: 1,
      slotsFreed: 1,
    });
    expect(w.adjustments.docs.map(plain)).toEqual([TAKE_BACK]);
    expect(w.bonus()).toMatchObject({
      conversion_status: 'approved',
      referral_bonus_reversal_open_at: NOW,
      referral_bonus_reversal_count: 1,
      referral_bonus_reversal_final_at: NOW,
    });
    expect(w.payouts.docs[0].voided_at).toEqual(NOW);
    expect(await w.run('apply', LATER)).toEqual(EMPTY);
    expect(w.adjustments.docs).toHaveLength(1);
    expect(w.net()).toBe(-10.5);
  });

  it('U4 an open partner reversal > a restorable take-back that keeps the slot counted', async () => {
    const w = world({ orders: [reversed()] });
    expect(await w.run('apply')).toEqual({ ...EMPTY, scanned: 1, tookBack: 1 });
    expect(w.adjustments.docs.map(plain)).toEqual([
      {
        ...TAKE_BACK,
        reason:
          "Referral bonus taken back: the partner reversed the friend's order 701",
        partner_reversal: {
          ...TAKE_BACK.partner_reversal,
          partner_status: 'reversed',
          final: false,
        },
      },
    ]);
    expect(w.payouts.docs[0].voided_at).toBeUndefined();
    expect(w.bonus().referral_bonus_reversal_final_at).toBeUndefined();
  });

  it('U5 a restored reversal > one credit for the same amount with the switch off, and the marker closed', async () => {
    const w = world({ orders: [reversed()] });
    await w.run('apply');
    delete w.order().partner_reversal_open_at;
    expect(await w.run('restores-only', LATER)).toEqual({
      ...EMPTY,
      // #5862 R-L3: the take-back pass no longer reads a bonus whose friend
      // order is approved with no open take-back, so only the give-back counts.
      scanned: 1,
      restored: 1,
    });
    const { final: _final, ...takeBackReversal } = TAKE_BACK.partner_reversal;
    expect(plain(w.adjustments.docs[1])).toEqual({
      ...TAKE_BACK,
      type: 'credit',
      reason:
        "Referral bonus given back: the friend's order 701 was confirmed again",
      partner_reversal: {
        ...takeBackReversal,
        kind: 'restore',
        partner_status: 'approved',
      },
      idempotency_key: lineKey(1, 'restore'),
    });
    expect(w.bonus().referral_bonus_reversal_open_at).toBeUndefined();
    expect(w.bonus().referral_bonus_reversal_count).toBe(1);
    expect(w.net()).toBe(0);
  });

  it('U6 a give-back whose write fails > keeps the marker open, and the next run gives it back', async () => {
    const w = world({ orders: [reversed()] });
    await w.run('apply');
    delete w.order().partner_reversal_open_at;
    w.adjustments.create.mockRejectedValueOnce(new TypeError('write failed'));
    expect(await w.run('restores-only', LATER)).toMatchObject({
      failed: 1,
      restored: 0,
    });
    expect(w.bonus().referral_bonus_reversal_open_at).toEqual(NOW);
    expect(await w.run('restores-only', LATER)).toMatchObject({
      failed: 0,
      restored: 1,
    });
    expect(w.net()).toBe(0);
  });

  it('U7 the switch off > never starts a take-back', async () => {
    const w = world({ orders: [rejected()] });
    expect(await w.run('restores-only')).toEqual({ ...EMPTY, scanned: 1 });
    expect(
      [w.adjustments.create, w.conversions.updateOne, w.payouts.updateOne].map(
        (m) => m.mock.calls.length,
      ),
    ).toEqual([0, 0, 0]);
  });

  it('U8 dry-run > counts and logs, writes nothing, give-backs included', async () => {
    const taking = world({ orders: [rejected()] });
    expect(await taking.run('dry-run')).toEqual({
      ...EMPTY,
      scanned: 1,
      wouldTakeBack: 1,
    });
    expect(taking.logger.log).toHaveBeenCalledWith(
      `Referral bonus clawback (dry-run) would take back ${BONUS} (source_rejected).`,
    );
    const giving = world({
      bonuses: [
        paidBonus({
          referral_bonus_reversal_open_at: NOW,
          referral_bonus_reversal_count: 1,
        }),
      ],
      lines: [line(1, 'take_back')],
    });
    expect(await giving.run('dry-run', LATER)).toEqual({
      ...EMPTY,
      scanned: 1,
      wouldRestore: 1,
    });
    for (const w of [taking, giving])
      expect(
        [
          w.adjustments.create,
          w.conversions.updateOne,
          w.payouts.updateOne,
        ].map((m) => m.mock.calls.length),
      ).toEqual([0, 0, 0]);
  });

  it('U9 a pending or voided bonus > is never read', async () => {
    const pending = world({
      orders: [rejected()],
      bonuses: [paidBonus({ conversion_status: 'pending' })],
    });
    const voided = world({
      orders: [rejected()],
      bonuses: [
        paidBonus({
          conversion_status: 'rejected',
          referral_bonus_void_reason: 'source_rejected',
        }),
      ],
    });
    expect([await pending.run('apply'), await voided.run('apply')]).toEqual([
      EMPTY,
      EMPTY,
    ]);
  });

  // #5862 R-L3: a bonus with no friend order is not a take-back candidate,
  // so it is not read at all; two orders under its keys are read and counted.
  it('U10 no friend order > not read; two friend orders > counted unmatched, nothing written', async () => {
    const none = world({ orders: [] });
    const two = world({
      orders: [rejected(), rejected({ _id: oid('64b0000000000000000018f2') })],
    });
    expect([await none.run('apply'), await two.run('apply')]).toEqual([
      EMPTY,
      { ...EMPTY, scanned: 1, unmatched: 1 },
    ]);
    expect(none.adjustments.docs).toEqual([]);
    expect(two.adjustments.docs).toEqual([]);
  });

  it('U11 a USD bonus or one with no currency > a USD line, as the gate groups it', async () => {
    for (const over of [{ currency: 'USD' }, { currency: undefined }]) {
      const w = world({ orders: [rejected()], bonuses: [paidBonus(over)] });
      await w.run('apply');
      expect(w.adjustments.docs.map((doc) => doc.currency)).toEqual(['USD']);
    }
  });

  it.each([
    [{ currency: 'thb' }, 'currency_unsupported'],
    [{ currency: 'EUR' }, 'currency_unsupported'],
    [{ payout: 0 }, 'amount_unreadable'],
    [{ payout: -1 }, 'amount_unreadable'],
    [{ payout: Number.NaN }, 'amount_unreadable'],
    [{ payout: '10.5' }, 'amount_unreadable'],
    [{ payout: 100_000_000.01 }, 'amount_unreadable'],
    [{ user_id: 'nobody', aff_sub1: undefined }, 'no_member'],
  ])('U12 a bonus %j > skipped (%s), nothing written', async (over, reason) => {
    const w = world({ orders: [rejected()], bonuses: [paidBonus(over)] });
    expect(await w.run('apply')).toEqual({ ...EMPTY, scanned: 1, skipped: 1 });
    expect(w.logger.warn).toHaveBeenCalledWith(
      `Referral bonus clawback skipped ${BONUS}: ${reason}.`,
    );
    expect(w.adjustments.docs).toEqual([]);
  });

  it('U13 a take-back line with no marker (crash) > the next run marks it whatever the switch says, then gives it back', async () => {
    const w = world({ lines: [line(1, 'take_back')] });
    expect(await w.run('restores-only')).toEqual({
      ...EMPTY,
      scanned: 1,
      tookBack: 1,
    });
    expect(w.bonus().referral_bonus_reversal_count).toBe(1);
    expect(await w.run('restores-only', LATER)).toEqual({
      ...EMPTY,
      // #5862 R-L3: the take-back pass no longer reads a bonus whose friend
      // order is approved with no open take-back, so only the give-back counts.
      scanned: 1,
      restored: 1,
    });
    expect(w.net()).toBe(0);
  });

  it('U14 a give-back line with an open marker (crash) > closed first, then a new rejection is episode 2', async () => {
    const w = world({
      orders: [rejected()],
      bonuses: [
        paidBonus({
          referral_bonus_reversal_open_at: NOW,
          referral_bonus_reversal_count: 1,
        }),
      ],
      lines: [line(1, 'take_back'), line(1, 'restore')],
    });
    expect(await w.run('apply', LATER)).toEqual({
      ...EMPTY,
      scanned: 2,
      restored: 1,
      tookBack: 1,
      slotsFreed: 1,
    });
    expect(w.adjustments.docs.map((doc) => doc.idempotency_key)).toEqual([
      lineKey(1, 'take_back'),
      lineKey(1, 'restore'),
      lineKey(2, 'take_back'),
    ]);
    expect(w.bonus()).toMatchObject({
      referral_bonus_reversal_open_at: LATER,
      referral_bonus_reversal_count: 2,
    });
    expect(w.net()).toBe(-10.5);
  });

  it('U15 a restorable take-back whose order then ends rejected > turns final: the slot is freed, and a later re-approval gives nothing back', async () => {
    const w = world({ orders: [reversed()] });
    await w.run('apply');
    w.order().conversion_status = 'rejected';
    delete w.order().partner_reversal_open_at;
    expect(await w.run('restores-only', LATER)).toEqual({
      ...EMPTY,
      scanned: 1,
      slotsFreed: 1,
    });
    expect(w.bonus().referral_bonus_reversal_final_at).toEqual(LATER);
    expect(w.payouts.docs[0].voided_at).toEqual(LATER);
    w.order().conversion_status = 'approved';
    expect(await w.run('restores-only', LATER)).toEqual(EMPTY);
    expect([w.adjustments.docs.length, w.net()]).toEqual([1, -10.5]);
  });

  it('U16 a marker another run moved first > counted lost; a final take-back freed its slot first', async () => {
    const w = world({ orders: [rejected()] });
    w.conversions.updateOne.mockResolvedValueOnce({
      matchedCount: 0,
      modifiedCount: 0,
    });
    expect(await w.run('apply')).toEqual({
      ...EMPTY,
      scanned: 1,
      slotsFreed: 1,
      lost: 1,
    });
    expect(w.bonus().referral_bonus_reversal_open_at).toBeUndefined();
  });

  it('U17 a write that throws > fails that bonus only, opens no marker for it, logs the error kind alone', async () => {
    const second = '64b0000000000000000018a2';
    const w = world({
      orders: [
        rejected(),
        rejected({
          _id: oid('64b0000000000000000018f2'),
          conversion_id: 702,
          legacy_point_payout_key: friendKey(702),
        }),
      ],
      bonuses: [
        paidBonus(),
        paidBonus({ datetime_conversion: LATER }, 702, second),
      ],
    });
    w.adjustments.create.mockRejectedValueOnce(
      new TypeError(`write failed for ${INVITER}`),
    );
    expect(await w.run('apply')).toEqual({
      ...EMPTY,
      scanned: 2,
      failed: 1,
      tookBack: 1,
      slotsFreed: 1,
    });
    expect(w.bonus().referral_bonus_reversal_open_at).toBeUndefined();
    expect(w.bonus(second).referral_bonus_reversal_count).toBe(1);
    expect(w.logger.error).toHaveBeenCalledWith(
      'Referral bonus clawback could not take back one bonus: TypeError.',
    );
    expect(JSON.stringify(w.logger.error.mock.calls)).not.toContain(INVITER);
  });

  it('U18 a racing writer already wrote the line > the duplicate key counts as written', async () => {
    // The racing writer read the same rejected order, so its line is final.
    const w = world({
      orders: [rejected()],
      lines: [
        {
          ...line(1, 'take_back'),
          partner_reversal: {
            ...(line(1, 'take_back').partner_reversal as Doc),
            final: true,
          },
        },
      ],
    });
    // This run read before the racing write: the unfinished line read
    // (#5862 L-7) and the candidate page's lines saw no line.
    w.adjustments.aggregate.mockReturnValueOnce({ exec: async () => [] });
    w.adjustments.find.mockReturnValueOnce({ lean: async () => [] });
    w.adjustments.findOne.mockReturnValueOnce({ lean: async () => null });
    expect(await w.run('apply')).toEqual({
      ...EMPTY,
      scanned: 1,
      tookBack: 1,
      slotsFreed: 1,
    });
    expect(w.adjustments.docs).toHaveLength(1);
  });

  it('U19 pages > a tie on the mint time is broken by _id, and each bonus is read once', async () => {
    const w = world({
      orders: [701, 702, 703].map((id, i) =>
        rejected({
          _id: oid(`64b0000000000000000018f${i + 1}`),
          conversion_id: id,
          legacy_point_payout_key: friendKey(id),
        }),
      ),
      bonuses: [701, 702, 703].map((id, i) =>
        paidBonus({}, id, `64b0000000000000000018a${i + 1}`),
      ),
    });
    expect(await w.run('apply', NOW, 2)).toEqual({
      ...EMPTY,
      scanned: 3,
      tookBack: 3,
      slotsFreed: 3,
    });
  });

  it('U20 off > reads nothing', async () => {
    const w = world({ orders: [rejected()] });
    expect(await w.run('off')).toEqual(EMPTY);
    expect(w.conversions.find).not.toHaveBeenCalled();
  });

  it('U21 a final take-back whose order is approved again > never given back; the slot stays freed', async () => {
    const w = world({ orders: [rejected()] });
    await w.run('apply');
    w.order().conversion_status = 'approved';
    expect(await w.run('restores-only', LATER)).toEqual(EMPTY);
    expect(w.bonus().referral_bonus_reversal_final_at).toEqual(NOW);
    expect([
      w.adjustments.docs.length,
      w.net(),
      w.payouts.docs[0].voided_at,
    ]).toEqual([1, -10.5, NOW]);
  });

  it('U22 a final take-back line with no marker (crash), the order approved since > finished as final from the line, never given back', async () => {
    const w = world({
      lines: [
        {
          ...line(1, 'take_back'),
          partner_reversal: {
            ...(line(1, 'take_back').partner_reversal as Doc),
            final: true,
          },
        },
      ],
    });
    expect(await w.run('restores-only')).toEqual({
      ...EMPTY,
      scanned: 1,
      tookBack: 1,
      slotsFreed: 1,
    });
    expect(w.bonus()).toMatchObject({
      referral_bonus_reversal_count: 1,
      referral_bonus_reversal_final_at: NOW,
    });
    expect(await w.run('restores-only', LATER)).toEqual(EMPTY);
    expect(w.net()).toBe(-10.5);
  });

  it('U23 an open take-back whose slot is freed but not marked final (crash) > marked final, never given back', async () => {
    const w = world({
      bonuses: [
        paidBonus({
          referral_bonus_reversal_open_at: NOW,
          referral_bonus_reversal_count: 1,
        }),
      ],
      lines: [line(1, 'take_back')],
    });
    w.payouts.docs[0].voided_at = NOW;
    expect(await w.run('restores-only', LATER)).toEqual({
      ...EMPTY,
      scanned: 1,
      waiting: 1,
    });
    expect(w.bonus().referral_bonus_reversal_final_at).toEqual(LATER);
    expect(w.adjustments.docs).toHaveLength(1);
  });

  it('U24 a final take-back on a stale give-back page > never given back', async () => {
    const final = paidBonus({
      referral_bonus_reversal_open_at: NOW,
      referral_bonus_reversal_count: 1,
      referral_bonus_reversal_final_at: NOW,
    });
    const w = world({ bonuses: [final], lines: [line(1, 'take_back')] });
    w.conversions.find.mockImplementationOnce(() => ({
      lean: async () => [{ ...final }],
    }));
    expect(await w.run('restores-only', LATER)).toEqual({
      ...EMPTY,
      scanned: 1,
      waiting: 1,
    });
    expect(w.adjustments.docs).toHaveLength(1);
  });

  it('U25 another run took back episode 1 as not final and gave it back; this run, on an older page, reads the order rejected > its write finds that line, frees no slot, and loses the marker', async () => {
    const w = world({
      orders: [rejected()],
      bonuses: [paidBonus({ referral_bonus_reversal_count: 1 })],
      lines: [
        {
          ...line(1, 'take_back'),
          partner_reversal: { kind: 'take_back', final: false },
        },
        line(1, 'restore'),
      ],
    });
    // This run's pages are from before the other run: no count, no lines.
    // (#5862 R-L3: the give-back page, the take-back line read, the
    // candidate page and its lines, in that order.)
    w.conversions.find.mockImplementationOnce(() => ({ lean: async () => [] }));
    w.adjustments.aggregate.mockImplementationOnce(() => ({
      exec: async () => [],
    }));
    w.conversions.aggregate.mockImplementationOnce(() => ({
      exec: async () => [paidBonus()],
    }));
    w.adjustments.find.mockImplementationOnce(() => ({ lean: async () => [] }));
    expect(await w.run('apply')).toEqual({ ...EMPTY, scanned: 1, lost: 1 });
    expect(w.payouts.docs[0].voided_at).toBeUndefined();
    expect(w.adjustments.docs).toHaveLength(2);
    expect(w.net()).toBe(0);
  });

  it('U26 the stored count moves between the page read and the marker close > the close is lost, the newer marker stays open', async () => {
    const w = world({
      bonuses: [
        paidBonus({
          referral_bonus_reversal_open_at: NOW,
          referral_bonus_reversal_count: 1,
        }),
      ],
      lines: [line(1, 'take_back')],
    });
    const create = w.adjustments.create.getMockImplementation() as (
      doc: Doc,
    ) => Promise<Doc>;
    w.adjustments.create.mockImplementationOnce(async (doc: Doc) => {
      // Another run closed episode 1 and opened episode 2 meanwhile.
      w.bonus().referral_bonus_reversal_count = 2;
      return create(doc);
    });
    expect(await w.run('restores-only', LATER)).toEqual({
      ...EMPTY,
      scanned: 1,
      lost: 1,
    });
    expect(w.bonus()).toMatchObject({
      referral_bonus_reversal_open_at: NOW,
      referral_bonus_reversal_count: 2,
    });
  });

  // #5862 R-L3: the cap now counts take-back candidates (bonuses whose friend
  // order is rejected or taken back), and stays as a safety net.
  it('U27 more candidates than the page cap > capped, logged at error level, and the run goes on', async () => {
    const bonuses = Array.from({ length: 51 }, (_, i) =>
      paidBonus(
        {},
        1000 + i,
        `64b00000000000000000${(0x1000 + i).toString(16)}`,
      ),
    );
    const orders = Array.from({ length: 51 }, (_, i) =>
      friendOrder(
        { conversion_status: 'rejected' },
        1000 + i,
        `64b00000000000000000${(0x2000 + i).toString(16)}`,
      ),
    );
    const w = world({ orders, bonuses });
    expect(await w.run('dry-run', NOW, 1)).toMatchObject({
      capped: true,
      scanned: 50,
      failed: 0,
    });
    expect(w.logger.error).toHaveBeenCalledWith(
      'Referral bonus clawback stopped the take-back pass at the page cap (50 pages of 1); the bonuses after it were not read.',
    );
  });

  // #5862 R-L3: paid bonuses on approved orders used to fill the page cap, so
  // a newer bonus on a rejected order was never read and stayed paid.
  // #5862 review round 1, L-7: the unfinished take-back line read keeps only
  // lines whose bonus is still paid, unmarked and one episode behind, so
  // finished take-backs no longer fill its page cap ahead of a newer line a
  // crash left.
  it('#5862 L-7 sixty final take-backs, sixty given back and sixty lines on bonuses no longer paid, then a newer line a crash left on a bonus whose order was confirmed again, one per page > that line is found and finished, not capped', async () => {
    const hexOf = (i: number) =>
      `64b000000000000000${(0xa00000 + i).toString(16)}`;
    // Final: the marker stays open. Given back: unmarked, its count caught up
    // with its line's episode. No longer paid: unmarked and one episode
    // behind, but its status left approved, so it is not finished either.
    const done = Array.from({ length: 180 }, (_, i) =>
      paidBonus(
        i < 60
          ? {
              referral_bonus_reversal_open_at: NOW,
              referral_bonus_reversal_count: 1,
              referral_bonus_reversal_final_at: NOW,
            }
          : i < 120
            ? { referral_bonus_reversal_count: 1 }
            : { conversion_status: 'pending' },
        900 + i,
        hexOf(i),
      ),
    );
    // Oldest first: their lines, then the one a crash left.
    const lines = [
      ...done.flatMap((_, i) =>
        i >= 60 && i < 120
          ? [line(1, 'take_back', hexOf(i)), line(1, 'restore', hexOf(i))]
          : [line(1, 'take_back', hexOf(i))],
      ),
      line(1, 'take_back'),
    ];
    const w = world({ bonuses: [...done, paidBonus()], lines });

    expect(await w.run('restores-only', NOW, 1)).toEqual({
      ...EMPTY,
      scanned: 1,
      tookBack: 1,
    });
    expect(w.bonus()).toMatchObject({
      referral_bonus_reversal_open_at: NOW,
      referral_bonus_reversal_count: 1,
    });
    expect(w.adjustments.docs).toHaveLength(241);
    expect(w.logger.error).not.toHaveBeenCalled();
  });

  it('#5862 L-7 three lines a crash left, one per page > each is finished once over three pages; the next run finds no line to finish and gives each back once', async () => {
    const hexes = [
      '64b0000000000000000018a2',
      '64b0000000000000000018a3',
      BONUS,
    ];
    const w = world({
      orders: hexes.map((_, i) =>
        friendOrder(
          { legacy_point_payout_key: friendKey(801 + i) },
          801 + i,
          `64b0000000000000000018e${i + 1}`,
        ),
      ),
      bonuses: hexes.map((hex, i) => paidBonus({}, 801 + i, hex)),
      lines: hexes.map((hex) => line(1, 'take_back', hex)),
    });

    expect(await w.run('restores-only', NOW, 1)).toEqual({
      ...EMPTY,
      scanned: 3,
      tookBack: 3,
    });
    // Three full pages, then the read that comes back empty.
    expect(w.adjustments.aggregate).toHaveBeenCalledTimes(4);
    // #5862 round 3 L-2: every unfinished-line read is time-bounded.
    for (const call of w.adjustments.aggregate.mock.calls)
      expect(call[1]).toEqual({ maxTimeMS: 20_000 });
    for (const hex of hexes)
      expect(w.bonus(hex)).toMatchObject({ referral_bonus_reversal_count: 1 });
    w.adjustments.aggregate.mockClear();

    // The orders were confirmed again, so the next run gives each back; the
    // unfinished line read finds none of the three lines.
    expect(await w.run('restores-only', LATER, 1)).toEqual({
      ...EMPTY,
      scanned: 3,
      restored: 3,
    });
    expect(w.adjustments.aggregate).toHaveBeenCalledTimes(1);
    expect(
      w.adjustments.docs.map((doc) => String(doc.idempotency_key)).sort(),
    ).toEqual(
      hexes
        .flatMap((hex) => [
          lineKey(1, 'restore', hex),
          lineKey(1, 'take_back', hex),
        ])
        .sort(),
    );
  });

  it('#5862 U27b 60 paid bonuses on approved orders and a newer one on a rejected order, one per page > only the candidate is read and taken back, not capped', async () => {
    const clean = Array.from({ length: 60 }, (_, i) =>
      paidBonus(
        { datetime_conversion: new Date(Date.UTC(2026, 9, 1, 0, i)) },
        3000 + i,
        `64b00000000000000000${(0x3000 + i).toString(16)}`,
      ),
    );
    const cleanOrders = Array.from({ length: 60 }, (_, i) =>
      friendOrder(
        {},
        3000 + i,
        `64b00000000000000000${(0x4000 + i).toString(16)}`,
      ),
    );
    const w = world({
      bonuses: [...clean, paidBonus({}, 701, BONUS)],
      orders: [...cleanOrders, rejected()],
    });

    expect(await w.run('apply', NOW, 1)).toEqual({
      ...EMPTY,
      scanned: 1,
      tookBack: 1,
      slotsFreed: 1,
    });
    expect(w.adjustments.docs.map((doc) => doc.idempotency_key)).toEqual([
      lineKey(1, 'take_back'),
    ]);
    expect(w.logger.error).not.toHaveBeenCalled();
  });

  it('U28 a payout with more than 2 decimals (a cap with more decimals) > taken back exactly', async () => {
    const w = world({
      orders: [rejected()],
      bonuses: [paidBonus({ payout: 10.555 })],
    });
    expect(await w.run('apply')).toEqual({
      ...EMPTY,
      scanned: 1,
      tookBack: 1,
      slotsFreed: 1,
    });
    expect(w.adjustments.docs.map((doc) => doc.amount)).toEqual([10.555]);
  });

  it('U29 the slot write in the free_slot branch throws > the next run frees the slot, then marks the take-back final', async () => {
    const w = world({ orders: [reversed()] });
    await w.run('apply');
    w.order().conversion_status = 'rejected';
    delete w.order().partner_reversal_open_at;
    w.payouts.updateOne.mockRejectedValueOnce(new TypeError('write failed'));
    expect(await w.run('restores-only', LATER)).toMatchObject({
      failed: 1,
      slotsFreed: 0,
    });
    expect(w.bonus().referral_bonus_reversal_final_at).toBeUndefined();
    expect(await w.run('restores-only', LATER)).toMatchObject({
      failed: 0,
      slotsFreed: 1,
    });
    expect([
      w.payouts.docs[0].voided_at,
      w.bonus().referral_bonus_reversal_final_at,
    ]).toEqual([LATER, LATER]);
  });
});

/*
 * 18B slice 2 (#4812): the inviter is told about each line a run creates, once,
 * keyed by the line: never for a line that already existed, never in dry-run,
 * and a failed send never fails the take-back or the give-back.
 */
describe('referral bonus clawback notices (18B slice 2, #4812)', () => {
  const told = (kind: 'take_back' | 'restore', n = 1) => ({
    kind,
    userId: INVITER,
    amount: 10.5,
    currency: 'THB',
    reference: '701',
    idempotencyKey: lineKey(n, kind),
  });
  const notifier = () => jest.fn().mockResolvedValue({ status: 'sent' });
  const openBonus = () =>
    paidBonus({
      referral_bonus_reversal_open_at: NOW,
      referral_bonus_reversal_count: 1,
    });
  /** A line as the step stores it: it carries the friend's conversion id. */
  const storedLine = (n: number, kind: 'take_back' | 'restore') => {
    const stored = line(n, kind);
    return {
      ...stored,
      partner_reversal: {
        ...(stored.partner_reversal as Doc),
        conversion_id: '701',
      },
    };
  };
  /**
   * The notification ledger's at-most-once claim, modelled as
   * notification.service.spec models it: one row per
   * `<event>:<channel>:<occurrence>`, and a second claim of a key loses (the
   * unique index `uniq_notification_delivery_idempotency_key`).
   */
  const ledger = () => {
    const claimed = new Set<string>();
    const dispatch = jest.fn(
      async (input: { event: string; occurrenceId: string }) => {
        for (const channel of ['in_app', 'email', 'push', 'line'])
          claimed.add(`${input.event}:${channel}:${input.occurrenceId}`);
        return { status: 'sent' };
      },
    );
    const notify = buildReferralBonusClawbackNotifyHook({ dispatch } as never);
    return { dispatch, claimed, notify };
  };
  const sentKeys = (dispatch: jest.Mock) =>
    dispatch.mock.calls.map(([input]) => [input.event, input.occurrenceId]);

  it('S2-U1 a take-back this run writes > the inviter is told once, keyed by the line; a later run on a stale page finds the line and tells nothing', async () => {
    const notify = notifier();
    const w = world({ orders: [reversed()], notify });
    expect(await w.run('apply')).toMatchObject({ tookBack: 1 });
    expect(notify.mock.calls).toEqual([[told('take_back')]]);
    // A later run whose pages were read before the marker: it reaches the
    // write, finds the line stored, and loses the marker. (#5862 R-L3: the
    // give-back page, the take-back line read, the candidate page and its
    // lines, in that order.)
    w.conversions.find.mockImplementationOnce(() => ({ lean: async () => [] }));
    w.adjustments.aggregate.mockImplementationOnce(() => ({
      exec: async () => [],
    }));
    w.conversions.aggregate.mockImplementationOnce(() => ({
      exec: async () => [paidBonus()],
    }));
    w.adjustments.find.mockImplementationOnce(() => ({ lean: async () => [] }));
    expect(await w.run('apply', LATER)).toMatchObject({ lost: 1 });
    expect(w.adjustments.docs).toHaveLength(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('S2-U2 a give-back this run writes > the inviter is told once, keyed by the give-back line', async () => {
    const notify = notifier();
    const w = world({ orders: [reversed()], notify });
    await w.run('apply');
    delete w.order().partner_reversal_open_at;
    expect(await w.run('restores-only', LATER)).toMatchObject({ restored: 1 });
    expect(notify.mock.calls).toEqual([[told('take_back')], [told('restore')]]);
  });

  it('S2-U3 a take-back line a crashed run wrote before its notice > the run that finishes it sends the notice once; a run that finds it announced sends nothing new', async () => {
    const sent = ledger();
    const w = world({
      lines: [storedLine(1, 'take_back')],
      notify: sent.notify,
    });
    expect(await w.run('restores-only')).toMatchObject({ tookBack: 1 });
    expect(sentKeys(sent.dispatch)).toEqual([
      ['referral.bonus_taken_back', lineKey(1, 'take_back')],
    ]);
    expect(sent.claimed.size).toBe(4);
    // Another crash, after the notice and before the marker: the next run
    // finishes from the line again, and every channel's claim is refused.
    delete w.bonus().referral_bonus_reversal_open_at;
    delete w.bonus().referral_bonus_reversal_count;
    expect(await w.run('restores-only', LATER)).toMatchObject({ tookBack: 1 });
    expect(sent.dispatch).toHaveBeenCalledTimes(2);
    expect(sent.claimed.size).toBe(4);
  });

  it('S2-U4 a racing writer stored the take-back line first > the duplicate key tells nothing', async () => {
    const notify = notifier();
    const w = world({
      orders: [rejected()],
      lines: [line(1, 'take_back')],
      notify,
    });
    // This run read before the racing write: the unfinished line read
    // (#5862 L-7) and the candidate page's lines saw no line.
    w.adjustments.aggregate.mockReturnValueOnce({ exec: async () => [] });
    w.adjustments.find.mockReturnValueOnce({ lean: async () => [] });
    w.adjustments.findOne.mockReturnValueOnce({ lean: async () => null });
    expect(await w.run('apply')).toMatchObject({ tookBack: 1 });
    expect(notify).not.toHaveBeenCalled();
  });

  it('S2-U5 a give-back line a racing run stored after the page read > tells nothing', async () => {
    const notify = notifier();
    const w = world({
      bonuses: [openBonus()],
      lines: [line(1, 'take_back'), line(1, 'restore')],
      notify,
    });
    w.adjustments.find.mockReturnValueOnce({
      lean: async () => [line(1, 'take_back')],
    });
    expect(await w.run('restores-only', LATER)).toMatchObject({ restored: 1 });
    expect(w.adjustments.docs).toHaveLength(2);
    expect(notify).not.toHaveBeenCalled();
  });

  it('S2-U6 dry-run > tells nothing, take-backs and give-backs alike', async () => {
    const notify = notifier();
    const taking = world({ orders: [rejected()], notify });
    expect(await taking.run('dry-run')).toMatchObject({ wouldTakeBack: 1 });
    const giving = world({
      bonuses: [openBonus()],
      lines: [line(1, 'take_back')],
      notify,
    });
    expect(await giving.run('dry-run', LATER)).toMatchObject({
      wouldRestore: 1,
    });
    // Lines a crash left: dry-run finishes neither, so it repeats no notice.
    const unmarked = world({ lines: [storedLine(1, 'take_back')], notify });
    expect(await unmarked.run('dry-run')).toMatchObject({ wouldTakeBack: 1 });
    const unclosed = world({
      bonuses: [openBonus()],
      lines: [storedLine(1, 'take_back'), storedLine(1, 'restore')],
      notify,
    });
    expect(await unclosed.run('dry-run', LATER)).toMatchObject({
      wouldRestore: 1,
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it('S2-U7 a send that throws > counted in notifyFailed with only its error kind logged; the take-back and the give-back still count', async () => {
    const notify = jest
      .fn()
      .mockRejectedValue(new TypeError(`send failed for ${INVITER} 10.5`));
    const w = world({ orders: [reversed()], notify });
    expect(await w.run('apply')).toEqual({
      ...EMPTY,
      scanned: 1,
      tookBack: 1,
      notifyFailed: 1,
    });
    delete w.order().partner_reversal_open_at;
    expect(await w.run('restores-only', LATER)).toEqual({
      ...EMPTY,
      // #5862 R-L3: the take-back pass no longer reads a bonus whose friend
      // order is approved with no open take-back, so only the give-back counts.
      scanned: 1,
      restored: 1,
      notifyFailed: 1,
    });
    expect(notify).toHaveBeenCalledTimes(2);
    expect(w.net()).toBe(0);
    expect(w.logger.error).not.toHaveBeenCalled();
    expect(w.logger.warn.mock.calls).toEqual([
      ['Referral bonus clawback could not send a notice: TypeError.'],
      ['Referral bonus clawback could not send a notice: TypeError.'],
    ]);
    expect(
      JSON.stringify([w.logger.log.mock.calls, w.logger.warn.mock.calls]),
    ).not.toMatch(new RegExp(`${INVITER}|10\\.5`));
  });

  it('S2-U8 a take-back this run writes whose marker write then matches nothing > the inviter is still told once', async () => {
    const notify = notifier();
    const w = world({ orders: [reversed()], notify });
    w.conversions.updateOne.mockResolvedValueOnce({
      matchedCount: 0,
      modifiedCount: 0,
    });
    expect(await w.run('apply')).toEqual({ ...EMPTY, scanned: 1, lost: 1 });
    expect(w.adjustments.docs).toHaveLength(1);
    expect(notify.mock.calls).toEqual([[told('take_back')]]);
  });

  it('S2-U9 a give-back line a crashed run wrote before its notice > the run that closes the marker sends the notice once; a run that finds it announced sends nothing new', async () => {
    const sent = ledger();
    const w = world({
      bonuses: [openBonus()],
      lines: [storedLine(1, 'take_back'), storedLine(1, 'restore')],
      notify: sent.notify,
    });
    expect(await w.run('restores-only', LATER)).toMatchObject({ restored: 1 });
    expect(sentKeys(sent.dispatch)).toEqual([
      ['referral.bonus_restored', lineKey(1, 'restore')],
    ]);
    expect(sent.claimed.size).toBe(4);
    // Another crash, after the notice and before the close: the next run
    // closes from the line again, and every channel's claim is refused.
    w.bonus().referral_bonus_reversal_open_at = LATER;
    expect(await w.run('restores-only', LATER)).toMatchObject({ restored: 1 });
    expect(sent.dispatch).toHaveBeenCalledTimes(2);
    expect(sent.claimed.size).toBe(4);
  });
});
