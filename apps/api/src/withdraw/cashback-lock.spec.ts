import { ConversionSchema } from './schemas/conversion.schema';
import {
  CASHBACK_LOCK_FIELDS,
  isCashbackLockEnabled,
  lockConfirmedCashback,
  lockConfirmedCashbackAndLog,
  lockedCashbackOf,
} from './cashback-lock';

const ON = { CASHBACK_LOCK_ENABLED: '1' };
const NOW = new Date('2026-11-02T03:00:00.000Z');

/** A Confirmed order with saved terms: 30% fee, no cap. */
const confirmed = (overrides: Record<string, unknown> = {}) => ({
  _id: 'row-1',
  conversion_id: 555,
  conversion_status: 'approved',
  payout: 40,
  terms_fee_percent: 30,
  datetime_conversion: new Date('2026-10-25T00:00:00.000Z'),
  ...overrides,
});

/**
 * A Mongo-like read: with a projection it returns `_id` and the projected fields
 * the row holds, so a field the lock stops projecting reads as absent (#3106).
 */
function projectRow(
  row: Record<string, unknown>,
  projection?: Record<string, unknown>,
): Record<string, unknown> {
  if (!projection) return { ...row };
  const out: Record<string, unknown> = { _id: row._id };
  for (const key of Object.keys(projection)) {
    if (key in row) out[key] = row[key];
  }
  return out;
}

function store(row: Record<string, unknown> | null, modifiedCount = 1) {
  return {
    findOne: jest.fn((_filter, projection) => ({
      lean: async () => (row ? projectRow(row, projection) : null),
    })) as jest.Mock,
    updateOne: jest.fn(async () => ({ modifiedCount })) as jest.Mock,
  };
}

function feeReader(fee: Record<string, unknown> | null) {
  return { findOne: jest.fn(() => ({ lean: async () => fee })) };
}

const lock = (
  conversionModel: ReturnType<typeof store>,
  env: Record<string, string | undefined> = ON,
  feeRateModel: ReturnType<typeof feeReader> | null = null,
) =>
  lockConfirmedCashback(
    { conversionModel, feeRateModel, env, now: () => NOW },
    { conversion_id: 555 },
  );

describe('isCashbackLockEnabled (#3106 kill switch)', () => {
  it('is on only for the literal 1', () => {
    expect(isCashbackLockEnabled({ CASHBACK_LOCK_ENABLED: '1' })).toBe(true);
    for (const value of [undefined, '', '0', 'true', ' 1 ', 'yes']) {
      expect([
        value,
        isCashbackLockEnabled({ CASHBACK_LOCK_ENABLED: value }),
      ]).toEqual([value, false]);
    }
  });
});

describe('lockedCashbackOf', () => {
  it('reads a saved lock at or above 0 while the switch is on', () => {
    expect(lockedCashbackOf({ locked_cashback: 28 }, ON)).toBe(28);
    expect(lockedCashbackOf({ locked_cashback: 0 }, ON)).toBe(0);
  });

  it('ignores a saved lock while the switch is off, so the amount is worked out as before', () => {
    expect(lockedCashbackOf({ locked_cashback: 28 }, {})).toBeNull();
    expect(
      lockedCashbackOf(
        { locked_cashback: 28 },
        { CASHBACK_LOCK_ENABLED: 'true' },
      ),
    ).toBeNull();
  });

  it('treats anything but a number at or above 0 as no lock', () => {
    for (const value of [undefined, null, '28', -1, Number.NaN]) {
      expect([value, lockedCashbackOf({ locked_cashback: value }, ON)]).toEqual(
        [value, null],
      );
    }
    expect(lockedCashbackOf(null, ON)).toBeNull();
    expect(lockedCashbackOf(undefined, ON)).toBeNull();
  });
});

describe('lockConfirmedCashback (#3106)', () => {
  it('locks a Confirmed order with saved terms once: the cut member cashback, the payout it came from and the time', async () => {
    const model = store(confirmed({ payout: 35.657 }));

    expect(await lock(model)).toBe('locked');
    expect(model.findOne).toHaveBeenCalledWith(
      { conversion_id: 555 },
      expect.objectContaining({
        locked_cashback: 1,
        payout: 1,
        terms_fee_percent: 1,
      }),
    );
    expect(model.updateOne).toHaveBeenCalledTimes(1);
    // 35.657 x 0.7 = 24.9599 uncut; cut to 2 decimals is 24.95, not 24.96.
    expect(model.updateOne.mock.calls[0]).toEqual([
      {
        _id: 'row-1',
        locked_cashback: { $exists: false },
        payout: 35.657,
        conversion_status: 'approved',
      },
      {
        $set: { locked_cashback: 24.95, locked_payout: 35.657, locked_at: NOW },
      },
    ]);
  });

  it('does nothing while the switch is off: no read, no write', async () => {
    for (const env of [
      {},
      { CASHBACK_LOCK_ENABLED: '0' },
      { CASHBACK_LOCK_ENABLED: 'true' },
    ]) {
      const model = store(confirmed());
      const outcome = await lock(model, env);
      expect([env, outcome]).toEqual([env, 'off']);
      expect([
        env,
        model.findOne.mock.calls.length,
        model.updateOne.mock.calls.length,
      ]).toEqual([env, 0, 0]);
    }
  });

  it('never replaces a saved lock', async () => {
    const model = store(confirmed({ locked_cashback: 28 }));

    expect(await lock(model)).toBe('already_locked');
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('never locks a payout GoGoCash minted', async () => {
    const minted = {
      'referral bonus': confirmed({ offer_name: 'referral_bonus_conversion' }),
      'quest prize': confirmed({ quest_synthetic_reward: true }),
    };
    for (const [label, row] of Object.entries(minted)) {
      const model = store(row);
      const outcome = await lock(model);
      expect([label, outcome]).toEqual([label, 'fee_exempt']);
      expect(model.updateOne).not.toHaveBeenCalled();
    }
  });

  it('never locks a row still waiting for an exchange rate', async () => {
    const model = store(confirmed({ ingest_fx_pending: true }));

    expect(await lock(model)).toBe('fx_pending');
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('leaves Pending and rejected orders to follow the partner', async () => {
    for (const status of ['pending', 'rejected']) {
      const model = store(confirmed({ conversion_status: status }));
      const outcome = await lock(model);
      expect([status, outcome]).toEqual([status, 'not_confirmed']);
      expect(model.updateOne).not.toHaveBeenCalled();
    }
  });

  it('waits for the partner payment on an Involve order approved after the paid-only cut-over (#3107)', async () => {
    const paidOnly = {
      ...ON,
      PAID_ONLY_WITHDRAW_FROM: '2026-10-20T00:00:00+07:00',
    };
    const approvedOnly = confirmed({
      source: 'involve',
      partner_approved_at: new Date('2026-10-26T00:00:00.000Z'),
    });

    const waiting = store(approvedOnly);
    expect(await lock(waiting, paidOnly)).toBe('not_confirmed');
    expect(waiting.updateOne).not.toHaveBeenCalled();

    const paid = store({
      ...approvedOnly,
      partner_paid_at: new Date('2026-10-27T00:00:00.000Z'),
    });
    expect(await lock(paid, paidOnly)).toBe('locked');
    expect(paid.updateOne.mock.calls[0][1]).toEqual({
      $set: { locked_cashback: 28, locked_payout: 40, locked_at: NOW },
    });
  });

  it('locks an order that stays counted through an open take-back, although the cut-over would leave it waiting (#3107 D3-B)', async () => {
    const paidOnly = {
      ...ON,
      PAID_ONLY_WITHDRAW_FROM: '2026-10-20T00:00:00+07:00',
    };
    const model = store(
      confirmed({
        source: 'involve',
        partner_approved_at: new Date('2026-10-26T00:00:00.000Z'),
        partner_reversal_open_at: NOW,
      }),
    );

    expect(await lock(model, paidOnly)).toBe('locked');
    expect(model.updateOne.mock.calls[0][1]).toEqual({
      $set: { locked_cashback: 28, locked_payout: 40, locked_at: NOW },
    });
  });

  it('does not lock a rejected order with an open take-back, even with the cut-over set (#3107 D3-B)', async () => {
    const paidOnly = {
      ...ON,
      PAID_ONLY_WITHDRAW_FROM: '2026-10-20T00:00:00+07:00',
    };
    const model = store(
      confirmed({
        conversion_status: 'rejected',
        source: 'involve',
        partner_approved_at: new Date('2026-10-26T00:00:00.000Z'),
        partner_reversal_open_at: NOW,
      }),
    );

    expect(await lock(model, paidOnly)).toBe('not_confirmed');
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it("keeps today's computation for an order without saved terms", async () => {
    const model = store(confirmed({ terms_fee_percent: undefined }));

    expect(await lock(model)).toBe('no_terms');
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('refuses a payout it cannot read', async () => {
    for (const payout of ['40', Number.NaN, -5, undefined]) {
      const model = store(confirmed({ payout }));
      const outcome = await lock(model);
      expect([payout, outcome]).toEqual([payout, 'payout_unreadable']);
      expect(model.updateOne).not.toHaveBeenCalled();
    }
  });

  it('refuses a payout of 0, which the mappers store when a partner sends no amount', async () => {
    const model = store(confirmed({ payout: 0 }));

    const outcome = await lock(model);

    expect([0, outcome]).toEqual([0, 'payout_zero']);
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('locks a real amount however small: a payout of 0.03 at a 30% fee locks 0.02 (#3127)', async () => {
    const model = store(confirmed({ payout: 0.03 }));

    const outcome = await lock(model);

    expect([0.03, outcome]).toEqual([0.03, 'locked']);
    // 0.03 x 0.7 = 0.021; cut to 2 decimals it is 0.02.
    expect(model.updateOne.mock.calls[0]).toEqual([
      {
        _id: 'row-1',
        locked_cashback: { $exists: false },
        payout: 0.03,
        conversion_status: 'approved',
      },
      {
        $set: { locked_cashback: 0.02, locked_payout: 0.03, locked_at: NOW },
      },
    ]);
  });

  it('locks an Off cap at the global limit it reads, and reads the Fee Structure once', async () => {
    const model = store(confirmed({ payout: 2000, terms_max_cap: 0 }));
    const fees = feeReader({ system: 30, max_cap: 1000 });

    expect(await lock(model, ON, fees)).toBe('locked');
    expect(model.updateOne.mock.calls[0][1].$set.locked_cashback).toBe(1000);
    expect(fees.findOne).toHaveBeenCalledTimes(1);
  });

  it('does not lock an Off cap when the global limit cannot be read', async () => {
    const readers = [
      feeReader(null),
      feeReader({ system: 30, max_cap: 0 }),
      feeReader({ system: 30 }),
      feeReader({ system: 30, max_cap: Number.NaN }),
      feeReader({ system: 30, max_cap: Number.POSITIVE_INFINITY }),
      null,
    ];
    for (const fees of readers) {
      const model = store(confirmed({ payout: 2000, terms_max_cap: 0 }));
      expect(await lock(model, ON, fees)).toBe('fee_limit_unreadable');
      expect(model.updateOne).not.toHaveBeenCalled();
    }
  });

  it('never reads the Fee Structure for a cap above 0', async () => {
    const model = store(confirmed({ terms_max_cap: 50 }));
    const fees = feeReader({ system: 30, max_cap: 1000 });

    expect(await lock(model, ON, fees)).toBe('locked');
    expect(model.updateOne.mock.calls[0][1].$set.locked_cashback).toBe(28);
    expect(fees.findOne).not.toHaveBeenCalled();
  });

  it('reports a lost race when the row moved between the read and the write', async () => {
    expect(await lock(store(confirmed(), 0))).toBe('raced');
  });

  it('is missing when no stored row matches', async () => {
    const model = store(null);

    expect(await lock(model)).toBe('missing');
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('treats a stored row without _id as missing and writes nothing', async () => {
    const model = store(confirmed({ _id: undefined }));

    expect(await lock(model)).toBe('missing');
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('reads the stored row at the canonical address of a non-Involve payload', async () => {
    const model = store(confirmed({ source: 'optimise' }));

    await lockConfirmedCashback(
      { conversionModel: model, feeRateModel: null, env: ON, now: () => NOW },
      { source: 'optimise', conversion_id: 'O-555' },
    );

    expect(model.findOne.mock.calls[0][0]).toEqual({
      source: 'optimise',
      provider_account: 'default',
      provider_conversion_id: 'O-555',
    });
  });
});

describe('lockConfirmedCashback reads the fields it projects (#3106)', () => {
  // The #3107 cut-over: an Involve order approved after it needs the paid word.
  const CUT = { ...ON, PAID_ONLY_WITHDRAW_FROM: '2026-10-20T00:00:00+07:00' };

  it('locks a non-Involve order approved after the cut-over, with no paid word', async () => {
    const model = store(
      confirmed({
        source: 'optimise',
        partner_approved_at: new Date('2026-10-26T00:00:00.000Z'),
      }),
    );

    expect(await lock(model, CUT)).toBe('locked');
  });

  it('waits for the paid word on an Involve order bought after the cut-over', async () => {
    const model = store(
      confirmed({
        source: 'involve',
        datetime_conversion: new Date('2026-10-25T00:00:00.000Z'),
      }),
    );

    expect(await lock(model, CUT)).toBe('not_confirmed');
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('reads the approval time, not the purchase time, of an Involve order approved after the cut-over', async () => {
    const model = store(
      confirmed({
        source: 'involve',
        datetime_conversion: new Date('2026-10-10T00:00:00.000Z'),
        partner_approved_at: new Date('2026-10-26T00:00:00.000Z'),
      }),
    );

    expect(await lock(model, CUT)).toBe('not_confirmed');
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('locks an Involve order whose partner_status reads paid', async () => {
    const model = store(
      confirmed({
        source: 'involve',
        partner_approved_at: new Date('2026-10-26T00:00:00.000Z'),
        partner_status: 'paid',
      }),
    );

    expect(await lock(model, CUT)).toBe('locked');
  });
});

describe('the lock fields (#3106)', () => {
  it('are declared on the strict schema, so the write is kept', () => {
    expect(CASHBACK_LOCK_FIELDS).toEqual([
      'locked_cashback',
      'locked_payout',
      'locked_at',
    ]);
    expect([
      ConversionSchema.path('locked_cashback')?.instance,
      ConversionSchema.path('locked_payout')?.instance,
      ConversionSchema.path('locked_at')?.instance,
    ]).toEqual(['Number', 'Number', 'Date']);
  });
});

describe('lockConfirmedCashbackAndLog failClosed (#6358 Q3 legacy)', () => {
  const failing = () => {
    const model = store(confirmed());
    model.updateOne.mockRejectedValue(
      Object.assign(new Error('the lock write timed out'), {
        name: 'MongoServerError',
      }),
    );
    return model;
  };
  const logger = () => ({ log: jest.fn(), warn: jest.fn() });
  const run = (
    conversionModel: ReturnType<typeof store>,
    log: ReturnType<typeof logger>,
    options?: { failClosed?: boolean },
  ) =>
    lockConfirmedCashbackAndLog(
      { conversionModel, feeRateModel: null, env: ON, now: () => NOW },
      { conversion_id: 555 },
      'before_write',
      log,
      options,
    );

  it('with no session, a store error escapes unlogged, for the caller to delay the notice', async () => {
    const log = logger();

    await expect(
      run(failing(), log, { failClosed: true }),
    ).rejects.toMatchObject({ name: 'MongoServerError' });

    expect(log.warn).not.toHaveBeenCalled();
    expect(log.log).not.toHaveBeenCalled();
  });

  it('a business outcome still returns quietly: raced is warned, never thrown', async () => {
    const log = logger();

    await expect(
      run(store(confirmed(), 0), log, { failClosed: true }),
    ).resolves.toBeUndefined();

    expect(log.warn).toHaveBeenCalledWith(
      'cashback_not_locked conversion_id=555 stage=before_write reason=raced',
    );
  });

  it.each([
    ['left out', undefined],
    ['false', { failClosed: false }],
  ])(
    'with it %s and no session, the error is warned and swallowed, as before',
    async (_label, options) => {
      const log = logger();

      await expect(run(failing(), log, options)).resolves.toBeUndefined();

      expect(log.warn).toHaveBeenCalledWith(
        'cashback_lock_failed conversion_id=555 stage=before_write reason=MongoServerError',
      );
    },
  );
});
