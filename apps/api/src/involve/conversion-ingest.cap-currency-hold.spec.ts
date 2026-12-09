import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { GototrackActivationEvent } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { Types } from 'mongoose';
import { queryReturning } from 'src/test-support/query-returning';

import { NotificationService } from 'src/notification/notification.service';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { ConversionIngestService } from './conversion-ingest.service';
import { CONVERSION_INGEST_PORT_PROVIDER } from './conversion-ingest.mongo.adapter';
import { FlaggedProgrammeHoldService } from './flagged-programme-hold.service';
import { Deeplink } from './schemas/deeplink.schema';
import { AFFILIATE_CATALOGUE_PORT_PROVIDER } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { OFFER_CASHBACK_ALLOWED_PORT_PROVIDER } from 'src/offer/offer-cashback-allowed.mongo.adapter';
import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import { USER_READ_PORT_PROVIDER } from 'src/user/user-read.mongo.adapter';

/*
 * #5438 slice 2 (founder decision C, 4 Nov 2026): a new purchase in a
 * currency its program's caps were not typed in is held for review, as the
 * #3118 hold is. A cap is a bare number, typed in THB on a THB or blank
 * program and in USD on any other, and the payout caps each purchase in its
 * own stored currency, so a USD purchase on a THB program with a 500 cap
 * would be capped at 500 USD. The hold ships dark behind
 * PROGRAM_CAP_CURRENCY_GUARD_ENABLED, the switch slice 1 added: every case
 * runs with it at `1` except the ones that set it otherwise. These cases run
 * the ingest with the lifecycle left out, so the direct write at the end of
 * storeConversion stores the row in a fake store, except where a case says
 * otherwise.
 */

const SWITCH = 'PROGRAM_CAP_CURRENCY_GUARD_ENABLED';
const PROGRAMME_SWITCH = 'PROGRAMME_NO_CASHBACK_HOLD_ENABLED';
const MEMBER = 'aaaaaaaaaaaaaaaaaaaa5438';
const REASON = 'cap_currency_mismatch';
const PURCHASED = new Date('2026-11-05T03:00:00.000Z');
const MINTED = new Date('2026-10-01T00:00:00.000Z');
const HELD_AT = new Date('2026-11-05T04:00:00.000Z');
const PROJECTION = {
  currency: 1,
  cap_currency: 1,
  max_cap: 1,
  upsize_max_cap: 1,
};

type Row = Record<string, unknown>;

/**
 * The catalogue. Involve 2001 is a THB program with a Max cap; 2002 is a VND
 * program (its caps are in USD) with a Max cap; 2003 is a THB program with no
 * cap; 2004 is a legacy row with no source and an upsize Max cap alone; 2005
 * has no currency (THB) and a Max cap. AccessTrade 777 is a THB program with
 * a Max cap on its own network only.
 */
const OFFER_ROWS: Row[] = [
  { source: 'involve', offer_id: 2001, currency: 'THB', max_cap: 500 },
  { source: 'involve', offer_id: 2002, currency: 'VND', max_cap: 10 },
  { source: 'involve', offer_id: 2003, currency: 'THB', max_cap: 0 },
  { offer_id: 2004, currency: 'THB', max_cap: null, upsize_max_cap: 300 },
  { source: 'involve', offer_id: 2005, max_cap: 500 },
  { source: 'accesstrade', offer_id: 777, currency: 'THB', max_cap: 500 },
];

/** A USD purchase on Involve 2001, tagged to the member, as a feed sends it. */
function purchase(overrides: Row = {}): Row {
  return {
    conversion_id: 900054380,
    offer_id: 2001,
    merchant_id: 1,
    offer_name: 'Shop TH',
    aff_sub1: `user_id:${MEMBER}`,
    currency: 'USD',
    sale_amount: 100,
    payout: 3,
    conversion_status: 'pending',
    datetime_conversion: PURCHASED,
    ...overrides,
  };
}

/** The purchase as stored once the cap-currency hold held it. */
function heldRow(overrides: Row = {}): Row {
  return {
    _id: 'row-1',
    conversion_id: 900054380,
    source: 'involve',
    offer_id: 2001,
    merchant_id: 1,
    aff_sub1: `user_id:${MEMBER}`,
    user_id: new Types.ObjectId(MEMBER),
    currency: 'USD',
    conversion_status: 'quarantined',
    flagged: true,
    flag_reason: REASON,
    cap_currency_held_at: HELD_AT,
    raw: { original_conversion_status: 'pending' },
    createdAt: HELD_AT,
    ...overrides,
  };
}

describe('ConversionIngestService holds a new purchase in another currency from its program caps (#5438 slice 2)', () => {
  let service: ConversionIngestService;
  let stored: Row | null;
  let previous: Record<string, string | undefined>;
  let offerFind: jest.Mock;
  // #3118: whether every programme reads as "Partner allows cashback: No".
  let markedNo: boolean;
  let lifecycle: { ingest: jest.Mock };
  let conversionModel: {
    findOne: jest.Mock;
    countDocuments: jest.Mock;
    findOneAndUpdate: jest.Mock;
    updateOne: jest.Mock;
  };

  /** The reads the hold makes: the program rows of the purchase's network. */
  function capReads(): unknown[][] {
    return offerFind.mock.calls.filter(
      ([, projection]) =>
        JSON.stringify(projection) === JSON.stringify(PROJECTION),
    );
  }

  async function build(
    options: { reader?: boolean; lifecycle?: boolean; rows?: Row[] } = {},
  ): Promise<void> {
    const rows = options.rows ?? OFFER_ROWS;
    offerFind = jest.fn((filter: Row) => {
      const sources = (filter.source as { $in?: unknown[] } | undefined)?.$in;
      if (typeof filter.offer_id !== 'number' || !Array.isArray(sources)) {
        // Every other catalogue read (the purchase-terms stamp's) finds none.
        return queryReturning([]);
      }
      return queryReturning(
        rows
          .filter(
            (row) =>
              row.offer_id === filter.offer_id &&
              // Mongo: null in $in also matches a missing field.
              sources.includes(row.source ?? null),
          )
          .map((row) => ({ ...row })),
      );
    });
    lifecycle = {
      ingest: jest.fn(async () => ({
        outcome: 'legacy_applied',
        transition_version: 1,
      })),
    };
    const providers: unknown[] = [
      ConversionIngestService,
      USER_READ_PORT_PROVIDER,
      CONVERSION_INGEST_PORT_PROVIDER,
      // #6466 Part 7: the adapter also takes the activation and
      // wallet-adjustment models. The service is given neither here, as
      // before, so both tokens resolve to nothing and its activation and
      // compensation reads stay switched off.
      {
        provide: getModelToken(GototrackActivationEvent.name),
        useValue: undefined,
      },
      { provide: getModelToken(WalletAdjustment.name), useValue: undefined },
      { provide: getModelToken(Conversion.name), useValue: conversionModel },
      {
        provide: getModelToken(Offer.name),
        useValue: {
          findOne: jest.fn(() => queryReturning(null)),
          find: offerFind,
          exists: jest.fn(async (filter: Row) =>
            markedNo && filter.cashback_allowed === false
              ? { _id: 'flagged' }
              : null,
          ),
        },
      },
      {
        provide: getModelToken(FeeRate.name),
        useValue: {
          findOne: jest.fn(() => queryReturning({ system: 30, max_cap: 1000 })),
        },
      },
      {
        provide: getModelToken(Deeplink.name),
        useValue: {
          exists: jest.fn(async () => ({ _id: 'mint' })),
          findOne: jest.fn(() => queryReturning({ createdAt: MINTED })),
        },
      },
      {
        provide: getModelToken(User.name),
        useValue: {
          findById: jest.fn(() =>
            queryReturning({
              _id: new Types.ObjectId(MEMBER),
              market: 'TH',
              disabled: false,
              deletion_requested_at: null,
            }),
          ),
        },
      },
      {
        provide: NotificationService,
        useValue: { dispatch: jest.fn(async () => undefined) },
      },
    ];
    if (options.reader ?? true) {
      providers.push(
        FlaggedProgrammeHoldService,
        OFFER_CASHBACK_ALLOWED_PORT_PROVIDER,
        AFFILIATE_CATALOGUE_PORT_PROVIDER,
        { provide: getModelToken(Brand.name), useValue: {} },
        { provide: getModelToken(PartnerFeedBaseline.name), useValue: {} },
      );
    }
    if (options.lifecycle) {
      providers.push({
        provide: QuestConversionLifecycleService,
        useValue: lifecycle,
      });
    }
    const moduleRef = await Test.createTestingModule({
      providers: providers as never,
    }).compile();
    service = moduleRef.get(ConversionIngestService);
  }

  beforeEach(async () => {
    previous = {
      [SWITCH]: process.env[SWITCH],
      [PROGRAMME_SWITCH]: process.env[PROGRAMME_SWITCH],
    };
    process.env[SWITCH] = '1';
    delete process.env[PROGRAMME_SWITCH];
    stored = null;
    markedNo = false;
    conversionModel = {
      findOne: jest.fn(() => queryReturning(stored ? { ...stored } : null)),
      countDocuments: jest.fn(() => queryReturning(stored ? 1 : 0)),
      findOneAndUpdate: jest.fn(async (_filter: Row, update: Row) => {
        stored = stored
          ? { ...stored, ...update }
          : { _id: 'row-1', ...update, createdAt: new Date() };
        return stored;
      }),
      updateOne: jest.fn(async (filter: Row, update: { $set?: Row }) => {
        const guard = Object.keys(filter).find((key) => key !== '_id');
        if (!stored || (guard && stored[guard] !== undefined)) {
          return { modifiedCount: 0 };
        }
        Object.assign(stored, update.$set);
        return { modifiedCount: 1 };
      }),
    };
    await build();
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    jest.restoreAllMocks();
  });

  it('C1: holds a new USD purchase on a THB program with a Max cap, stamps when the hold began, and reads the program once on its own network', async () => {
    await service.upsertConversion(purchase());

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flagged: true,
      flag_reason: REASON,
      currency: 'USD',
      raw: { original_conversion_status: 'pending' },
    });
    expect(stored?.cap_currency_held_at).toBeInstanceOf(Date);
    expect(capReads()).toEqual([
      [{ offer_id: 2001, source: { $in: ['involve', null] } }, PROJECTION],
    ]);
  });

  it('C2: holds a new THB purchase on a VND program (caps in USD) the same way, from the authoritative pull', async () => {
    await service.upsertFromAuthoritativePull(
      purchase({
        offer_id: 2002,
        currency: 'THB',
        conversion_status: 'approved',
      }),
      'involve',
    );

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
      raw: { original_conversion_status: 'approved' },
    });
    expect(stored?.cap_currency_held_at).toBeInstanceOf(Date);
  });

  it.each([
    ['a THB purchase on a THB program', 2001, 'THB'],
    ['a USD purchase on a VND program', 2002, 'USD'],
    ['a purchase with no currency on a THB program', 2001, ''],
    ['a THB purchase on a program with no currency', 2005, 'THB'],
  ])(
    'C3 (PIN): stores %s as sent: the caps are in its currency',
    async (_label, offerId, currency) => {
      await service.upsertConversion(purchase({ offer_id: offerId, currency }));

      expect(stored).toMatchObject({ conversion_status: 'pending' });
      expect(stored).not.toHaveProperty('cap_currency_held_at');
      expect(capReads()).toHaveLength(1);
    },
  );

  it('C3b: a USD purchase on a program with no currency is held: a blank currency is THB', async () => {
    await service.upsertConversion(purchase({ offer_id: 2005 }));

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
  });

  it.each([
    ['no cap fields', {}],
    ['both caps null', { max_cap: null, upsize_max_cap: null }],
    ['both caps 0', { max_cap: 0, upsize_max_cap: 0 }],
    ['a negative cap', { max_cap: -5 }],
    ['a cap stored as text', { max_cap: '500' }],
  ])(
    'C4 (PIN): stores a USD purchase on a THB program with %s as sent: there is no cap to misread',
    async (_label, caps) => {
      await build({
        rows: [{ source: 'involve', offer_id: 2001, currency: 'THB', ...caps }],
      });

      await service.upsertConversion(purchase());

      expect(stored).toMatchObject({ conversion_status: 'pending' });
      expect(stored).not.toHaveProperty('cap_currency_held_at');
    },
  );

  it('C4b: a program with no row at all holds nothing', async () => {
    await service.upsertConversion(purchase({ offer_id: 9999 }));

    expect(stored).toMatchObject({ conversion_status: 'pending' });
    expect(stored).not.toHaveProperty('cap_currency_held_at');
  });

  it('C5: an upsize Max cap alone counts, and a legacy row with no source is Involve', async () => {
    await service.upsertConversion(purchase({ offer_id: 2004 }));

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
  });

  it('C6 (PIN): never reaches back: a purchase stored before is re-read as approved and stays payable, with no program read', async () => {
    stored = {
      _id: 'row-1',
      conversion_id: 900054380,
      source: 'involve',
      offer_id: 2001,
      merchant_id: 1,
      aff_sub1: `user_id:${MEMBER}`,
      user_id: new Types.ObjectId(MEMBER),
      currency: 'USD',
      conversion_status: 'pending',
      raw: {},
      createdAt: new Date('2026-10-20T00:00:00.000Z'),
    };

    await service.upsertFromAuthoritativePull(
      purchase({ conversion_status: 'approved' }),
      'involve',
    );

    expect(stored).toMatchObject({ conversion_status: 'approved' });
    expect(capReads()).toHaveLength(0);
  });

  it('C7: keeps a held purchase held when the partner approves it later, even after the caps are cleared, with no program read', async () => {
    await build({ rows: [] });
    stored = heldRow();

    await service.upsertFromAuthoritativePull(
      purchase({ conversion_status: 'approved' }),
      'involve',
    );

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
      raw: { original_conversion_status: 'approved' },
      cap_currency_held_at: HELD_AT,
    });
    expect(capReads()).toHaveLength(0);
  });

  it('C8: a partner rejection lands on a held purchase and keeps the hold time, so the write for a later approval is a hold again', async () => {
    stored = heldRow();

    await service.upsertFromAuthoritativePull(
      purchase({ conversion_status: 'rejected' }),
      'involve',
    );
    expect(stored).toMatchObject({
      conversion_status: 'rejected',
      cap_currency_held_at: HELD_AT,
    });

    await service.upsertFromAuthoritativePull(
      purchase({ conversion_status: 'approved' }),
      'involve',
    );
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
  });

  it('C9: a new rejected purchase lands as rejected but carries the hold time, so the write for a later approval is a hold', async () => {
    await service.upsertFromAuthoritativePull(
      purchase({ conversion_status: 'rejected' }),
      'involve',
    );
    expect(stored).toMatchObject({ conversion_status: 'rejected' });
    expect(stored?.cap_currency_held_at).toBeInstanceOf(Date);

    await service.upsertFromAuthoritativePull(
      purchase({ conversion_status: 'approved' }),
      'involve',
    );
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
  });

  it("C10: a write another guard holds keeps that guard's reason and the hold time, and the next clean write is held for the currency again", async () => {
    await service.upsertFromAuthoritativePull(
      purchase({ conversion_status: 'approved', payout: 99999999 }),
      'involve',
    );
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'amount_out_of_range',
    });
    expect(stored?.cap_currency_held_at).toBeInstanceOf(Date);

    await service.upsertFromAuthoritativePull(
      purchase({ conversion_status: 'approved' }),
      'involve',
    );
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
  });

  it('C11: a new untagged purchase is held for the currency, so a claim-attach cannot pay it first', async () => {
    await service.upsertFromAuthoritativePull(
      purchase({ conversion_status: 'approved', aff_sub1: '' }),
      'involve',
    );

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
      raw: { original_flag_reason: 'unattributed_manual_link' },
    });
  });

  it('C12 (PIN): a reviewed release stands: a row with a release receipt is not held again', async () => {
    stored = heldRow({
      conversion_status: 'pending',
      flagged: false,
      hold_release: {
        at: new Date('2026-11-05T05:00:00.000Z'),
        by: 'ops-reviewer',
        reason: 'unmatched_attribution',
      },
    });

    await service.upsertFromAuthoritativePull(
      purchase({ conversion_status: 'approved' }),
      'involve',
    );

    expect(stored).toMatchObject({ conversion_status: 'approved' });
  });

  it('C13: a write that keeps the hold stores no release receipt beside it, and logs the receipt it dropped', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    stored = heldRow({ flag_reason: 'predates_mint' });

    await service.upsertFromAuthoritativePull(
      purchase({ conversion_status: 'approved' }),
      'involve',
    );

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
      cap_currency_held_at: HELD_AT,
    });
    expect(stored).not.toHaveProperty('hold_release');
    expect(warn).toHaveBeenCalledWith(
      'cap_currency_purchase_hold_receipt_dropped source=involve conversion_id=900054380 reason=predates_mint',
    );
  });

  it("C14: reads the purchase's own network: an AccessTrade purchase on a capped THB campaign is held", async () => {
    await service.upsertFromAuthoritativePull(
      purchase({
        source: 'accesstrade',
        provider_conversion_id: 'AT-5438-1',
        offer_id: 777,
        merchant_id: 777,
        offer_name: 'AccessTrade 777',
      }),
      'accesstrade',
    );

    expect(stored).toMatchObject({
      source: 'accesstrade',
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
    expect(capReads()).toEqual([
      [{ offer_id: 777, source: { $in: ['accesstrade'] } }, PROJECTION],
    ]);
  });

  it('C15: with the lifecycle wired, the held purchase reaches the lifecycle held, with the hold time', async () => {
    await build({ lifecycle: true });

    await service.upsertConversion(purchase());

    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
    const written = lifecycle.ingest.mock.calls[0][0] as Row;
    expect(written).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
    expect(written.cap_currency_held_at).toBeInstanceOf(Date);
  });

  it('C16: dry-run stores the purchase as sent, with no hold time, and logs what 1 would hold', async () => {
    process.env[SWITCH] = 'dry-run';
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    await service.upsertConversion(purchase());

    expect(stored).toMatchObject({ conversion_status: 'pending' });
    expect(stored).not.toHaveProperty('cap_currency_held_at');
    expect(warn).toHaveBeenCalledWith(
      'cap_currency_purchase_hold mode=dry-run reason=cap_currency_mismatch source=involve conversion_id=900054380 cap_currency=THB purchase_cap_currency=USD',
    );
  });

  it('C16b: dry-run keeps a purchase held while it was 1 held, with no read: only off lifts a hold (review L1)', async () => {
    process.env[SWITCH] = 'dry-run';
    stored = heldRow();

    await service.upsertFromAuthoritativePull(
      purchase({ conversion_status: 'approved' }),
      'involve',
    );

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
      cap_currency_held_at: HELD_AT,
    });
    expect(capReads()).toHaveLength(0);
  });

  it('C16c: dry-run judges a purchase by the currency the caps were typed in, after a dry-run sync moved the program (review M1)', async () => {
    process.env[SWITCH] = 'dry-run';
    await build({
      rows: [
        {
          source: 'involve',
          offer_id: 2001,
          currency: 'USD',
          cap_currency: 'THB',
          max_cap: 500,
        },
      ],
    });
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    await service.upsertConversion(purchase({ conversion_id: 900054381 }));
    stored = null;
    await service.upsertConversion(
      purchase({ conversion_id: 900054382, currency: 'THB' }),
    );

    const lines = warn.mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.startsWith('cap_currency_purchase_hold '));
    expect(lines).toEqual([
      'cap_currency_purchase_hold mode=dry-run reason=cap_currency_mismatch source=involve conversion_id=900054381 cap_currency=THB purchase_cap_currency=USD',
    ]);
  });

  it('C16d: 1 holds a USD purchase on a program whose caps were typed in THB, even though the program is now in USD', async () => {
    await build({
      rows: [
        {
          source: 'involve',
          offer_id: 2001,
          currency: 'USD',
          cap_currency: 'THB',
          max_cap: 500,
        },
      ],
    });

    await service.upsertConversion(purchase());

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
  });

  it('C16e: dry-run logs a program read that fails and stores the purchase as today; 1 fails the write (review L5)', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    offerFind.mockImplementation(() => {
      throw new Error('offers down');
    });
    process.env[SWITCH] = 'dry-run';

    await service.upsertConversion(purchase());

    expect(stored).toMatchObject({ conversion_status: 'pending' });
    expect(warn).toHaveBeenCalledWith(
      'cap_currency_purchase_hold_read_failed mode=dry-run source=involve conversion_id=900054380 reason=Error',
    );

    stored = null;
    process.env[SWITCH] = '1';
    await expect(service.upsertConversion(purchase())).rejects.toThrow(
      'offers down',
    );
    expect(stored).toBeNull();
  });

  it.each([undefined, '', '0', 'true', 'on', ' 1', '1 ', 'DRY-RUN'])(
    'C17 (PIN): with the switch %p, a new USD purchase on a capped THB program is stored as today, with no program read and no hold time',
    async (value) => {
      if (value === undefined) delete process.env[SWITCH];
      else process.env[SWITCH] = value;

      await service.upsertConversion(purchase());

      expect(stored).toMatchObject({ conversion_status: 'pending' });
      expect(stored).not.toHaveProperty('cap_currency_held_at');
      expect(capReads()).toHaveLength(0);
    },
  );

  it('C17b (PIN): with the switch off, a purchase already held is credited by its next partner write, as today', async () => {
    delete process.env[SWITCH];
    stored = heldRow();

    await service.upsertFromAuthoritativePull(
      purchase({ conversion_status: 'approved' }),
      'involve',
    );

    expect(stored).toMatchObject({ conversion_status: 'approved' });
  });

  it('C18: logs the hold with its reason, network, conversion id and the two cap currencies, never the member or an amount', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    await service.upsertConversion(purchase());

    expect(warn).toHaveBeenCalledWith(
      'cap_currency_purchase_hold mode=on reason=cap_currency_mismatch source=involve conversion_id=900054380 cap_currency=THB purchase_cap_currency=USD',
    );
  });

  it('C19: a feed cannot set the hold time', async () => {
    await service.upsertConversion(
      purchase({
        currency: 'THB',
        cap_currency_held_at: new Date('2020-01-01T00:00:00.000Z'),
      }),
    );

    expect(stored).toMatchObject({ conversion_status: 'pending' });
    expect(stored).not.toHaveProperty('cap_currency_held_at');
  });

  it('C20: without the reader no new purchase is held, but a row already held stays held', async () => {
    await build({ reader: false });

    await service.upsertConversion(purchase());
    expect(stored).toMatchObject({ conversion_status: 'pending' });

    stored = heldRow();
    await service.upsertFromAuthoritativePull(
      purchase({ conversion_status: 'approved' }),
      'involve',
    );
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
  });

  it('C21 (PIN): every read of the stored row selects the hold time, so a held purchase keeps its hold', async () => {
    const projections: string[] = [];
    conversionModel.findOne.mockImplementation(() => {
      const query = queryReturning(stored ? { ...stored } : null);
      return {
        ...query,
        select: (fields: unknown) => {
          projections.push(typeof fields === 'string' ? fields : '');
          return query;
        },
      };
    });
    stored = heldRow();

    await service.upsertFromAuthoritativePull(
      purchase({ conversion_status: 'approved' }),
      'involve',
    );

    const storedRowReads = projections.filter((fields) =>
      fields.split(/\s+/).includes('hold_release'),
    );
    expect(storedRowReads.length).toBeGreaterThan(0);
    for (const fields of storedRowReads) {
      expect(fields.split(/\s+/)).toContain('cap_currency_held_at');
    }
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
  });

  it('C22: with both holds on, a purchase on a programme marked No keeps that reason and carries both hold times', async () => {
    process.env[PROGRAMME_SWITCH] = '1';
    markedNo = true;

    await service.upsertConversion(purchase());

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'programme_cashback_not_allowed',
    });
    expect(stored?.programme_cashback_held_at).toBeInstanceOf(Date);
    expect(stored?.cap_currency_held_at).toBeInstanceOf(Date);
  });

  describe('a reviewed Release of another hold on a purchase that carries the hold time', () => {
    it('C23: with the switch at 1, is refused, and nothing is written or recorded', async () => {
      await build({ lifecycle: true });
      stored = heldRow({ flag_reason: 'predates_mint' });

      await expect(
        service.releaseQuarantinedAttribution('900054380', {
          reviewedBy: 'ops@gogocash.co',
        }),
      ).resolves.toEqual({ released: false, reason: 'cap_currency_hold' });

      expect(lifecycle.ingest).not.toHaveBeenCalled();
      expect(conversionModel.updateOne).not.toHaveBeenCalled();
      expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('C23b: with the switch at dry-run, is refused too (review L1)', async () => {
      process.env[SWITCH] = 'dry-run';
      await build({ lifecycle: true });
      stored = heldRow({ flag_reason: 'predates_mint' });

      await expect(
        service.releaseQuarantinedAttribution('900054380', {
          reviewedBy: 'ops@gogocash.co',
        }),
      ).resolves.toEqual({ released: false, reason: 'cap_currency_hold' });
      expect(lifecycle.ingest).not.toHaveBeenCalled();
    });

    it.each([undefined, '0'])(
      'C24 (PIN): with the switch %p, releases it, as today',
      async (value) => {
        if (value === undefined) delete process.env[SWITCH];
        else process.env[SWITCH] = value;
        await build({ lifecycle: true });
        stored = heldRow({ flag_reason: 'predates_mint' });

        await expect(
          service.releaseQuarantinedAttribution('900054380', {
            reviewedBy: 'ops@gogocash.co',
          }),
        ).resolves.toMatchObject({
          released: true,
          restored_status: 'pending',
        });
        expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
      },
    );

    it('C25 (PIN): with the switch at 1, a purchase held for the currency itself is refused as the wrong hold: it is not releasable yet', async () => {
      await build({ lifecycle: true });
      stored = heldRow();

      await expect(
        service.releaseQuarantinedAttribution('900054380', {
          reviewedBy: 'ops@gogocash.co',
        }),
      ).resolves.toEqual({ released: false, reason: 'wrong_flag_reason' });
      expect(lifecycle.ingest).not.toHaveBeenCalled();
    });
  });
});
