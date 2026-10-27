import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';
import {
  referralBonusSettleMode,
  settleReferralBonuses,
} from './referral-bonus-settle';

const NOW = new Date('2026-10-29T02:00:00.000Z');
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
 * also matches a missing field, and `$ne` is the negation of equality. So a
 * compare-and-set whose pinned status has moved matches nothing, as it would in
 * the database.
 */
function isOperatorObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value) || value instanceof Date) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => key.startsWith('$'));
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
        default:
          throw new Error(`the fake does not implement ${op}`);
      }
    });
  }
  if (condition === null) return value === undefined || value === null;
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
  const sortable = (value: unknown) =>
    value instanceof Date ? value.getTime() : (value as number | string);
  return [...docs].sort((left, right) => {
    for (const [field, direction] of Object.entries(sort)) {
      const a = sortable(left[field]);
      const b = sortable(right[field]);
      if (a < b) return -direction;
      if (a > b) return direction;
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
      expect(result.held).toBe(1);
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
    expect(byId(conversionModel.docs, 'bonus-701').conversion_status).toBe(
      'pending',
    );
  });

  it('holds a bonus whose friend order does not match exactly one row', async () => {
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
    expect(result.held).toBe(1);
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

  it('reads only rows that carry a payout key, the shape the partial bonus index covers', async () => {
    const { conversionModel, deps } = arrange([bonusRow(), sourceRow()]);
    await settleReferralBonuses(deps, { mode: 'apply', now: NOW });
    const scan = conversionModel.find.mock.calls[0]?.[0] as Filter | undefined;
    expect(scan).toMatchObject({
      referral_bonus_payout_key: { $type: 'string' },
      conversion_status: 'pending',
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

  it('works through a bounded batch, oldest first', async () => {
    const { conversionModel, deps } = arrange(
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

    expect(result.scanned).toBe(2);
    expect(result.promoted).toBe(2);
    expect(byId(conversionModel.docs, 'bonus-701').conversion_status).toBe(
      'approved',
    );
    expect(byId(conversionModel.docs, 'bonus-702').conversion_status).toBe(
      'approved',
    );
    expect(byId(conversionModel.docs, 'bonus-703').conversion_status).toBe(
      'pending',
    );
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
