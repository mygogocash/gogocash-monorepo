import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { GototrackActivationEvent } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { Types } from 'mongoose';
import { queryReturning } from 'src/test-support/query-returning';
import { programmeRows } from 'src/test-support/offer-programme-rows';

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
 * #3118 item 5 (founder decision, 30 Oct 2026): a purchase through a link a
 * member already holds, to a programme later marked "Partner allows cashback:
 * No", is held for review: neither credited nor rejected. Only an order first
 * stored while the programme is marked No is held; an order stored before the
 * flag keeps paying. The hold ships dark behind the opt-in
 * PROGRAMME_NO_CASHBACK_HOLD_ENABLED: every case runs with it set to `1`
 * except the H19 to H21 controls, R5 and R6, which prove that unset and every
 * other value keep today's crediting. These cases run the ingest with the
 * lifecycle left
 * out, so the direct write at the end of storeConversion stores the row in a
 * fake store, except where a case says otherwise. With the lifecycle wired,
 * the forward-only rule refuses a write that turns a final row into a hold
 * (H7, H11): that order stays Rejected, and is never credited either way.
 */

const SWITCH = 'PROGRAMME_NO_CASHBACK_HOLD_ENABLED';
const MEMBER = 'aaaaaaaaaaaaaaaaaaaa3118';
const REASON = 'programme_cashback_not_allowed';
const PURCHASED = new Date('2026-10-30T03:00:00.000Z');
const MINTED = new Date('2026-10-01T00:00:00.000Z');
const HELD_AT = new Date('2026-10-30T04:00:00.000Z');

type Row = Record<string, unknown>;

/**
 * The catalogue. KTC Credit Card (Involve 1732) and B2S (3337, a legacy row
 * with no source) are marked No. Lazada (4648) is not, but a relinked card
 * (5555) that wraps it is. AccessTrade campaign 777 is marked No on its own
 * network only.
 */
const OFFER_ROWS: Row[] = [
  { source: 'involve', offer_id: 1732, cashback_allowed: false },
  { offer_id: 3337, cashback_allowed: false },
  { source: 'involve', offer_id: 4648, cashback_allowed: true },
  {
    source: 'involve',
    offer_id: 5555,
    provider_offer_id: 4648,
    cashback_allowed: false,
  },
  { source: 'accesstrade', offer_id: 777, cashback_allowed: false },
];

/** A KTC order tagged to the member, as a feed sends it. */
function ktcRow(overrides: Row = {}): Row {
  return {
    conversion_id: 900031180,
    offer_id: 1732,
    merchant_id: 1,
    offer_name: 'KTC Credit Card',
    aff_sub1: `user_id:${MEMBER}`,
    currency: 'THB',
    sale_amount: 1000,
    payout: 30,
    conversion_status: 'pending',
    datetime_conversion: PURCHASED,
    ...overrides,
  };
}

/** The KTC order as stored once the flagged-programme hold held it. */
function heldRow(overrides: Row = {}): Row {
  return {
    _id: 'row-1',
    conversion_id: 900031180,
    source: 'involve',
    offer_id: 1732,
    merchant_id: 1,
    aff_sub1: `user_id:${MEMBER}`,
    user_id: new Types.ObjectId(MEMBER),
    conversion_status: 'quarantined',
    flagged: true,
    flag_reason: REASON,
    programme_cashback_held_at: HELD_AT,
    raw: { original_conversion_status: 'pending' },
    createdAt: HELD_AT,
    ...overrides,
  };
}

describe('ConversionIngestService holds an order on a programme marked "Partner allows cashback: No" (#3118 item 5)', () => {
  let service: ConversionIngestService;
  let stored: Row | null;
  let previousSwitch: string | undefined;
  let offerExists: jest.Mock;
  let notifications: { dispatch: jest.Mock };
  let lifecycle: { ingest: jest.Mock };
  let conversionModel: {
    findOne: jest.Mock;
    countDocuments: jest.Mock;
    findOneAndUpdate: jest.Mock;
    updateOne: jest.Mock;
  };

  async function build(
    options: {
      mint?: boolean;
      reader?: boolean;
      lifecycle?: boolean;
      rows?: Row[];
    } = {},
  ): Promise<void> {
    const mint = options.mint ?? true;
    offerExists = jest.fn(programmeRows(options.rows ?? OFFER_ROWS));
    notifications = { dispatch: jest.fn(async () => undefined) };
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
          // resolveMerchantId (the Involve postback lane) reads the explicit
          // Involve row; every other catalogue read finds nothing.
          findOne: jest.fn((filter: Row) =>
            queryReturning(
              filter.source === 'involve' &&
                (filter.offer_id === 1732 || filter.offer_id === 4648)
                ? { merchant_id: 1 }
                : null,
            ),
          ),
          find: jest.fn(() => queryReturning([])),
          exists: offerExists,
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
          exists: jest.fn(async () => (mint ? { _id: 'mint' } : null)),
          // The first mint, for the postback clock check (SEC-9).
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
      { provide: NotificationService, useValue: notifications },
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
    // The hold is opt-in. Every case runs with it on unless it says otherwise.
    previousSwitch = process.env[SWITCH];
    process.env[SWITCH] = '1';
    stored = null;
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
    if (previousSwitch === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = previousSwitch;
    jest.restoreAllMocks();
  });

  it('H1: holds a new pending order on a programme marked No, and stamps when the hold began', async () => {
    await service.upsertConversion(ktcRow());

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flagged: true,
      flag_reason: REASON,
      raw: { original_conversion_status: 'pending' },
    });
    expect(stored?.programme_cashback_held_at).toBeInstanceOf(Date);
  });

  it('H2: holds a new approved order from the authoritative pull the same way', async () => {
    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved' }),
      'involve',
    );

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
      raw: { original_conversion_status: 'approved' },
    });
  });

  it("H3: reads the flag once, on the programme's own Involve rows, and stores an unflagged order as sent even when a relinked card that wraps it is marked No", async () => {
    await service.upsertConversion(
      ktcRow({ offer_id: 4648, offer_name: 'Lazada TH' }),
    );

    expect(stored).toMatchObject({ conversion_status: 'pending' });
    expect(stored).not.toHaveProperty('programme_cashback_held_at');
    expect(offerExists).toHaveBeenCalledTimes(1);
    expect(offerExists).toHaveBeenCalledWith({
      offer_id: 4648,
      source: { $in: ['involve', null] },
      cashback_allowed: false,
    });
  });

  it('H4: counts a legacy row with no source as Involve (B2S 3337)', async () => {
    await service.upsertConversion(
      ktcRow({ offer_id: 3337, offer_name: 'B2S' }),
    );

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
  });

  it('H5 (PIN): never reaches back: an order stored before the flag is re-read as approved and stays payable, with no flag read', async () => {
    stored = {
      _id: 'row-1',
      conversion_id: 900031180,
      source: 'involve',
      offer_id: 1732,
      merchant_id: 1,
      aff_sub1: `user_id:${MEMBER}`,
      user_id: new Types.ObjectId(MEMBER),
      conversion_status: 'pending',
      raw: {},
      createdAt: new Date('2026-10-20T00:00:00.000Z'),
    };

    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved' }),
      'involve',
    );

    expect(stored).toMatchObject({ conversion_status: 'approved' });
    expect(offerExists).not.toHaveBeenCalled();
  });

  it('H6: keeps a held order held when the partner approves it later, even after the flag is removed, with no flag read', async () => {
    await build({ rows: [] });
    stored = heldRow();

    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved' }),
      'involve',
    );

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
      raw: { original_conversion_status: 'approved' },
      programme_cashback_held_at: HELD_AT,
    });
    expect(offerExists).not.toHaveBeenCalled();
  });

  it('H7: a partner rejection lands on a held order and keeps the hold time, so the write for a later approval is a hold again', async () => {
    stored = heldRow();

    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'rejected' }),
      'involve',
    );
    expect(stored).toMatchObject({
      conversion_status: 'rejected',
      programme_cashback_held_at: HELD_AT,
    });

    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved' }),
      'involve',
    );
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
      raw: { original_conversion_status: 'approved' },
    });
  });

  it("H8: a later write another guard holds keeps that guard's reason, and the next clean write is held for the flag again", async () => {
    stored = heldRow();

    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved', payout: 99999999 }),
      'involve',
    );
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'amount_out_of_range',
    });

    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved' }),
      'involve',
    );
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
  });

  it('H9: a new order with no mint is held for the flag, keeping the attribution hold as the original reason', async () => {
    await build({ mint: false });

    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved' }),
      'involve',
    );

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
      raw: {
        original_flag_reason: 'unmatched_attribution',
        original_conversion_status: 'approved',
      },
    });
  });

  it('H10: a new untagged order is held for the flag, so a claim-attach cannot pay it first', async () => {
    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved', aff_sub1: '' }),
      'involve',
    );

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
      raw: { original_flag_reason: 'unattributed_manual_link' },
    });
  });

  it('H11: a new rejected order lands as rejected but carries the hold time, so the write for a later approval is a hold', async () => {
    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'rejected' }),
      'involve',
    );
    expect(stored).toMatchObject({ conversion_status: 'rejected' });
    expect(stored?.programme_cashback_held_at).toBeInstanceOf(Date);

    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved' }),
      'involve',
    );
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
  });

  it('H12 (PIN): a reviewed release stands: a row with a release receipt is not held again', async () => {
    stored = heldRow({
      conversion_status: 'pending',
      flagged: false,
      hold_release: {
        at: new Date('2026-10-30T05:00:00.000Z'),
        by: 'ops-reviewer',
        reason: 'unmatched_attribution',
      },
    });

    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved' }),
      'involve',
    );

    expect(stored).toMatchObject({ conversion_status: 'approved' });
  });

  /*
   * #3118 (the #4715 review LOW 3): a write that keeps this hold never stores
   * a release receipt. After an off-then-on cycle a held order can carry a
   * postback-trust hold (here `predates_mint`, left by a backdated postback in
   * the off window) beside the hold time. The pull that confirms that hold
   * issues a receipt in the same write that keeps this hold; stored, it would
   * lift this hold at the next write with no programme review.
   */
  it('R1: after an off-then-on cycle, the pull that confirms another hold on a held order stores no receipt, so the next write is held again', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    stored = heldRow({ flag_reason: 'predates_mint' });

    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved' }),
      'involve',
    );

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
      programme_cashback_held_at: HELD_AT,
      // The forensic copy of the pull's confirmation stays on the kept hold.
      raw: {
        released_by: 'authoritative_pull',
        released_from_status: 'quarantined',
      },
    });
    expect(stored).not.toHaveProperty('hold_release');
    // The takeover overwrote flag_reason, so the line keeps the dropped
    // receipt's reason: the row's only record of the hold the pull confirmed.
    expect(warn).toHaveBeenCalledWith(
      'programme_cashback_hold_receipt_dropped source=involve conversion_id=900031180 reason=predates_mint',
    );

    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved' }),
      'involve',
    );

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
    expect(stored).not.toHaveProperty('hold_release');
    // Once, for the receipt the first write dropped: the second write carries
    // no receipt, so it must not log the line again.
    expect(
      warn.mock.calls.filter(([line]) =>
        String(line).startsWith('programme_cashback_hold_receipt_dropped'),
      ),
    ).toHaveLength(1);
  });

  it('R2: a pull rejection that confirms another hold on a held order lands with no receipt, so a later approval is held again', async () => {
    stored = heldRow({ flag_reason: 'predates_mint' });

    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'rejected' }),
      'involve',
    );
    expect(stored).toMatchObject({
      conversion_status: 'rejected',
      programme_cashback_held_at: HELD_AT,
    });
    expect(stored).not.toHaveProperty('hold_release');

    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved' }),
      'involve',
    );
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
  });

  it('R3: with the lifecycle wired, the kept hold reaches the lifecycle with no receipt', async () => {
    await build({ lifecycle: true });
    stored = heldRow({ flag_reason: 'predates_mint' });

    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved' }),
      'involve',
    );

    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
    const written = lifecycle.ingest.mock.calls[0][0] as Row;
    expect(written).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
    expect(written).not.toHaveProperty('hold_release');
  });

  it('R4 (PIN): with the switch on, the pull that confirms a hold on an order that never had the hold time still stores its receipt, as today', async () => {
    const neverHeld = heldRow({ flag_reason: 'predates_mint' });
    delete neverHeld.programme_cashback_held_at;
    stored = neverHeld;

    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved' }),
      'involve',
    );

    expect(stored).toMatchObject({
      conversion_status: 'approved',
      flagged: false,
      hold_release: { by: 'authoritative_pull', reason: 'predates_mint' },
    });
    expect(offerExists).not.toHaveBeenCalled();
  });

  it('R5 (PIN): with the switch off, the pull that confirms another hold on a held order stores its receipt and credits it, as today', async () => {
    delete process.env[SWITCH];
    stored = heldRow({ flag_reason: 'predates_mint' });

    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved' }),
      'involve',
    );

    expect(stored).toMatchObject({
      conversion_status: 'approved',
      hold_release: { by: 'authoritative_pull', reason: 'predates_mint' },
    });
    expect(offerExists).not.toHaveBeenCalled();
  });

  /*
   * #3118 (the #4796 review LOW 1; review-3118-low3 LOW 2): with the switch on,
   * a Release of another hold's reason on an order that carries the hold time
   * is refused, so a reason an off window left on it cannot end this hold
   * (R7). With the switch off the release is today's (R6).
   */
  it('R6 (PIN): with the switch off, a reviewed release of another hold on a held order writes its receipt, through the lifecycle and not the ingest write, as today', async () => {
    delete process.env[SWITCH];
    await build({ lifecycle: true });
    stored = heldRow({ flag_reason: 'predates_mint' });

    await expect(
      service.releaseQuarantinedAttribution('900031180', {
        reviewedBy: 'ops@gogocash.co',
      }),
    ).resolves.toMatchObject({ released: true, restored_status: 'pending' });

    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
    expect(lifecycle.ingest.mock.calls[0][0]).toMatchObject({
      conversion_status: 'pending',
      flagged: false,
      hold_release: { by: 'ops@gogocash.co', reason: 'predates_mint' },
    });
  });

  it('R7: with the switch on, a Release of another hold on an order that carries the hold time is refused, and nothing is written or recorded', async () => {
    await build({ lifecycle: true });
    stored = heldRow({ flag_reason: 'predates_mint' });

    await expect(
      service.releaseQuarantinedAttribution('900031180', {
        reviewedBy: 'ops@gogocash.co',
      }),
    ).resolves.toEqual({ released: false, reason: 'programme_hold' });

    expect(lifecycle.ingest).not.toHaveBeenCalled();
    // Not recorded on the row as a refusal: it lifts once the switch is off.
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
    expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('R8 (PIN): with the switch on, a Release of an order that never had the hold time still releases it, as today', async () => {
    await build({ lifecycle: true });
    const neverHeld = heldRow({ flag_reason: 'predates_mint' });
    delete neverHeld.programme_cashback_held_at;
    stored = neverHeld;

    await expect(
      service.releaseQuarantinedAttribution('900031180', {
        reviewedBy: 'ops@gogocash.co',
      }),
    ).resolves.toMatchObject({ released: true, restored_status: 'pending' });
    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
  });

  /*
   * #3118 (the #4803 review LOW 1): the Release guard is checked after every
   * refusal before the write, so the two refusals recorded on the row still
   * answer first and the Held screen stops offering a Release they refuse. R7
   * and R8 pass with the guard anywhere above them; R9 fails if it moves above
   * the original-status check, R10 if it moves above the integrity guard.
   */
  it('R9 (PIN): with the switch on, a Release of a held order whose original status is not releasable still answers original_status_not_releasable and records it, as today', async () => {
    await build({ lifecycle: true });
    stored = heldRow({
      flag_reason: 'predates_mint',
      raw: { original_conversion_status: 'rejected' },
    });

    await expect(
      service.releaseQuarantinedAttribution('900031180', {
        reviewedBy: 'ops@gogocash.co',
      }),
    ).resolves.toEqual({
      released: false,
      reason: 'original_status_not_releasable',
      restored_status: 'rejected',
    });

    expect(lifecycle.ingest).not.toHaveBeenCalled();
    expect(conversionModel.updateOne).toHaveBeenCalledTimes(1);
    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      { conversion_id: '900031180' },
      {
        $set: expect.objectContaining({
          'raw.release_refused_reason': 'original_status_not_releasable',
          'raw.release_refused_by': 'ops@gogocash.co',
        }),
      },
    );
  });

  it('R10 (PIN): with the switch on, a Release of a held order whose restore trips the integrity guard still answers integrity_hold and records it, as today', async () => {
    await build({ lifecycle: true });
    // Above MAX_CONVERSION_AMOUNT once restored, so the guard holds it again.
    stored = heldRow({ flag_reason: 'predates_mint', payout: 2_000_000_000 });

    await expect(
      service.releaseQuarantinedAttribution('900031180', {
        reviewedBy: 'ops@gogocash.co',
      }),
    ).resolves.toEqual({ released: false, reason: 'integrity_hold' });

    expect(lifecycle.ingest).not.toHaveBeenCalled();
    expect(conversionModel.updateOne).toHaveBeenCalledTimes(1);
    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      { conversion_id: '900031180' },
      {
        $set: expect.objectContaining({
          'raw.release_refused_reason': 'integrity_hold',
          'raw.release_refused_by': 'ops@gogocash.co',
        }),
      },
    );
  });

  it("H13: reads the order's own network: an AccessTrade order on a campaign marked No is held, an Involve order with the same id is not", async () => {
    await service.upsertFromAuthoritativePull(
      ktcRow({
        source: 'accesstrade',
        provider_conversion_id: 'AT-3118-1',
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
    expect(offerExists).toHaveBeenCalledWith({
      offer_id: 777,
      source: { $in: ['accesstrade'] },
      cashback_allowed: false,
    });

    stored = null;
    offerExists.mockClear();
    await service.upsertConversion(
      ktcRow({ offer_id: 777, offer_name: 'Involve 777' }),
    );
    expect(stored).toMatchObject({ conversion_status: 'pending' });
    expect(offerExists).toHaveBeenCalledWith({
      offer_id: 777,
      source: { $in: ['involve', null] },
      cashback_allowed: false,
    });
  });

  it('H14: an Involve postback for a new pending order on a flagged programme is held and sends no cashback-tracked notice', async () => {
    const outcome = await service.upsertFromPostback({
      conversion_id: '900031180',
      offer_id: '1732',
      status: 'pending',
      aff_sub: `user_id:${MEMBER}`,
      adv_sub2: 'KTC-3118-ORDER',
      currency: 'THB',
      sale_amount: '1000',
      payout: '30',
      datetime_conversion: '2026-10-30 10:00:00',
    });

    expect(outcome).toBe('upserted');
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
    expect(notifications.dispatch).not.toHaveBeenCalled();
  });

  it('H15: without the reader no new order is held, but a row already held stays held', async () => {
    await build({ reader: false });

    await service.upsertConversion(ktcRow());
    expect(stored).toMatchObject({ conversion_status: 'pending' });

    stored = heldRow();
    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved' }),
      'involve',
    );
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
  });

  it('H16 (PIN): release refuses this hold until the admin change makes it releasable', async () => {
    await build({ lifecycle: true });
    stored = heldRow();

    await expect(
      service.releaseQuarantinedAttribution('900031180', {
        reviewedBy: 'ops@gogocash.co',
      }),
    ).resolves.toEqual({ released: false, reason: 'wrong_flag_reason' });
    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });

  it('H17: logs the hold with its reason, network and partner id, never the member', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    await service.upsertConversion(ktcRow());

    expect(warn).toHaveBeenCalledWith(
      'programme_cashback_hold reason=programme_cashback_not_allowed source=involve conversion_id=900031180',
    );
  });

  it('H18: a feed cannot set the hold time', async () => {
    await service.upsertConversion(
      ktcRow({
        offer_id: 4648,
        offer_name: 'Lazada TH',
        programme_cashback_held_at: new Date('2020-01-01T00:00:00.000Z'),
      }),
    );

    expect(stored).toMatchObject({ conversion_status: 'pending' });
    expect(stored).not.toHaveProperty('programme_cashback_held_at');
  });

  it.each([undefined, '', '0', 'false', 'FALSE', 'TRUE', 'yes', ' 1', '1 '])(
    'H19 (PIN): with the switch %p, a new order on a programme marked No is credited as today, with no flag read and no hold time',
    async (value) => {
      if (value === undefined) delete process.env[SWITCH];
      else process.env[SWITCH] = value;

      await service.upsertConversion(ktcRow());

      expect(stored).toMatchObject({ conversion_status: 'pending' });
      expect(stored).not.toHaveProperty('programme_cashback_held_at');
      expect(offerExists).not.toHaveBeenCalled();
    },
  );

  it('H20: the literal true turns the hold on, as 1 does', async () => {
    process.env[SWITCH] = 'true';

    await service.upsertConversion(ktcRow());

    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
  });

  it('H21 (PIN): with the switch off, an order already held is credited by its next partner write, as today', async () => {
    delete process.env[SWITCH];
    stored = heldRow();

    await service.upsertFromAuthoritativePull(
      ktcRow({ conversion_status: 'approved' }),
      'involve',
    );

    expect(stored).toMatchObject({ conversion_status: 'approved' });
    expect(offerExists).not.toHaveBeenCalled();
  });

  it('H22 (PIN): every read of the stored row selects the hold time, so a held order keeps its hold', async () => {
    // The shared double ignores projections, so H6 and H15 pass even if the
    // select drops the hold time. Record what each read asks for instead, as
    // conversion-quarantine-release.spec.ts does for `hold_release`.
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
      ktcRow({ conversion_status: 'approved' }),
      'involve',
    );

    // The pull's trust step and the write-time read the hold decides from.
    const storedRowReads = projections.filter((fields) =>
      fields.split(/\s+/).includes('hold_release'),
    );
    expect(storedRowReads).toHaveLength(2);
    for (const fields of storedRowReads) {
      expect(fields.split(/\s+/)).toContain('programme_cashback_held_at');
    }
    expect(stored).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: REASON,
    });
  });
});
