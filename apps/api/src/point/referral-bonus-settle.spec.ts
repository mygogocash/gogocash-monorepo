import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';
import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import { fakePayoutRecordsDb } from '../test-support/payout-records-fake-db';
import { recordPayoutSource } from 'src/withdraw/payout-record-dual-write';
import {
  readFriendOrders,
  referralBonusSettleMode,
  settleReferralBonuses,
} from './referral-bonus-settle';

const NOW = new Date('2026-10-29T02:00:00.000Z');
const LATER = new Date('2026-10-30T02:00:00.000Z');
const friendKey = (conversionId: number) =>
  `legacy:purchase:conversion:involve:default:${conversionId}`;
const bonusKey = (conversionId: number) =>
  `referral:bonus:v1:source:${friendKey(conversionId)}`;

type Doc = Record<string, unknown> & { _id: string };
type Filter = Record<string, unknown>;
type FindOptions = { limit?: number; sort?: Record<string, 1 | -1> };

/*
 * An in-memory stand-in for the collections the settle step touches. It applies
 * the operators the step's queries use with Mongo's semantics: a null equality
 * also matches a missing field, `$ne` is the negation of equality, and a Date
 * compares by its time. So a compare-and-set whose pinned status has moved
 * matches nothing, as it would in the database.
 */
function isOperatorObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value) || value instanceof Date) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => key.startsWith('$'));
}

function compareValues(a: unknown, b: unknown): number {
  const left = a instanceof Date ? a.getTime() : (a as number | string);
  const right = b instanceof Date ? b.getTime() : (b as number | string);
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function fieldMatches(value: unknown, condition: unknown): boolean {
  if (isOperatorObject(condition)) {
    return Object.entries(condition).every(([op, arg]) => {
      switch (op) {
        case '$in':
          return (arg as unknown[]).some((item) => fieldMatches(value, item));
        case '$ne':
          return !fieldMatches(value, arg);
        case '$exists':
          return (value !== undefined) === arg;
        case '$type':
          if (arg !== 'string') {
            throw new Error(`the fake does not implement $type ${String(arg)}`);
          }
          return typeof value === 'string';
        case '$lte':
          return (
            value !== undefined &&
            value !== null &&
            Number(value) <= Number(arg)
          );
        case '$gt':
          return (
            value !== undefined &&
            value !== null &&
            compareValues(value, arg) > 0
          );
        default:
          throw new Error(`the fake does not implement ${op}`);
      }
    });
  }
  if (condition === null) return value === undefined || value === null;
  if (value instanceof Date && condition instanceof Date) {
    return value.getTime() === condition.getTime();
  }
  return value === condition;
}

function matches(doc: Doc, filter: Filter): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$and') {
      return (condition as Filter[]).every((clause) => matches(doc, clause));
    }
    if (key === '$or') {
      return (condition as Filter[]).some((clause) => matches(doc, clause));
    }
    return fieldMatches(doc[key], condition);
  });
}

function sortDocs(docs: Doc[], sort: Record<string, 1 | -1>): Doc[] {
  return [...docs].sort((left, right) => {
    for (const [field, direction] of Object.entries(sort)) {
      const order = compareValues(left[field], right[field]);
      if (order !== 0) return order * direction;
    }
    return 0;
  });
}

function fakeCollection(docs: Doc[]) {
  return {
    docs,
    find: jest.fn(
      (filter: Filter, _projection?: unknown, options: FindOptions = {}) => ({
        lean: async () => {
          let found = docs.filter((doc) => matches(doc, filter));
          if (options.sort) found = sortDocs(found, options.sort);
          if (options.limit !== undefined)
            found = found.slice(0, options.limit);
          return found.map((doc) => ({ ...doc }));
        },
      }),
    ),
    updateOne: jest.fn(
      async (filter: Filter, update: { $set?: Record<string, unknown> }) => {
        const doc = docs.find((candidate) => matches(candidate, filter));
        if (!doc) return { matchedCount: 0, modifiedCount: 0 };
        Object.assign(doc, update.$set ?? {});
        return { matchedCount: 1, modifiedCount: 1 };
      },
    ),
  };
}

function bonusRow(conversionId = 701, over: Partial<Doc> = {}): Doc {
  return {
    _id: `bonus-${conversionId}`,
    offer_name: REFERRAL_BONUS_OFFER_NAME,
    conversion_status: 'pending',
    user_id: 'referrer-1',
    payout: 10,
    currency: 'THB',
    datetime_conversion: new Date('2026-10-28T03:00:00.000Z'),
    referral_bonus_payout_key: bonusKey(conversionId),
    referral_bonus_source_conversion_id: conversionId,
    ...over,
  } as Doc;
}

function sourceRow(conversionId = 701, over: Partial<Doc> = {}): Doc {
  return {
    _id: `source-${conversionId}`,
    conversion_id: conversionId,
    source: 'involve',
    conversion_status: 'approved',
    legacy_point_payout_key: friendKey(conversionId),
    partner_status: 'paid',
    partner_paid_at: new Date('2026-10-28T04:00:00.000Z'),
    ...over,
  } as Doc;
}

function payoutRow(conversionId = 701, over: Partial<Doc> = {}): Doc {
  return {
    _id: `payout-${conversionId}`,
    idempotency_key: bonusKey(conversionId),
    referrer_id: 'referrer-1',
    referee_id: 'friend-1',
    source_conversion_id: conversionId,
    ...over,
  } as Doc;
}

function arrange(conversions: Doc[], payouts: Doc[] = [payoutRow()]) {
  const conversionModel = fakeCollection(conversions);
  const referralPayoutModel = fakeCollection(payouts);
  const notify = jest.fn(async () => undefined);
  const deps = { conversionModel, referralPayoutModel, notify } as never;
  return { conversionModel, referralPayoutModel, notify, deps };
}

const byId = (docs: Doc[], id: string) =>
  docs.find((doc) => doc._id === id) as Doc;

describe('settleReferralBonuses (#3484 S2a)', () => {
  it('promotes a bonus whose friend order is partner-paid, once, and a second run changes nothing', async () => {
    const { conversionModel, notify, deps } = arrange([
      bonusRow(),
      sourceRow(),
    ]);

    const first = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
    });
    expect(first.promoted).toBe(1);
    expect(byId(conversionModel.docs, 'bonus-701')).toEqual(
      expect.objectContaining({
        conversion_status: 'approved',
        referral_bonus_settled_at: NOW,
      }),
    );

    const second = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
    });
    expect(second.promoted).toBe(0);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('announces the credit at promotion, keyed by the bonus payout key', async () => {
    const { notify, deps } = arrange([bonusRow(), sourceRow()]);

    await settleReferralBonuses(deps, { mode: 'apply', now: NOW });

    expect(notify).toHaveBeenCalledWith({
      userId: 'referrer-1',
      amount: 10,
      currency: 'THB',
      idempotencyKey: bonusKey(701),
    });
  });

  it('promotes a legacy paid Involve source, which still reads as partner-paid', async () => {
    const { conversionModel, deps } = arrange([
      bonusRow(),
      sourceRow(701, {
        conversion_status: 'paid',
        partner_status: undefined,
        partner_paid_at: undefined,
      }),
    ]);

    const result = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
    });

    expect(result.promoted).toBe(1);
    expect(byId(conversionModel.docs, 'bonus-701').conversion_status).toBe(
      'approved',
    );
  });

  it.each([
    [
      'an AccessTrade success, which never counts as paid',
      {
        source: 'accesstrade',
        conversion_status: 'approved',
        partner_status: 'success',
        partner_paid_at: undefined,
      },
    ],
    [
      'an Involve approval with no paid word',
      {
        conversion_status: 'approved',
        partner_status: 'approved',
        partner_paid_at: undefined,
      },
    ],
  ])(
    'leaves the bonus pending while its source is %s',
    async (_label, over) => {
      const { conversionModel, notify, deps } = arrange([
        bonusRow(),
        sourceRow(701, over),
      ]);

      const result = await settleReferralBonuses(deps, {
        mode: 'apply',
        now: NOW,
      });

      expect(result.promoted).toBe(0);
      expect(result.waiting).toBe(1);
      expect(result.unmatched).toBe(0);
      expect(byId(conversionModel.docs, 'bonus-701').conversion_status).toBe(
        'pending',
      );
      expect(notify).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['now quarantined', { conversion_status: 'quarantined' }],
    [
      'approved but held by the reconciliation quarantine',
      { legacy_point_reconciliation_status: 'quarantined' },
    ],
  ])(
    'does not promote a partner-paid source that is %s, and leaves its payout alone',
    async (_label, over) => {
      const { conversionModel, referralPayoutModel, notify, deps } = arrange([
        bonusRow(),
        sourceRow(701, over),
      ]);

      const result = await settleReferralBonuses(deps, {
        mode: 'apply',
        now: NOW,
      });

      expect(result.promoted).toBe(0);
      expect(byId(conversionModel.docs, 'bonus-701').conversion_status).toBe(
        'pending',
      );
      expect(referralPayoutModel.docs[0].voided_at).toBeUndefined();
      expect(notify).not.toHaveBeenCalled();
    },
  );

  it.each(['rejected', 'reversed', 'cancelled', 'declined'])(
    'voids a bonus whose partner-paid source is now %s, and voids its payout row',
    async (status) => {
      const { conversionModel, referralPayoutModel, notify, deps } = arrange([
        bonusRow(),
        sourceRow(701, { conversion_status: status }),
      ]);

      const result = await settleReferralBonuses(deps, {
        mode: 'apply',
        now: NOW,
      });

      expect(result.voided).toBe(1);
      expect(result.promoted).toBe(0);
      expect(byId(conversionModel.docs, 'bonus-701')).toEqual(
        expect.objectContaining({
          conversion_status: 'rejected',
          referral_bonus_void_reason: `source_${status}`,
        }),
      );
      expect(referralPayoutModel.docs[0]).toEqual(
        expect.objectContaining({ voided_at: NOW }),
      );
      expect(notify).not.toHaveBeenCalled();
    },
  );

  it('voids a bonus whose unpaid source was rejected, which needs no paid word', async () => {
    const { conversionModel, referralPayoutModel, deps } = arrange([
      bonusRow(),
      sourceRow(701, {
        conversion_status: 'rejected',
        partner_status: 'rejected',
        partner_paid_at: undefined,
      }),
    ]);

    const result = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
    });

    expect(result.voided).toBe(1);
    expect(byId(conversionModel.docs, 'bonus-701').conversion_status).toBe(
      'rejected',
    );
    expect(referralPayoutModel.docs[0].voided_at).toEqual(NOW);
  });

  it('does not let bonuses that never settle hold up the partner-paid one or the rejected one behind them', async () => {
    const { conversionModel, referralPayoutModel, deps } = arrange(
      [
        bonusRow(701, {
          datetime_conversion: new Date('2026-10-28T01:00:00.000Z'),
        }),
        sourceRow(701, {
          source: 'accesstrade',
          conversion_status: 'approved',
          partner_status: 'success',
          partner_paid_at: undefined,
        }),
        bonusRow(702, {
          datetime_conversion: new Date('2026-10-28T02:00:00.000Z'),
        }),
        sourceRow(702, {
          conversion_status: 'approved',
          partner_status: 'approved',
          partner_paid_at: undefined,
        }),
        bonusRow(703, {
          datetime_conversion: new Date('2026-10-28T03:00:00.000Z'),
        }),
        sourceRow(703),
        bonusRow(704, {
          datetime_conversion: new Date('2026-10-28T04:00:00.000Z'),
        }),
        sourceRow(704, { conversion_status: 'rejected' }),
      ],
      [payoutRow(701), payoutRow(702), payoutRow(703), payoutRow(704)],
    );

    const result = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
      batchSize: 2,
    });

    expect(result).toEqual(
      expect.objectContaining({ promoted: 1, voided: 1, waiting: 2 }),
    );
    expect(byId(conversionModel.docs, 'bonus-703').conversion_status).toBe(
      'approved',
    );
    expect(byId(conversionModel.docs, 'bonus-704').conversion_status).toBe(
      'rejected',
    );
    expect(
      referralPayoutModel.docs.find((row) => row._id === 'payout-704')
        ?.voided_at,
    ).toEqual(NOW);
  });

  it('walks the whole pending set in pages, oldest first, and stops at the first short page', async () => {
    const { conversionModel, notify, deps } = arrange(
      [
        bonusRow(703, {
          datetime_conversion: new Date('2026-10-28T05:00:00.000Z'),
        }),
        sourceRow(703),
        bonusRow(701, {
          datetime_conversion: new Date('2026-10-28T01:00:00.000Z'),
        }),
        sourceRow(701),
        bonusRow(702, {
          datetime_conversion: new Date('2026-10-28T03:00:00.000Z'),
        }),
        sourceRow(702),
      ],
      [payoutRow(701), payoutRow(702), payoutRow(703)],
    );

    const result = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
      batchSize: 2,
    });

    expect(result).toEqual(
      expect.objectContaining({ scanned: 3, promoted: 3, capped: false }),
    );
    const announced = (
      notify.mock.calls as unknown as Array<[{ idempotencyKey: string }]>
    ).map(([input]) => input.idempotencyKey);
    expect(announced).toEqual([bonusKey(701), bonusKey(702), bonusKey(703)]);
    expect(byId(conversionModel.docs, 'bonus-703').conversion_status).toBe(
      'approved',
    );
  });

  it('stops at the page cap and says so, leaving the rest for the next night', async () => {
    const waiting = Array.from({ length: 51 }, (_, index) => 1000 + index);
    const conversions = [
      ...waiting.flatMap((id) => [
        bonusRow(id, {
          datetime_conversion: new Date(Date.UTC(2026, 9, 28) + id * 1000),
        }),
        sourceRow(id, {
          conversion_status: 'approved',
          partner_status: 'approved',
          partner_paid_at: undefined,
        }),
      ]),
      bonusRow(2000, {
        datetime_conversion: new Date('2026-10-29T00:00:00.000Z'),
      }),
      sourceRow(2000),
    ];
    const { conversionModel, deps } = arrange(
      conversions,
      [...waiting, 2000].map((id) => payoutRow(id)),
    );

    const result = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
      batchSize: 1,
    });

    expect(result).toEqual(
      expect.objectContaining({ scanned: 50, waiting: 50, promoted: 0 }),
    );
    expect(result.capped).toBe(true);
    expect(byId(conversionModel.docs, 'bonus-2000').conversion_status).toBe(
      'pending',
    );
  });

  it('finds the friend order by its conversion id AND its payout key, never by conversion id alone', async () => {
    const { conversionModel, deps } = arrange([
      bonusRow(),
      // The same network id on a different purchase: approved and partner-paid,
      // but not this friend's order.
      sourceRow(701, { legacy_point_payout_key: friendKey(999) }),
    ]);

    const result = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
    });

    expect(result.promoted).toBe(0);
    expect(result.unmatched).toBe(1);
    expect(byId(conversionModel.docs, 'bonus-701').conversion_status).toBe(
      'pending',
    );
  });

  it('counts a friend order that does not match exactly one row as unmatched, not as waiting', async () => {
    const { conversionModel, deps } = arrange([
      bonusRow(),
      sourceRow(701, { _id: 'source-701a' }),
      sourceRow(701, { _id: 'source-701b' }),
    ]);

    const result = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
    });

    expect(result.promoted).toBe(0);
    expect(result.unmatched).toBe(1);
    expect(result.waiting).toBe(0);
    expect(byId(conversionModel.docs, 'bonus-701').conversion_status).toBe(
      'pending',
    );
  });

  it('dry-run reports what it would promote and void, and writes nothing', async () => {
    const { conversionModel, referralPayoutModel, notify, deps } = arrange(
      [
        bonusRow(701),
        sourceRow(701),
        bonusRow(702),
        sourceRow(702, { conversion_status: 'rejected' }),
      ],
      [payoutRow(701), payoutRow(702)],
    );

    const result = await settleReferralBonuses(deps, {
      mode: 'dry-run',
      now: NOW,
    });

    expect(result).toEqual(
      expect.objectContaining({
        wouldPromote: 1,
        wouldVoid: 1,
        promoted: 0,
        voided: 0,
      }),
    );
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
    expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(byId(conversionModel.docs, 'bonus-701').conversion_status).toBe(
      'pending',
    );
  });

  it('reads only rows that carry a payout key, the shape the bonus index is declared on', async () => {
    const { conversionModel, deps } = arrange([bonusRow(), sourceRow()]);
    await settleReferralBonuses(deps, { mode: 'apply', now: NOW });
    const scan = (conversionModel.find.mock.calls as unknown as Array<[Filter]>)
      .map(([filter]) => filter)
      .find((filter) => filter.conversion_status === 'pending');
    expect(scan).toMatchObject({
      referral_bonus_payout_key: { $type: 'string' },
      offer_name: REFERRAL_BONUS_OFFER_NAME,
    });
  });

  it('off does nothing and reads nothing', async () => {
    const { conversionModel, referralPayoutModel, notify, deps } = arrange([
      bonusRow(),
      sourceRow(),
    ]);

    const result = await settleReferralBonuses(deps, {
      mode: 'off',
      now: NOW,
    });

    expect(result.scanned).toBe(0);
    expect(conversionModel.find).not.toHaveBeenCalled();
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
    expect(referralPayoutModel.updateOne).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('one bonus whose write throws does not stop the rest of the batch', async () => {
    const { conversionModel, deps } = arrange([
      bonusRow(701),
      sourceRow(701),
      bonusRow(702, {
        datetime_conversion: new Date('2026-10-28T04:00:00.000Z'),
      }),
      sourceRow(702),
    ]);
    conversionModel.updateOne.mockRejectedValueOnce(
      new Error('connection reset'),
    );

    const result = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
    });

    expect(result.failed).toBe(1);
    expect(result.promoted).toBe(1);
    expect(byId(conversionModel.docs, 'bonus-702').conversion_status).toBe(
      'approved',
    );
  });

  it('marks the bonus rejected before it frees the payout slot', async () => {
    const { conversionModel, referralPayoutModel, deps } = arrange([
      bonusRow(),
      sourceRow(701, { conversion_status: 'rejected' }),
    ]);

    await settleReferralBonuses(deps, { mode: 'apply', now: NOW });

    const bonusWrite = conversionModel.updateOne.mock.invocationCallOrder[0];
    const payoutWrite =
      referralPayoutModel.updateOne.mock.invocationCallOrder[0];
    expect(bonusWrite).toBeLessThan(payoutWrite);
  });

  it('frees no payout slot when the bonus left pending between the read and the write', async () => {
    const { conversionModel, referralPayoutModel, deps } = arrange([
      bonusRow(),
      sourceRow(701, { conversion_status: 'rejected' }),
    ]);
    // A concurrent run promotes the bonus after this run has read it as pending.
    const readPage = conversionModel.find.getMockImplementation();
    conversionModel.find.mockImplementation(
      (filter: Filter, projection?: unknown, options?: FindOptions) => ({
        lean: async () => {
          const rows = await readPage!(filter, projection, options).lean();
          if (filter.conversion_status === 'pending') {
            Object.assign(byId(conversionModel.docs, 'bonus-701'), {
              conversion_status: 'approved',
              referral_bonus_settled_at: NOW,
            });
          }
          return rows;
        },
      }),
    );

    const result = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
    });

    expect(result.lost).toBe(1);
    expect(result.voided).toBe(0);
    expect(referralPayoutModel.docs[0].voided_at).toBeUndefined();
  });

  it('repairs a payout whose bonus was rejected but whose slot was never freed, on an apply run, once', async () => {
    // A crash between the bonus write and the payout write leaves the bonus
    // rejected and the friend's slot still counted.
    const { conversionModel, referralPayoutModel, deps } = arrange([
      bonusRow(701, {
        conversion_status: 'rejected',
        referral_bonus_void_reason: 'source_rejected',
      }),
    ]);

    const dryRun = await settleReferralBonuses(deps, {
      mode: 'dry-run',
      now: NOW,
    });
    expect(dryRun.repaired).toBe(0);
    expect(referralPayoutModel.docs[0].voided_at).toBeUndefined();

    const first = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
    });
    expect(first.repaired).toBe(1);
    expect(referralPayoutModel.docs[0].voided_at).toEqual(NOW);

    const second = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: LATER,
    });
    expect(second.repaired).toBe(0);
    expect(referralPayoutModel.docs[0].voided_at).toEqual(NOW);
    expect(byId(conversionModel.docs, 'bonus-701').conversion_status).toBe(
      'rejected',
    );
  });

  it('announces the promoted bonus to analytics once, at promotion', async () => {
    const { deps } = arrange([bonusRow(), sourceRow()]);
    const analytics = jest.fn(async () => undefined);
    const withAnalytics = { ...(deps as object), analytics } as never;

    await settleReferralBonuses(withAnalytics, { mode: 'apply', now: NOW });
    await settleReferralBonuses(withAnalytics, { mode: 'apply', now: NOW });

    expect(analytics).toHaveBeenCalledTimes(1);
    expect(analytics).toHaveBeenCalledWith({
      referrerId: 'referrer-1',
      bonus: 10,
      currency: 'THB',
      idempotencyKey: bonusKey(701),
    });
  });

  it('off does not announce a bonus to analytics either', async () => {
    const { deps } = arrange([bonusRow(), sourceRow()]);
    const analytics = jest.fn(async () => undefined);
    const withAnalytics = { ...(deps as object), analytics } as never;

    await settleReferralBonuses(withAnalytics, { mode: 'off', now: NOW });

    expect(analytics).not.toHaveBeenCalled();
  });

  // #5862 R-L1: a take-back can be undone (the partner confirms the order
  // again and the marker is cleared), so an open take-back holds the bonus
  // instead of voiding it for good; only a real rejection voids it.
  it('#5862: holds a pending bonus whose friend order carries an open take-back (#3107 D3-B): nothing is written and its slot stays counted', async () => {
    const { conversionModel, referralPayoutModel, notify, deps } = arrange([
      bonusRow(),
      sourceRow(701, {
        partner_reversal_open_at: new Date('2026-10-29T03:00:00.000Z'),
        partner_reversal_count: 1,
      }),
    ]);

    const result = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
    });

    expect(result).toMatchObject({ waiting: 1, voided: 0, promoted: 0 });
    expect(byId(conversionModel.docs, 'bonus-701')).toEqual(
      expect.objectContaining({ conversion_status: 'pending' }),
    );
    expect(byId(conversionModel.docs, 'bonus-701')).not.toHaveProperty(
      'referral_bonus_void_reason',
    );
    expect(referralPayoutModel.docs[0].voided_at).toBeUndefined();
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('#5862: hold, then the take-back is undone, then settle > then the bonus is paid exactly once', async () => {
    const source = sourceRow(701, {
      partner_reversal_open_at: new Date('2026-10-29T03:00:00.000Z'),
      partner_reversal_count: 1,
    });
    const { conversionModel, referralPayoutModel, notify, deps } = arrange([
      bonusRow(),
      source,
    ]);

    await expect(
      settleReferralBonuses(deps, { mode: 'apply', now: NOW }),
    ).resolves.toMatchObject({ waiting: 1, promoted: 0, voided: 0 });

    // The partner confirms the order again: the restore clears the marker
    // (partner-reversal-line.ts closeMarker) and keeps the count.
    delete source.partner_reversal_open_at;

    await expect(
      settleReferralBonuses(deps, { mode: 'apply', now: LATER }),
    ).resolves.toMatchObject({ promoted: 1, voided: 0 });
    await expect(
      settleReferralBonuses(deps, { mode: 'apply', now: LATER }),
    ).resolves.toMatchObject({ scanned: 0, promoted: 0 });

    expect(byId(conversionModel.docs, 'bonus-701')).toEqual(
      expect.objectContaining({
        conversion_status: 'approved',
        referral_bonus_settled_at: LATER,
      }),
    );
    expect(referralPayoutModel.docs[0]).toMatchObject({ paid_at: LATER });
    expect(referralPayoutModel.docs[0].voided_at).toBeUndefined();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('#5862: hold, then the order is rejected for good, then settle > then the bonus is voided and its slot freed', async () => {
    const source = sourceRow(701, {
      partner_reversal_open_at: new Date('2026-10-29T03:00:00.000Z'),
      partner_reversal_count: 1,
    });
    const { conversionModel, referralPayoutModel, notify, deps } = arrange([
      bonusRow(),
      source,
    ]);

    await expect(
      settleReferralBonuses(deps, { mode: 'apply', now: NOW }),
    ).resolves.toMatchObject({ waiting: 1, voided: 0 });

    source.conversion_status = 'rejected';

    await expect(
      settleReferralBonuses(deps, { mode: 'apply', now: LATER }),
    ).resolves.toMatchObject({ voided: 1, promoted: 0 });

    expect(byId(conversionModel.docs, 'bonus-701')).toEqual(
      expect.objectContaining({
        conversion_status: 'rejected',
        referral_bonus_void_reason: 'source_rejected',
      }),
    );
    expect(referralPayoutModel.docs[0].voided_at).toEqual(LATER);
    expect(notify).not.toHaveBeenCalled();
  });

  it('#5862: a dry run counts an open take-back as waiting, never as a void', async () => {
    const { deps } = arrange([
      bonusRow(),
      sourceRow(701, {
        partner_reversal_open_at: new Date('2026-10-29T03:00:00.000Z'),
      }),
    ]);

    await expect(
      settleReferralBonuses(deps, { mode: 'dry-run', now: NOW }),
    ).resolves.toMatchObject({ waiting: 1, wouldVoid: 0, wouldPromote: 0 });
  });

  it('still promotes a paid friend order whose take-back was restored (#3107 D3-B)', async () => {
    const { conversionModel, deps } = arrange([
      bonusRow(),
      sourceRow(701, { partner_reversal_count: 1 }),
    ]);

    const result = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
    });

    expect(result.promoted).toBe(1);
    expect(byId(conversionModel.docs, 'bonus-701')).toEqual(
      expect.objectContaining({
        conversion_status: 'approved',
        referral_bonus_settled_at: NOW,
      }),
    );
  });

  it('the friend-order read asks for the take-back marker (#3107 D3-B)', async () => {
    const find = jest.fn((_filter: Filter, _projection: Filter) => ({
      lean: async () => [],
    }));

    await readFriendOrders({ find } as never, [bonusRow()]);

    expect(find.mock.calls[0][1]).toMatchObject({
      partner_reversal_open_at: 1,
    });
  });
});

describe('referralBonusSettleMode (#3484 S2a)', () => {
  it.each([
    [{ cronEnabled: true, setting: '1' }, 'apply'],
    [{ cronEnabled: true, setting: 'dry-run' }, 'dry-run'],
    [{ cronEnabled: false, setting: '1' }, 'off'],
    [{ cronEnabled: false, setting: 'dry-run' }, 'off'],
    [{ cronEnabled: true, setting: ' 1 ' }, 'off'],
    [{ cronEnabled: true, setting: 'true' }, 'off'],
    [{ cronEnabled: true, setting: 'DRY-RUN' }, 'off'],
    [{ cronEnabled: true, setting: undefined }, 'off'],
  ])('reads %j as %s', (input, expected) => {
    expect(referralBonusSettleMode(input)).toBe(expected);
  });
});

/*
 * #3484 S2b (S2a r2 Low 2): the repair read every void ever made, on every apply
 * run. A void now marks its bonus once its slot is freed, and the repair reads
 * only voided bonuses without that mark, which are the crash leftovers.
 */
/*
 * #3484 S2b (M1, L3): a promotion stamps its payout row with the day it was paid,
 * so the ledger windows a paid bonus by that day. A void marks its bonus only when a
 * payout row exists to free, so a row written later is still repaired.
 */
describe('the paid date and the void mark (#3484 S2b)', () => {
  it('stamps the payout row with the day it was paid, once the promotion wins', async () => {
    const { referralPayoutModel, deps } = arrange([bonusRow(), sourceRow()]);

    await settleReferralBonuses(deps, { mode: 'apply', now: NOW });
    expect(referralPayoutModel.docs[0].paid_at).toEqual(NOW);

    await settleReferralBonuses(deps, { mode: 'apply', now: LATER });
    expect(referralPayoutModel.docs[0].paid_at).toEqual(NOW);
  });

  it('does not mark a bonus whose payout row was never written, so a row written later is still freed', async () => {
    const { conversionModel, referralPayoutModel, deps } = arrange(
      [
        bonusRow(),
        sourceRow(701, {
          conversion_status: 'rejected',
          partner_status: 'rejected',
          partner_paid_at: undefined,
        }),
      ],
      [],
    );

    await settleReferralBonuses(deps, { mode: 'apply', now: NOW });
    expect(
      byId(conversionModel.docs, 'bonus-701').referral_bonus_slot_freed_at,
    ).toBeUndefined();

    referralPayoutModel.docs.push(payoutRow(701, { voided_at: null }));
    const later = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: LATER,
    });

    expect(later.repaired).toBe(1);
    expect(referralPayoutModel.docs[0].voided_at).toEqual(LATER);
  });
});

describe('the slot repair bound (#3484 S2b)', () => {
  it('marks a bonus once its void has freed its slot, so the repair stops reading it', async () => {
    const { conversionModel, referralPayoutModel, deps } = arrange([
      bonusRow(),
      sourceRow(701, {
        conversion_status: 'rejected',
        partner_status: 'rejected',
        partner_paid_at: undefined,
      }),
    ]);

    await settleReferralBonuses(deps, { mode: 'apply', now: NOW });

    expect(referralPayoutModel.docs[0].voided_at).toEqual(NOW);
    expect(
      byId(conversionModel.docs, 'bonus-701').referral_bonus_slot_freed_at,
    ).toEqual(NOW);
  });

  it('does not read a voided bonus that is already marked as freed', async () => {
    // Only a crash leftover is unmarked. A marked bonus is settled work, so the
    // repair leaves its payout row alone however many voids came before it.
    const { referralPayoutModel, deps } = arrange(
      [
        bonusRow(701, {
          conversion_status: 'rejected',
          referral_bonus_void_reason: 'source_rejected',
          referral_bonus_slot_freed_at: LATER,
        }),
      ],
      [payoutRow(701, { voided_at: null })],
    );

    const report = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
    });

    expect(report.repaired).toBe(0);
    expect(referralPayoutModel.docs[0].voided_at).toBeNull();
  });

  it('frees a crash leftover once and marks its bonus, so no later run reads it again', async () => {
    const { conversionModel, referralPayoutModel, deps } = arrange(
      [
        bonusRow(701, {
          conversion_status: 'rejected',
          referral_bonus_void_reason: 'source_rejected',
        }),
      ],
      [payoutRow(701, { voided_at: null })],
    );

    const first = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
    });
    expect(first.repaired).toBe(1);
    expect(
      byId(conversionModel.docs, 'bonus-701').referral_bonus_slot_freed_at,
    ).toEqual(NOW);

    const second = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: LATER,
    });
    expect(second.repaired).toBe(0);
    expect(referralPayoutModel.docs[0].voided_at).toEqual(NOW);
  });
});

describe('the bonus payout record follows the settle (#3114 S2b)', () => {
  const ENV = 'PAYOUT_RECORD_DUAL_WRITE_ENABLED';
  const saved = process.env[ENV];
  let warn: jest.SpyInstance;
  beforeEach(() => {
    process.env[ENV] = '1';
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (saved === undefined) delete process.env[ENV];
    else process.env[ENV] = saved;
  });

  /** A bonus its mint already recorded pending; the model reaches the fake database. */
  async function arrangeRecorded(
    source: Doc,
    options: { failWrites?: boolean } = {},
  ) {
    const bonus = bonusRow(701, {
      _id: new Types.ObjectId() as never,
      user_id: new Types.ObjectId() as never,
    });
    const arranged = arrange([bonus, source]);
    const seeded = fakePayoutRecordsDb({
      conversions: arranged.conversionModel.docs,
    });
    await recordPayoutSource(
      seeded.db as never,
      { origin: 'conversions', match: { _id: bonus._id as never } },
      { mode: 'apply', now: NOW },
    );
    const live = fakePayoutRecordsDb({
      conversions: arranged.conversionModel.docs,
      records: seeded.records,
      failWrites: options.failWrites,
    });
    Object.assign(arranged.conversionModel, { db: { db: live.db } });
    return { ...arranged, bonus, records: seeded.records };
  }

  it('given a partner-paid friend order > the promoted bonus record moves from pending to approved', async () => {
    const { deps, records } = await arrangeRecorded(sourceRow());
    const report = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
    });
    expect(report.promoted).toBe(1);
    expect(records[0]).toMatchObject({
      status: 'approved',
      last_synced_at: expect.any(Date),
    });
  });

  it('given a rejected friend order > the voided bonus record moves from pending to rejected', async () => {
    const { deps, records } = await arrangeRecorded(
      sourceRow(701, { conversion_status: 'rejected' }),
    );
    const report = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
    });
    expect(report.voided).toBe(1);
    expect(records[0]).toMatchObject({ status: 'rejected' });
  });

  it('control: given a settle dry run > the record is untouched', async () => {
    const { deps, records } = await arrangeRecorded(sourceRow());
    await settleReferralBonuses(deps, { mode: 'dry-run', now: NOW });
    expect(records[0]).toMatchObject({ status: 'pending' });
  });

  it('given a record write that fails > the bonus is still promoted, nothing counts as failed, one warning with ids only', async () => {
    const { deps, records, bonus } = await arrangeRecorded(sourceRow(), {
      failWrites: true,
    });
    const report = await settleReferralBonuses(deps, {
      mode: 'apply',
      now: NOW,
    });
    expect(report).toMatchObject({ promoted: 1, failed: 0 });
    expect(records[0]).toMatchObject({ status: 'pending' });
    expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([
      `payout_record_dual_write_failed origin=conversions id=${String(bonus._id)} error=MongoNetworkError`,
    ]);
  });
});
