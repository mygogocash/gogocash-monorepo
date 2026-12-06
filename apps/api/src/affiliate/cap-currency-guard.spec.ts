import {
  capCurrencyGuardMode,
  capCurrencyMismatchFor,
  capCurrencySwitchOf,
  type HeldCapCurrency,
  planCapCurrencyWrite,
  programHasCap,
  reportHeldCapCurrencies,
  settleCapCurrency,
  withCapCurrencyPlan,
} from './cap-currency-guard';
import { MongoAffiliateCatalogueAdapter } from './affiliate-catalogue.mongo.adapter';
import type { AffiliateCataloguePort } from './affiliate-catalogue.port';

/**
 * #6398 Part 7a: the helpers make their store calls through the catalogue
 * port. This spec builds the real MongoDB adapter on its own model doubles,
 * so every call it pins still reaches the double as before.
 */
const catalogueOf = (offers: unknown): AffiliateCataloguePort =>
  new MongoAffiliateCatalogueAdapter(offers as never, {} as never);

/** #5438 (founder decision C): the pure parts of the partner currency guard. */

const PROGRAM_ID = '6720d0c0ffee000000005441';

function program(extra: Record<string, unknown> = {}) {
  return {
    _id: PROGRAM_ID,
    brand_id: '6720d0c0ffee00000000b441',
    source: 'involve',
    offer_id: 5441,
    offer_name: 'Shop, Inc',
    currency: 'THB',
    max_cap: 500,
    ...extra,
  };
}

describe('capCurrencyGuardMode', () => {
  it.each([
    ['1', 'on'],
    ['dry-run', 'dry-run'],
    [undefined, 'off'],
    ['', 'off'],
    ['0', 'off'],
    ['true', 'off'],
    [' 1', 'off'],
    ['1 ', 'off'],
    ['DRY-RUN', 'off'],
    ['dry_run', 'off'],
  ])('reads %p as %p', (raw, mode) => {
    expect(
      capCurrencyGuardMode(
        raw === undefined ? {} : { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: raw },
      ),
    ).toBe(mode);
  });
});

describe('programHasCap', () => {
  it.each([
    [{ max_cap: 0.01 }, true],
    [{ upsize_max_cap: 1 }, true],
    [{ max_cap: 0, upsize_max_cap: 300 }, true],
    [{}, false],
    [{ max_cap: 0 }, false],
    [{ max_cap: null, upsize_max_cap: null }, false],
    [{ max_cap: -5 }, false],
    [{ max_cap: '500' }, false],
    [{ max_cap: Number.NaN }, false],
  ])('reads %p as %p, as the filter `$gt: 0` reads it', (row, capped) => {
    expect(programHasCap(row)).toBe(capped);
  });
});

describe('capCurrencySwitchOf', () => {
  it.each([
    [
      'THB',
      'VND',
      { from: 'THB', to: 'VND', capCurrency: 'THB', partnerCapCurrency: 'USD' },
    ],
    [
      '',
      'USD',
      { from: '', to: 'USD', capCurrency: 'THB', partnerCapCurrency: 'USD' },
    ],
    [
      'USD',
      'thb',
      { from: 'USD', to: 'THB', capCurrency: 'USD', partnerCapCurrency: 'THB' },
    ],
    [
      'VND',
      null,
      { from: 'VND', to: '', capCurrency: 'USD', partnerCapCurrency: 'THB' },
    ],
  ])('%p to %p switches the caps’ currency', (from, to, expected) => {
    expect(capCurrencySwitchOf({ currency: from }, { currency: to })).toEqual({
      ...expected,
      partnerCurrency: to,
    });
  });

  it.each([
    ['THB', 'THB'],
    ['THB', ' thb '],
    ['', 'THB'],
    [undefined, ''],
    ['VND', 'USD'],
    ['USD', 'SGD'],
  ])('%p to %p is no switch', (from, to) => {
    expect(
      capCurrencySwitchOf({ currency: from }, { currency: to }),
    ).toBeNull();
  });

  it('is no switch for a new program or a write without a currency', () => {
    expect(capCurrencySwitchOf(null, { currency: 'VND' })).toBeNull();
    expect(
      capCurrencySwitchOf({ currency: 'THB' }, { commissions: [] }),
    ).toBeNull();
  });
});

describe('capCurrencySwitchOf with a recorded caps currency (#5438 slice 2)', () => {
  it('judges a switch by the currency the caps were typed in, not the one a dry-run saved', () => {
    const moved = program({ currency: 'USD', cap_currency: 'THB' });
    expect(capCurrencySwitchOf(moved, { currency: 'THB' })).toBeNull();
    expect(capCurrencySwitchOf(moved, { currency: 'VND' })).toEqual(
      expect.objectContaining({
        from: 'USD',
        to: 'VND',
        capCurrency: 'THB',
        partnerCapCurrency: 'USD',
      }),
    );
  });

  it('ignores a recorded value that is not THB or USD', () => {
    expect(
      capCurrencySwitchOf(program({ cap_currency: 'VND' }), {
        currency: 'USD',
      }),
    ).toEqual(expect.objectContaining({ capCurrency: 'THB' }));
  });
});

describe('planCapCurrencyWrite', () => {
  const $set = { currency: 'VND', commissions: [{ Commission: '5%' }] };

  it('off: the write as given, even for a capped switch', () => {
    const plan = planCapCurrencyWrite('off', program(), $set);
    expect(plan.$set).toBe($set);
    expect(plan.guarded).toBeNull();
    expect(plan.wouldHold).toBeNull();
  });

  it('on: takes the switching currency out of the write and guards it, cap or not', () => {
    for (const before of [program(), program({ max_cap: 0 })]) {
      const plan = planCapCurrencyWrite('on', before, $set);
      expect(plan.$set).toEqual({ commissions: [{ Commission: '5%' }] });
      expect(plan.guarded).toEqual(
        expect.objectContaining({
          from: 'THB',
          to: 'VND',
          partnerCurrency: 'VND',
        }),
      );
      expect(plan.wouldHold).toBeNull();
    }
  });

  it('on: leaves a currency that does not switch class in the write', () => {
    const plan = planCapCurrencyWrite('on', program(), { currency: 'thb' });
    expect(plan.$set).toEqual({ currency: 'thb' });
    expect(plan.guarded).toBeNull();
  });

  it('dry-run: the write as given, and the switch it would hold on a capped program only', () => {
    const capped = planCapCurrencyWrite('dry-run', program(), $set);
    expect(capped.$set).toBe($set);
    expect(capped.guarded).toBeNull();
    expect(capped.wouldHold).toEqual(expect.objectContaining({ to: 'VND' }));
    const uncapped = planCapCurrencyWrite(
      'dry-run',
      program({ max_cap: 0 }),
      $set,
    );
    expect(uncapped.wouldHold).toBeNull();
  });

  it('dry-run: counts the cap the same write saves', () => {
    const plan = planCapCurrencyWrite('dry-run', program({ max_cap: 0 }), {
      ...$set,
      max_cap: 900,
    });
    expect(plan.wouldHold).not.toBeNull();
  });

  describe('a held currency stored on the program (#5438 slice 3)', () => {
    const held = { currency: 'VND', kept: 'THB', since: new Date(0) };

    it.each(['on', 'dry-run'] as const)(
      '%s: clears it when the partner sends a currency the caps count the same way',
      (mode) => {
        const plan = planCapCurrencyWrite(
          mode,
          program({ partner_currency_held: held }),
          { currency: 'THB' },
        );
        expect(plan.clearHeld).toBe(true);
      },
    );

    it.each(['off', 'dry-run'] as const)(
      '%s: clears it whenever the sync writes a currency, a switch included: nothing is kept then (review round 1, M1)',
      (mode) => {
        for (const currency of ['THB', 'VND']) {
          expect(
            planCapCurrencyWrite(
              mode,
              program({ partner_currency_held: held }),
              { currency },
            ).clearHeld,
          ).toBe(true);
        }
      },
    );

    it('1 with a switch, a write with no currency or no stored one: nothing to clear', () => {
      expect(
        planCapCurrencyWrite('on', program({ partner_currency_held: held }), {
          currency: 'VND',
        }).clearHeld,
      ).toBe(false);
      expect(
        planCapCurrencyWrite('on', program({ partner_currency_held: held }), {
          commissions: [],
        }).clearHeld,
      ).toBe(false);
      expect(
        planCapCurrencyWrite('on', program(), { currency: 'THB' }).clearHeld,
      ).toBe(false);
      expect(
        planCapCurrencyWrite('on', program({ partner_currency_held: null }), {
          currency: 'THB',
        }).clearHeld,
      ).toBe(false);
    });
  });
});

describe('withCapCurrencyPlan', () => {
  const update = {
    $set: { currency: 'VND', commissions: [] },
    $setOnInsert: { status: 'pending_review' },
  };

  it('on: a stored program keeps its currency, and a program the upsert inserts is born with the partner’s', () => {
    const plan = planCapCurrencyWrite('on', program(), update.$set);
    expect(withCapCurrencyPlan(update, plan)).toEqual({
      $set: { commissions: [] },
      $setOnInsert: { status: 'pending_review', currency: 'VND' },
    });
  });

  it('off, dry-run and no switch: the update as given', () => {
    for (const plan of [
      planCapCurrencyWrite('off', program(), update.$set),
      planCapCurrencyWrite('dry-run', program(), update.$set),
      planCapCurrencyWrite('on', program(), { currency: 'THB' }),
    ]) {
      expect(withCapCurrencyPlan(update, plan)).toBe(update);
    }
  });
});

describe('settleCapCurrency', () => {
  /** Each updateOne answers the next matchedCount, then the last one again. */
  function writer(...matchedCounts: number[]) {
    const answers = [...matchedCounts];
    return {
      updateOne: jest.fn(async () => ({
        matchedCount: answers.length > 1 ? answers.shift() : answers[0],
      })),
    };
  }

  it('writes a guarded currency only while the program has no cap, on the write session', async () => {
    const offers = writer(1);
    const held: HeldCapCurrency[] = [];
    const plan = planCapCurrencyWrite('on', program({ max_cap: 0 }), {
      currency: 'VND',
    });
    const session = { id: 'tx' } as never;

    await expect(
      settleCapCurrency(
        catalogueOf(offers),
        plan,
        program({ max_cap: 0 }),
        held,
        session,
      ),
    ).resolves.toEqual({ currency: 'VND' });

    expect(offers.updateOne).toHaveBeenCalledWith(
      {
        _id: PROGRAM_ID,
        max_cap: { $not: { $gt: 0 } },
        upsize_max_cap: { $not: { $gt: 0 } },
      },
      // No cap is left to describe, and nothing is held any more.
      {
        $set: { currency: 'VND' },
        $unset: { cap_currency: 1, partner_currency_held: 1 },
      },
      { session },
    );
    expect(held).toEqual([]);
  });

  it('records the currency the caps were typed in when it keeps a capped program, once (#5438 slice 2)', async () => {
    const offers = writer(0, 1);
    const held: HeldCapCurrency[] = [];
    const plan = planCapCurrencyWrite('on', program(), { currency: 'VND' });
    const session = { id: 'tx' } as never;

    await settleCapCurrency(
      catalogueOf(offers),
      plan,
      program(),
      held,
      session,
    );

    expect(offers.updateOne).toHaveBeenCalledWith(
      { _id: PROGRAM_ID, cap_currency: { $in: [null] } },
      { $set: { cap_currency: 'THB' } },
      { session },
    );
    expect(held).toHaveLength(1);
  });

  it('notes the program as held when the compare-and-set finds a cap, and stores the held currency once', async () => {
    const offers = writer(0, 1);
    const held: HeldCapCurrency[] = [];
    const plan = planCapCurrencyWrite('on', program(), { currency: 'vnd ' });
    const session = { id: 'tx' } as never;

    await expect(
      settleCapCurrency(catalogueOf(offers), plan, program(), held, session),
    ).resolves.toEqual({});

    // #5438 slice 3: only while the program still has the currency the
    // sync read, and has not already recorded this change.
    expect(offers.updateOne).toHaveBeenLastCalledWith(
      {
        _id: PROGRAM_ID,
        currency: 'THB',
        $nor: [
          {
            'partner_currency_held.currency': 'VND',
            'partner_currency_held.kept': 'THB',
          },
        ],
      },
      {
        $set: {
          partner_currency_held: {
            currency: 'VND',
            kept: 'THB',
            since: expect.any(Date),
          },
        },
      },
      { session },
    );
    expect(held).toEqual([
      expect.objectContaining({
        mode: 'on',
        program: expect.objectContaining({ currency: 'THB', max_cap: 500 }),
        change: expect.objectContaining({ to: 'VND' }),
      }),
    ]);
  });

  it('a run that finds the same change already recorded, or a program whose currency moved since the read, reports nothing (#5438 slice 3)', async () => {
    const offers = writer(0, 0);
    const held: HeldCapCurrency[] = [];
    const plan = planCapCurrencyWrite('on', program(), { currency: 'VND' });

    await settleCapCurrency(catalogueOf(offers), plan, program(), held);

    // The compare-and-set, the caps currency record, the partner record.
    expect(offers.updateOne).toHaveBeenCalledTimes(3);
    expect(held).toEqual([]);
  });

  it('reads a program stored with no currency as null, so the record write still matches it', async () => {
    const offers = writer(0, 1);
    const held: HeldCapCurrency[] = [];
    const before = program({ currency: undefined });
    const plan = planCapCurrencyWrite('on', before, { currency: 'USD' });

    await settleCapCurrency(catalogueOf(offers), plan, before, held);

    expect(offers.updateOne).toHaveBeenLastCalledWith(
      expect.objectContaining({
        currency: null,
        $nor: [
          {
            'partner_currency_held.currency': 'USD',
            'partner_currency_held.kept': '',
          },
        ],
      }),
      expect.anything(),
      {},
    );
    expect(held).toHaveLength(1);
  });

  it('clears a held currency the partner no longer sends, with one write on the session (#5438 slice 3)', async () => {
    const offers = writer(1);
    const held: HeldCapCurrency[] = [];
    const before = program({
      partner_currency_held: {
        currency: 'VND',
        kept: 'THB',
        since: new Date(0),
      },
    });
    const plan = planCapCurrencyWrite('on', before, { currency: 'THB' });
    const session = { id: 'tx' } as never;

    await expect(
      settleCapCurrency(catalogueOf(offers), plan, before, held, session),
    ).resolves.toEqual({});

    expect(offers.updateOne).toHaveBeenCalledTimes(1);
    expect(offers.updateOne).toHaveBeenCalledWith(
      { _id: PROGRAM_ID },
      { $unset: { partner_currency_held: 1 } },
      { session },
    );
    expect(held).toEqual([]);
  });

  it('dry-run: keeps the partner currency, records the currency the caps were typed in, and notes what it would hold (#5438 slice 2, review M1)', async () => {
    const offers = writer(1);
    const held: HeldCapCurrency[] = [];
    const plan = planCapCurrencyWrite('dry-run', program(), {
      currency: 'VND',
    });

    await expect(
      settleCapCurrency(catalogueOf(offers), plan, program(), held),
    ).resolves.toEqual({});

    expect(offers.updateOne).toHaveBeenCalledTimes(1);
    expect(offers.updateOne).toHaveBeenCalledWith(
      { _id: PROGRAM_ID, cap_currency: { $in: [null] } },
      { $set: { cap_currency: 'THB' } },
      {},
    );
    expect(held).toEqual([expect.objectContaining({ mode: 'dry-run' })]);
  });

  it('a program a dry-run already moved is reported once, when its caps currency is first recorded, not on every run (review round 2, N4)', async () => {
    const moved = program({ currency: 'USD', cap_currency: 'THB' });
    for (const mode of ['dry-run', 'on'] as const) {
      const plan = planCapCurrencyWrite(mode, moved, { currency: 'USD' });
      const change = (plan.guarded ?? plan.wouldHold)!;
      expect(change).toMatchObject({ from: 'USD', to: 'USD' });
      // The record exists already: no new change.
      const again: HeldCapCurrency[] = [];
      await settleCapCurrency(catalogueOf(writer(0)), plan, moved, again);
      expect(again).toEqual([]);
    }
    // The run that first records its caps currency reports it.
    const first: HeldCapCurrency[] = [];
    await settleCapCurrency(
      catalogueOf(writer(1)),
      planCapCurrencyWrite('dry-run', moved, { currency: 'USD' }),
      moved,
      first,
    );
    expect(first).toHaveLength(1);
  });

  it('does nothing for a new program or a write with no switch', async () => {
    const offers = writer(1);
    const held: HeldCapCurrency[] = [];
    await settleCapCurrency(
      catalogueOf(offers),
      planCapCurrencyWrite('on', null, { currency: 'VND' }),
      null,
      held,
    );
    await settleCapCurrency(
      catalogueOf(offers),
      planCapCurrencyWrite('on', program(), { currency: 'THB' }),
      program(),
      held,
    );
    expect(offers.updateOne).not.toHaveBeenCalled();
    expect(held).toEqual([]);
  });
});

describe('capCurrencyMismatchFor (#5438 slice 2)', () => {
  function reader(rows: Record<string, unknown>[]) {
    return {
      find: jest.fn((..._args: unknown[]) => ({
        lean: () => Promise.resolve(rows.map((row) => ({ ...row }))),
      })),
    };
  }

  it("reads the purchase's own network, an Involve row with no source included, for its currency and both caps", async () => {
    const offers = reader([]);
    await capCurrencyMismatchFor(catalogueOf(offers), 'involve', {
      offer_id: 2001,
    });
    await capCurrencyMismatchFor(catalogueOf(offers), 'accesstrade', {
      offer_id: 777,
    });

    expect(offers.find.mock.calls).toEqual([
      [
        { offer_id: 2001, source: { $in: ['involve', null] } },
        { currency: 1, cap_currency: 1, max_cap: 1, upsize_max_cap: 1 },
      ],
      [
        { offer_id: 777, source: { $in: ['accesstrade'] } },
        { currency: 1, cap_currency: 1, max_cap: 1, upsize_max_cap: 1 },
      ],
    ]);
  });

  it.each([
    ['THB', 'THB', null],
    ['USD', 'VND', null],
    ['', 'THB', null],
    ['thb ', 'THB', null],
    ['USD', 'THB', { capCurrency: 'THB', purchaseCapCurrency: 'USD' }],
    ['VND', '', { capCurrency: 'THB', purchaseCapCurrency: 'USD' }],
    ['THB', 'USD', { capCurrency: 'USD', purchaseCapCurrency: 'THB' }],
    ['', 'VND', { capCurrency: 'USD', purchaseCapCurrency: 'THB' }],
  ])(
    'a %p purchase on a capped %p program: %j',
    async (purchaseCurrency, programCurrency, expected) => {
      const offers = reader([{ currency: programCurrency, max_cap: 500 }]);

      await expect(
        capCurrencyMismatchFor(catalogueOf(offers), 'involve', {
          offer_id: 2001,
          currency: purchaseCurrency,
        }),
      ).resolves.toEqual(expected);
    },
  );

  it('one capped row in another cap currency is enough, as the payout takes the first row it finds', async () => {
    const offers = reader([
      { currency: 'USD', max_cap: 0 },
      { currency: 'USD', max_cap: 500 },
      { currency: 'THB', max_cap: 500 },
    ]);

    await expect(
      capCurrencyMismatchFor(catalogueOf(offers), 'involve', {
        offer_id: 2001,
        currency: 'USD',
      }),
    ).resolves.toEqual({ capCurrency: 'THB', purchaseCapCurrency: 'USD' });
  });

  it('a program with no cap, or only rows in the purchase cap currency, is no mismatch', async () => {
    const offers = reader([
      { currency: 'THB', max_cap: 0, upsize_max_cap: null },
      { currency: 'USD', max_cap: 500 },
    ]);

    await expect(
      capCurrencyMismatchFor(catalogueOf(offers), 'involve', {
        offer_id: 2001,
        currency: 'USD',
      }),
    ).resolves.toBeNull();
  });

  it.each([
    ['a manual catalogue purchase', { catalog_offer_source: 'manual' }],
    [
      'a shop-detail manual purchase',
      { attribution_source: 'shop_detail_manual' },
    ],
    ['no offer id', { offer_id: undefined }],
    ['a blank offer id', { offer_id: ' ' }],
    ['a text offer id', { offer_id: 'abc' }],
    ['offer id 0', { offer_id: 0 }],
    ['a negative offer id', { offer_id: -1 }],
    ['a fractional offer id', { offer_id: 1.5 }],
  ])('%s is never read', async (_label, extra) => {
    const offers = reader([{ currency: 'THB', max_cap: 500 }]);

    await expect(
      capCurrencyMismatchFor(catalogueOf(offers), 'involve', {
        offer_id: 2001,
        currency: 'USD',
        ...extra,
      }),
    ).resolves.toBeNull();
    expect(offers.find).not.toHaveBeenCalled();
  });

  it('reads the caps in the currency they were typed in, once recorded (review M1)', async () => {
    const offers = reader([
      { currency: 'USD', cap_currency: 'THB', max_cap: 500 },
    ]);

    await expect(
      capCurrencyMismatchFor(catalogueOf(offers), 'involve', {
        offer_id: 2001,
        currency: 'USD',
      }),
    ).resolves.toEqual({ capCurrency: 'THB', purchaseCapCurrency: 'USD' });
    await expect(
      capCurrencyMismatchFor(catalogueOf(offers), 'involve', {
        offer_id: 2001,
        currency: 'THB',
      }),
    ).resolves.toBeNull();
  });

  describe('with BRAND_TERMS_HISTORY_FROM set (review M2)', () => {
    const FROM = new Date('2026-01-01T00:00:00.000Z');
    const BOUGHT = new Date('2026-11-04T03:00:00.000Z');
    function history(version: Record<string, unknown> | null, fail = false) {
      return {
        from: FROM,
        reader: {
          findOne: jest.fn((filter: Record<string, unknown>) => ({
            lean: () =>
              fail
                ? Promise.reject(new Error('down'))
                : Promise.resolve(filter.scope === 'offer' ? version : null),
          })),
        },
      };
    }
    // Re-entered in USD after the purchase; before that, 500 typed in THB.
    const accepted = () => reader([{ currency: 'USD', max_cap: 15 }]);

    it('compares the purchase with the cap in force when it was bought, in the currency that version recorded', async () => {
      const read = history({ before: { max_cap: 500, cap_currency: 'THB' } });

      await expect(
        capCurrencyMismatchFor(
          catalogueOf(accepted()),
          'involve',
          { offer_id: 2001, currency: 'USD', datetime_conversion: BOUGHT },
          read,
        ),
      ).resolves.toEqual({ capCurrency: 'THB', purchaseCapCurrency: 'USD' });
      expect(read.reader.findOne).toHaveBeenCalledWith(
        {
          scope: 'offer',
          offer_source: 'involve',
          offer_id: 2001,
          effective_from: { $gt: BOUGHT },
        },
        expect.anything(),
        expect.anything(),
      );
    });

    it('a cap that was off at the purchase is no cap to misread', async () => {
      await expect(
        capCurrencyMismatchFor(
          catalogueOf(accepted()),
          'involve',
          { offer_id: 2001, currency: 'USD', datetime_conversion: BOUGHT },
          history({ before: { max_cap: null, cap_currency: 'THB' } }),
        ),
      ).resolves.toBeNull();
    });

    it.each([
      [
        'a version from before #5438, with no currency',
        { before: { max_cap: 500 } },
        false,
      ],
      ['no version after the purchase', null, false],
      [
        'a history read that fails',
        { before: { max_cap: 500, cap_currency: 'THB' } },
        true,
      ],
    ])('reads the live caps for %s', async (_label, version, fail) => {
      await expect(
        capCurrencyMismatchFor(
          catalogueOf(accepted()),
          'involve',
          { offer_id: 2001, currency: 'USD', datetime_conversion: BOUGHT },
          history(version, fail),
        ),
      ).resolves.toBeNull();
    });

    it('reads the live caps for a purchase before the history starts, or with no time, or with the history off', async () => {
      const read = history({ before: { max_cap: 500, cap_currency: 'THB' } });
      for (const purchase of [
        { datetime_conversion: new Date('2025-12-31T00:00:00.000Z') },
        { datetime_conversion: 'not a time' },
        {},
      ]) {
        await expect(
          capCurrencyMismatchFor(
            catalogueOf(accepted()),
            'involve',
            { offer_id: 2001, currency: 'USD', ...purchase },
            read,
          ),
        ).resolves.toBeNull();
      }
      await expect(
        capCurrencyMismatchFor(
          catalogueOf(accepted()),
          'involve',
          { offer_id: 2001, currency: 'USD', datetime_conversion: BOUGHT },
          { ...read, from: null },
        ),
      ).resolves.toBeNull();
      expect(read.reader.findOne).not.toHaveBeenCalled();
    });

    it('reads a purchase time sent as text, as the Involve pull sends it (review round 2, N6, V4)', async () => {
      await expect(
        capCurrencyMismatchFor(
          catalogueOf(accepted()),
          'involve',
          {
            offer_id: 2001,
            currency: 'USD',
            datetime_conversion: '2026-11-04 10:00:00',
          },
          history({ before: { max_cap: 500, cap_currency: 'THB' } }),
        ),
      ).resolves.toEqual({ capCurrency: 'THB', purchaseCapCurrency: 'USD' });
    });

    it('keeps the upsize Max cap live, in the caps currency now', async () => {
      await expect(
        capCurrencyMismatchFor(
          catalogueOf(
            reader([{ currency: 'THB', max_cap: 0, upsize_max_cap: 300 }]),
          ),
          'involve',
          { offer_id: 2001, currency: 'USD', datetime_conversion: BOUGHT },
          history({ before: { max_cap: null, cap_currency: 'USD' } }),
        ),
      ).resolves.toEqual({ capCurrency: 'THB', purchaseCapCurrency: 'USD' });
    });
  });

  it('reads an offer id sent as text, as the stored row will hold it', async () => {
    const offers = reader([{ currency: 'THB', max_cap: 500 }]);

    await expect(
      capCurrencyMismatchFor(catalogueOf(offers), 'involve', {
        offer_id: '2001',
        currency: 'USD',
      }),
    ).resolves.toEqual({ capCurrency: 'THB', purchaseCapCurrency: 'USD' });
    expect(offers.find.mock.calls[0][0]).toEqual({
      offer_id: 2001,
      source: { $in: ['involve', null] },
    });
  });
});

describe('settleCapCurrency and the held-currency record, round 2 (#5438 slice 3)', () => {
  /** Each updateOne answers the next matchedCount, then the last one again. */
  function writer(...matchedCounts: number[]) {
    const answers = [...matchedCounts];
    return {
      updateOne: jest.fn(async () => ({
        matchedCount: answers.length > 1 ? answers.shift() : answers[0],
      })),
    };
  }
  const record = { currency: 'VND', kept: 'THB', since: new Date(0) };

  it('dry-run with a record: clears it, then still records the caps currency and notes what 1 would hold', async () => {
    const offers = writer(1);
    const held: HeldCapCurrency[] = [];
    const before = program({ partner_currency_held: record });

    await settleCapCurrency(
      catalogueOf(offers),
      planCapCurrencyWrite('dry-run', before, { currency: 'VND' }),
      before,
      held,
    );

    expect(
      offers.updateOne.mock.calls.map((call: unknown[]) => call[1]),
    ).toEqual([
      { $unset: { partner_currency_held: 1 } },
      { $set: { cap_currency: 'THB' } },
    ]);
    expect(held).toEqual([expect.objectContaining({ mode: 'dry-run' })]);
  });

  it('off with a record: one write clears it, and nothing else is written', async () => {
    const offers = writer(1);
    const before = program({ partner_currency_held: record });

    await settleCapCurrency(
      catalogueOf(offers),
      planCapCurrencyWrite('off', before, { currency: 'THB' }),
      before,
      [],
    );

    expect(offers.updateOne).toHaveBeenCalledTimes(1);
    expect(offers.updateOne).toHaveBeenCalledWith(
      { _id: PROGRAM_ID },
      { $unset: { partner_currency_held: 1 } },
      {},
    );
  });

  it('L7: 1 reports a change recorded earlier whose report never went out, and names the record to mark', async () => {
    const offers = writer(0);
    const held: HeldCapCurrency[] = [];
    const before = program({ partner_currency_held: record });

    await settleCapCurrency(
      catalogueOf(offers),
      planCapCurrencyWrite('on', before, { currency: 'VND' }),
      before,
      held,
    );

    expect(held).toEqual([
      expect.objectContaining({
        mode: 'on',
        record: {
          currency: 'VND',
          kept: 'THB',
          entryDone: false,
          emailDone: false,
        },
      }),
    ]);
  });

  it('L1 (round 3): one entry per program per run, however many feed rows name it', async () => {
    const held: HeldCapCurrency[] = [];
    const before = program();
    const plan = planCapCurrencyWrite('on', before, { currency: 'VND' });

    await settleCapCurrency(catalogueOf(writer(0, 1)), plan, before, held);
    await settleCapCurrency(
      catalogueOf(writer(0)),
      plan,
      program({ partner_currency_held: record }),
      held,
    );

    expect(held).toHaveLength(1);
  });

  it('a program already in the partner currency gets no held record, and is reported only when its caps currency is first recorded', async () => {
    const moved = program({ currency: 'USD', cap_currency: 'THB' });
    const plan = planCapCurrencyWrite('on', moved, { currency: 'USD' });
    const offers = writer(0);
    const held: HeldCapCurrency[] = [];

    await settleCapCurrency(catalogueOf(offers), plan, moved, held);

    expect(
      offers.updateOne.mock.calls.some((call: unknown[]) =>
        JSON.stringify(call[1]).includes('partner_currency_held":{'),
      ),
    ).toBe(false);
    expect(held).toEqual([]);
  });

  it('L1 (round 3, a): 1 hands back a change whose email went out but whose entry was not saved, for its entry only', async () => {
    const held: HeldCapCurrency[] = [];
    const before = program({
      partner_currency_held: { ...record, reported_at: new Date(1) },
    });

    await settleCapCurrency(
      catalogueOf(writer(0)),
      planCapCurrencyWrite('on', before, { currency: 'VND' }),
      before,
      held,
    );

    expect(held).toEqual([
      expect.objectContaining({
        record: {
          currency: 'VND',
          kept: 'THB',
          entryDone: false,
          emailDone: true,
        },
      }),
    ]);
  });

  it('L7: 1 reports nothing for a change whose entry and email are both out', async () => {
    const held: HeldCapCurrency[] = [];
    const before = program({
      partner_currency_held: {
        ...record,
        entry_at: new Date(1),
        reported_at: new Date(1),
      },
    });

    await settleCapCurrency(
      catalogueOf(writer(0)),
      planCapCurrencyWrite('on', before, { currency: 'VND' }),
      before,
      held,
    );

    expect(held).toEqual([]);
  });
});

describe('reportHeldCapCurrencies', () => {
  const actor = {
    type: 'system' as const,
    id: 'catalogue-sync:involve',
    label: 'Involve catalogue sync',
  };
  const now = new Date('2026-11-05T01:00:00.000Z');

  function held(mode: 'on' | 'dry-run', extra: Record<string, unknown> = {}) {
    const before = program(extra);
    const plan = planCapCurrencyWrite(mode, before, { currency: 'VND' });
    return {
      mode,
      program: before,
      change: (plan.guarded ?? plan.wouldHold)!,
    } as HeldCapCurrency;
  }

  describe('claims each record’s entry and email on the record before writing them, so each comes once per change (review round 1, L7; round 3, L1)', () => {
    const KEY = {
      _id: PROGRAM_ID,
      'partner_currency_held.currency': 'VND',
      'partner_currency_held.kept': 'THB',
    };
    const claim = (field: 'entry_at' | 'reported_at') => ({
      filter: { ...KEY, [`partner_currency_held.${field}`]: { $in: [null] } },
      update: { $set: { [`partner_currency_held.${field}`]: now } },
    });
    const release = (field: 'entry_at' | 'reported_at') => ({
      filter: { ...KEY, [`partner_currency_held.${field}`]: now },
      update: { $unset: { [`partner_currency_held.${field}`]: 1 } },
    });
    const marked = (offers: { updateOne: jest.Mock }) =>
      offers.updateOne.mock.calls.map(([filter, update]) => ({
        filter,
        update,
      }));
    const entry = (record: Record<string, unknown> = {}) => ({
      ...held('on'),
      record: { currency: 'VND', kept: 'THB', ...record },
    });
    const matched = () => ({
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    });

    it('claims the entry before writing it, and the email before sending it', async () => {
      const offers = matched();
      const append = jest.fn().mockResolvedValue(undefined);
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      await reportHeldCapCurrencies({ append }, { dispatch } as never, {
        source: 'involve',
        actor,
        held: [entry()],
        now,
        catalogue: catalogueOf(offers),
      });

      expect(marked(offers)).toEqual([claim('entry_at'), claim('reported_at')]);
      const [entryClaim, emailClaim] =
        offers.updateOne.mock.invocationCallOrder;
      expect(entryClaim).toBeLessThan(append.mock.invocationCallOrder[0]);
      expect(emailClaim).toBeLessThan(dispatch.mock.invocationCallOrder[0]);
    });

    it.each([
      ['the email failed', { status: 'failed' }],
      // Round 3, L2: a same-day retry of a failed send answers duplicate
      // without sending; that is not out.
      [
        'a same-day retry found the failed claim',
        { status: 'skipped_duplicate' },
      ],
      ['the email threw', null],
    ])(
      'releases the email claim when %s, so the email is owed next run, and keeps the entry',
      async (_label, result) => {
        const offers = matched();
        const dispatch =
          result === null
            ? jest.fn().mockRejectedValue(new Error('down'))
            : jest.fn().mockResolvedValue(result);
        await reportHeldCapCurrencies(
          { append: jest.fn().mockResolvedValue(undefined) },
          { dispatch } as never,
          {
            source: 'involve',
            actor,
            held: [entry()],
            now,
            catalogue: catalogueOf(offers),
          },
        );

        expect(marked(offers)).toEqual([
          claim('entry_at'),
          claim('reported_at'),
          release('reported_at'),
        ]);
      },
    );

    it('L1 (a): an entry that fails while the email goes out keeps the email claimed and releases the entry, and the next run writes only the entry, with no email', async () => {
      const offers = matched();
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      await reportHeldCapCurrencies(
        { append: jest.fn().mockRejectedValue(new Error('db')) },
        { dispatch } as never,
        {
          source: 'involve',
          actor,
          held: [entry()],
          now,
          catalogue: catalogueOf(offers),
        },
      );

      expect(marked(offers)).toEqual([
        claim('entry_at'),
        release('entry_at'),
        claim('reported_at'),
      ]);
      expect(dispatch).toHaveBeenCalledTimes(1);

      const retry = matched();
      const append = jest.fn().mockResolvedValue(undefined);
      dispatch.mockClear();
      await reportHeldCapCurrencies({ append }, { dispatch } as never, {
        source: 'involve',
        actor,
        held: [entry({ entryDone: false, emailDone: true })],
        now,
        catalogue: catalogueOf(retry),
      });

      expect(append).toHaveBeenCalledTimes(1);
      expect(dispatch).not.toHaveBeenCalled();
      expect(marked(retry)).toEqual([claim('entry_at')]);
    });

    it('L1 (b): a claim that cannot be saved is never written or sent: nothing goes, and the claim is released in case it landed', async () => {
      const offers = {
        updateOne: jest.fn().mockRejectedValue(new Error('mark failed')),
      };
      const append = jest.fn().mockResolvedValue(undefined);
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      await expect(
        reportHeldCapCurrencies({ append }, { dispatch } as never, {
          source: 'involve',
          actor,
          held: [entry()],
          now,
          catalogue: catalogueOf(offers),
        }),
      ).resolves.toBeUndefined();

      expect(append).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
      expect(marked(offers)).toEqual([
        claim('entry_at'),
        release('entry_at'),
        claim('reported_at'),
        release('reported_at'),
      ]);
    });

    it('L1 (b): a change another run already claimed is left out of this run’s entry and email; the others go', async () => {
      const second = {
        ...held('on', { _id: 'second', offer_name: 'Other' }),
        record: { currency: 'VND', kept: 'THB' },
      };
      const offers = {
        updateOne: jest.fn(async (filter: Record<string, unknown>) => ({
          matchedCount: filter._id === PROGRAM_ID ? 0 : 1,
        })),
      };
      const append = jest.fn().mockResolvedValue(undefined);
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      await reportHeldCapCurrencies({ append }, { dispatch } as never, {
        source: 'involve',
        actor,
        held: [entry(), second],
        now,
        catalogue: catalogueOf(offers),
      });

      expect(append).toHaveBeenCalledTimes(1);
      expect(append.mock.calls[0][0].entity_id).toBe('second');
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch.mock.calls[0][0].vars.count).toBe('1');
      expect(dispatch.mock.calls[0][0].vars.items).toBe(
        'Other: caps in THB while the partner sends VND',
      );
    });

    it('writes no second entry for a change whose entry an earlier run saved, and claims and sends its email (round 3, L2)', async () => {
      const offers = matched();
      const append = jest.fn().mockResolvedValue(undefined);
      await reportHeldCapCurrencies(
        { append },
        { dispatch: jest.fn().mockResolvedValue({ status: 'sent' }) } as never,
        {
          source: 'involve',
          actor,
          held: [entry({ entryDone: true })],
          now,
          catalogue: catalogueOf(offers),
        },
      );

      expect(append).not.toHaveBeenCalled();
      expect(marked(offers)).toEqual([claim('reported_at')]);
    });

    it('with no activity writer the entry has nothing to wait for: it is marked done, never written', async () => {
      const offers = matched();
      await reportHeldCapCurrencies(
        undefined,
        { dispatch: jest.fn().mockResolvedValue({ status: 'sent' }) } as never,
        {
          source: 'involve',
          actor,
          held: [entry()],
          now,
          catalogue: catalogueOf(offers),
        },
      );

      expect(marked(offers)).toEqual([claim('entry_at'), claim('reported_at')]);
    });

    it('never marks a dry-run entry', async () => {
      const offers = matched();
      await reportHeldCapCurrencies(
        { append: jest.fn().mockResolvedValue(undefined) },
        { dispatch: jest.fn().mockResolvedValue({ status: 'sent' }) } as never,
        {
          source: 'involve',
          actor,
          held: [held('dry-run')],
          now,
          catalogue: catalogueOf(offers),
        },
      );

      expect(offers.updateOne).not.toHaveBeenCalled();
    });
  });

  it('records nothing and sends nothing for a run that held nothing', async () => {
    const activity = { append: jest.fn() };
    const opsAlerts = { dispatch: jest.fn() };
    await reportHeldCapCurrencies(activity, opsAlerts as never, {
      source: 'involve',
      actor,
      held: [],
      now,
    });
    expect(activity.append).not.toHaveBeenCalled();
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('sends one email per run, with no comma inside a program’s line', async () => {
    const activity = { append: jest.fn().mockResolvedValue(undefined) };
    const opsAlerts = { dispatch: jest.fn().mockResolvedValue({}) };
    await reportHeldCapCurrencies(activity, opsAlerts as never, {
      source: 'involve',
      actor,
      held: [held('on'), held('on', { _id: 'second', offer_name: 'Other' })],
      now,
    });
    expect(activity.append).toHaveBeenCalledTimes(2);
    expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
    const input = opsAlerts.dispatch.mock.calls[0][0];
    expect(input.vars.items.split(', ')).toEqual([
      'Shop  Inc: caps in THB while the partner sends VND',
      'Other: caps in THB while the partner sends VND',
    ]);
    expect(input.vars.count).toBe('2');
    expect(input.batchSize).toBe(2);
    expect(input.occurrenceId).toBe(input.vars.reference);
  });

  it('one run on one day is one occurrence, whatever order the programs come in', async () => {
    const opsAlerts = { dispatch: jest.fn().mockResolvedValue({}) };
    const a = held('on');
    const b = held('on', { _id: 'second' });
    for (const list of [
      [a, b],
      [b, a],
    ]) {
      await reportHeldCapCurrencies(undefined, opsAlerts as never, {
        source: 'involve',
        actor,
        held: list,
        now,
      });
    }
    const [first, second] = opsAlerts.dispatch.mock.calls.map(
      ([input]) => input.occurrenceId,
    );
    expect(first).toBe(second);
  });

  it('a dry run is its own occurrence, so turning the guard on still alerts', async () => {
    const opsAlerts = { dispatch: jest.fn().mockResolvedValue({}) };
    for (const mode of ['dry-run', 'on'] as const) {
      await reportHeldCapCurrencies(undefined, opsAlerts as never, {
        source: 'involve',
        actor,
        held: [held(mode)],
        now,
      });
    }
    const [dry, on] = opsAlerts.dispatch.mock.calls.map(([input]) => input);
    expect(dry.vars.reason).toBe('dry_run');
    expect(on.vars.reason).toBe('held');
    expect(dry.occurrenceId).not.toBe(on.occurrenceId);
  });

  it('never throws when a record or the email fails', async () => {
    const activity = { append: jest.fn().mockRejectedValue(new Error('down')) };
    const opsAlerts = {
      dispatch: jest.fn().mockRejectedValue(new Error('down')),
    };
    await expect(
      reportHeldCapCurrencies(activity, opsAlerts as never, {
        source: 'involve',
        actor,
        held: [held('on')],
        now,
      }),
    ).resolves.toBeUndefined();
  });

  it('names a blank currency in words, never as an empty code', async () => {
    const activity = { append: jest.fn().mockResolvedValue(undefined) };
    await reportHeldCapCurrencies(activity, undefined, {
      source: 'involve',
      actor,
      held: [held('on', { currency: '' })],
      now,
    });
    const entry = activity.append.mock.calls[0][0];
    expect(entry.summary).toContain('kept Shop, Inc in no currency (THB)');
    expect(entry.metadata).toEqual(
      expect.objectContaining({ currency_kept: '', cap_currency: 'THB' }),
    );
  });
});
