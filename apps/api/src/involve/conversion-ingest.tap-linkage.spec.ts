import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoTrackingTapDropCountAdapter } from 'src/tracking-tap/tracking-tap-drop-count.mongo.adapter';
import { MongoTrackingTapAdapter } from 'src/tracking-tap/tracking-tap.mongo.adapter';
import { TrackingTapService } from 'src/tracking-tap/tracking-tap.service';
import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';

// #3107 D36: a test that pins the earlier postback rule sets the brake off
// itself; every other test runs with the guard on, as production does.
afterEach(() => {
  delete process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED;
});

/*
 * #3109 — the tap ID comes back from the partner in `aff_sub3` (`t_<id>`). It
 * is a tracing ID only: ingest copies the tap facts onto the order and keeps
 * the tap by the order's status, and nothing else about the order changes.
 * `aff_sub2` stays the only activation receipt.
 */

const USER_HEX = '68bf99fed9667685c1637607';
const OTHER_USER_HEX = '68bf99fed9667685c1637608';
const ACTIVATION_HEX = '507f1f77bcf86cd799439014';
const TAP_HEX = '507f1f77bcf86cd799439099';
const DAY_MS = 24 * 60 * 60 * 1000;
const TAP_AT = new Date('2026-10-01T03:00:00.000Z');

type Row = Record<string, unknown>;

function chain(row: unknown) {
  const query = {
    select: () => query,
    sort: () => query,
    maxTimeMS: () => query,
    lean: () => Promise.resolve(row),
  };
  return query;
}

function tapRow(overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(TAP_HEX),
    occurred_at: TAP_AT,
    flow: 'involve_create_affiliate',
    partner: 'involve',
    result: 'success',
    user_id: new Types.ObjectId(USER_HEX),
    client_platform: 'ios',
    client_version: '1.0.12',
    ...overrides,
  };
}

function build(
  opts: {
    tap?: Row | null;
    persisted?: Row | null;
    activation?: Row | null;
    lifecycle?: { ingest: jest.Mock };
    taps?: 'real' | 'none' | Record<string, jest.Mock>;
  } = {},
) {
  const captured: Row[] = [];
  const conversionModel = {
    findOne: jest.fn(() => chain(opts.persisted ?? null)),
    findOneAndUpdate: jest.fn((_filter: unknown, doc: Row) => {
      captured.push(doc);
      return { exec: () => Promise.resolve(doc) };
    }),
    updateOne: jest.fn(() => Promise.resolve({ acknowledged: true })),
  };
  // A regular Involve offer: no manual-offer binding for this programme.
  const offerModel = {
    findOne: (filter: Row) => ({
      select: () => ({
        lean: () =>
          Promise.resolve(
            filter.source === 'manual' ? null : { merchant_id: 77 },
          ),
      }),
    }),
  };
  // The member's mint, made before the purchase (SEC-9 trusts the postback).
  const deeplinkModel = {
    exists: jest.fn(() => Promise.resolve({ _id: 'mint-1' })),
    findOne: jest.fn(() =>
      chain({ createdAt: new Date('2026-09-01T00:00:00.000Z') }),
    ),
  };
  const userModel = {
    findById: jest.fn(() => ({ lean: () => ({ exec: async () => null }) })),
  };
  const activationEventModel = {
    findOne: jest.fn(() => ({
      lean: () => Promise.resolve(opts.activation ?? null),
    })),
  };
  const tapUpdates: Row[][] = [];
  const tapModel = {
    findById: jest.fn(() =>
      chain(opts.tap === undefined ? tapRow() : opts.tap),
    ),
    findOne: jest.fn(() => chain(null)),
    updateOne: jest.fn((filter: Row, update: Row) => {
      tapUpdates.push([filter, update]);
      return Promise.resolve({ matchedCount: 1 });
    }),
    create: jest.fn(),
  };
  const taps =
    opts.taps === 'none'
      ? undefined
      : opts.taps && opts.taps !== 'real'
        ? opts.taps
        : new TrackingTapService(
            new MongoTrackingTapAdapter(tapModel as never, offerModel as never),
            new MongoTrackingTapDropCountAdapter(tapModel as never),
          );
  const service = new ConversionIngestService(
    conversionModel as never,
    offerModel as never,
    new MongoConversionIngestAdapter(
      offerModel as never,
      deeplinkModel as never,
      conversionModel as never,
      activationEventModel as never,
      undefined as never,
      userModel as never,
    ),
    userModel as never,
    opts.lifecycle as never,
    undefined,
    undefined,
    activationEventModel as never,
    undefined,
    undefined,
    taps as never,
  );
  return { service, captured, tapModel, tapUpdates, activationEventModel };
}

const postback = (overrides: Record<string, string> = {}) => ({
  conversion_id: '9300',
  offer_id: '1',
  status: 'pending',
  aff_sub: `user_id:${USER_HEX}`,
  payout: '50',
  sale_amount: '500',
  datetime_conversion: '2026-10-01 10:30:00',
  ...overrides,
});

const TAP_FIELDS = [
  'tap_id',
  'tap_occurred_at',
  'tap_partner',
  'tap_flow',
  'tap_client_platform',
  'tap_client_version',
];

/** The written order without the tap slot and the tap snapshot. */
function withoutTap(row: Row): Row {
  const copy = { ...row };
  delete copy.aff_sub3;
  delete copy.raw;
  for (const field of TAP_FIELDS) delete copy[field];
  return copy;
}

describe('ConversionIngestService tap ID slot (#3109)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('copies the tap facts of the same member onto the order', async () => {
    const { service, captured, tapModel } = build();

    await service.upsertFromPostback(postback({ aff_sub3: `t_${TAP_HEX}` }));

    expect(tapModel.findById).toHaveBeenCalledWith(TAP_HEX);
    expect(captured[0]).toMatchObject({
      aff_sub3: `t_${TAP_HEX}`,
      tap_occurred_at: TAP_AT,
      tap_partner: 'involve',
      tap_flow: 'involve_create_affiliate',
      tap_client_platform: 'ios',
      tap_client_version: '1.0.12',
    });
    expect(String(captured[0].tap_id)).toBe(TAP_HEX);
  });

  it('a tap ID changes nothing else about the order: same member, status, hold and attribution', async () => {
    const plain = build();
    await plain.service.upsertFromPostback(postback());
    const tapped = build();
    await tapped.service.upsertFromPostback(
      postback({ aff_sub3: `t_${TAP_HEX}` }),
    );

    expect(withoutTap(tapped.captured[0])).toEqual(
      withoutTap(plain.captured[0]),
    );
    expect(String(tapped.captured[0].user_id)).toBe(USER_HEX);
  });

  it('is never read as an activation receipt: t_<activation id> in aff_sub3 does not hold or attribute the order', async () => {
    const activation = {
      _id: new Types.ObjectId(ACTIVATION_HEX),
      user_id: USER_HEX,
      merchant_id: 'shopee-th',
    };
    const plain = build({ activation, tap: null });
    await plain.service.upsertFromPostback(postback());
    for (const slot of [`t_${ACTIVATION_HEX}`, ACTIVATION_HEX]) {
      const { service, captured, activationEventModel } = build({
        activation,
        tap: null,
      });

      await service.upsertFromPostback(postback({ aff_sub3: slot }));

      expect(activationEventModel.findOne).not.toHaveBeenCalled();
      expect(captured[0].flag_reason).not.toBe('activation_receipt_unresolved');
      expect(captured[0].attribution_source).toBeUndefined();
      expect(captured[0].activation_event_id).toBeUndefined();
      expect(withoutTap(captured[0])).toEqual(withoutTap(plain.captured[0]));
    }
  });

  it('a bare 24-hex aff_sub3 is not a tap ID: no tap read, no tap fields', async () => {
    const { service, captured, tapModel } = build();

    await service.upsertFromPostback(postback({ aff_sub3: TAP_HEX }));

    expect(tapModel.findById).not.toHaveBeenCalled();
    for (const field of TAP_FIELDS)
      expect(captured[0]).not.toHaveProperty(field);
  });

  it('keeps aff_sub2 as the receipt when both slots are present', async () => {
    // #3107 D36: pins the earlier postback rule, which the brake restores.
    process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
    const { service, captured, activationEventModel } = build({
      activation: {
        _id: new Types.ObjectId(ACTIVATION_HEX),
        user_id: USER_HEX,
        merchant_id: 'shopee-th',
      },
      persisted: { conversion_status: 'pending' },
    });

    await service.upsertFromPostback(
      postback({
        status: 'paid',
        aff_sub2: ACTIVATION_HEX,
        aff_sub3: `t_${TAP_HEX}`,
      }),
    );

    // Only the receipt in aff_sub2 is ever looked up as an activation.
    expect(activationEventModel.findOne).toHaveBeenCalled();
    for (const [filter] of activationEventModel.findOne.mock
      .calls as unknown as [{ _id?: unknown }][]) {
      expect(String(filter._id)).toBe(ACTIVATION_HEX);
    }
    expect(captured[0]).toMatchObject({
      conversion_status: 'approved',
      attribution_source: 'gototrack',
    });
    expect(String(captured[0].activation_event_id)).toBe(ACTIVATION_HEX);
    expect(String(captured[0].tap_id)).toBe(TAP_HEX);
  });

  it("links nothing when the tap is another member's", async () => {
    const plain = build();
    await plain.service.upsertFromPostback(postback());
    const { service, captured, tapUpdates } = build({
      tap: tapRow({ user_id: new Types.ObjectId(OTHER_USER_HEX) }),
    });

    await service.upsertFromPostback(postback({ aff_sub3: `t_${TAP_HEX}` }));

    for (const field of TAP_FIELDS)
      expect(captured[0]).not.toHaveProperty(field);
    expect(withoutTap(captured[0])).toEqual(withoutTap(plain.captured[0]));
    expect(tapUpdates).toEqual([]);
  });

  it('a feed cannot set the tap snapshot itself', async () => {
    const { service, captured } = build();

    await service.upsertConversion({
      conversion_id: 9301,
      offer_id: 1,
      aff_sub1: `user_id:${USER_HEX}`,
      conversion_status: 'pending',
      tap_id: new Types.ObjectId(),
      tap_partner: 'forged',
      tap_flow: 'forged',
    });

    for (const field of TAP_FIELDS)
      expect(captured[0]).not.toHaveProperty(field);
  });

  it('a tap read that fails ingests the order exactly as without a tap ID', async () => {
    const plain = build();
    await plain.service.upsertFromPostback(postback());
    const { service, captured, tapModel } = build();
    tapModel.findById.mockImplementation(() => {
      throw new Error('mongo down');
    });

    await service.upsertFromPostback(postback({ aff_sub3: `t_${TAP_HEX}` }));

    expect(withoutTap(captured[0])).toEqual(withoutTap(plain.captured[0]));
  });

  describe('tap retention by the stored order status', () => {
    it('a Pending order keeps the tap: the no-order deadline is removed', async () => {
      const { service, tapUpdates } = build();

      await service.upsertFromPostback(postback({ aff_sub3: `t_${TAP_HEX}` }));

      expect(tapUpdates).toHaveLength(1);
      const [filter, update] = tapUpdates[0];
      expect(String(filter._id)).toBe(TAP_HEX);
      expect(update).toMatchObject({
        $set: {
          retention_orders: [
            {
              key: 'involve:default:9300',
              state: 'open',
              at: expect.any(Date),
            },
          ],
        },
        $unset: { expires_at: 1 },
      });
    });

    it('a held (quarantined) order keeps the tap like a Pending one', async () => {
      // A 24-hex aff_sub2 with no activation is held as an unresolved receipt.
      const { service, captured, tapUpdates } = build();

      await service.upsertFromPostback(
        postback({
          status: 'paid',
          aff_sub2: ACTIVATION_HEX,
          aff_sub3: `t_${TAP_HEX}`,
        }),
      );

      expect(captured[0]).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'activation_receipt_unresolved',
      });
      expect(tapUpdates[0][1]).toMatchObject({ $unset: { expires_at: 1 } });
    });

    it('a Confirmed order sets the tap to expire 30 days later', async () => {
      // #3107 D36: pins the earlier postback rule, which the brake restores.
      process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
      const { service, captured, tapUpdates } = build({
        persisted: { conversion_status: 'pending' },
      });
      const before = Date.now();

      await service.upsertFromPostback(
        postback({ status: 'paid', aff_sub3: `t_${TAP_HEX}` }),
      );

      expect(captured[0].conversion_status).toBe('approved');
      const update = tapUpdates[0][1] as {
        $set: { expires_at: Date };
        $unset?: unknown;
      };
      expect(update.$unset).toBeUndefined();
      const expires = update.$set.expires_at.getTime();
      expect(expires).toBeGreaterThanOrEqual(before + 30 * DAY_MS);
      expect(expires).toBeLessThanOrEqual(Date.now() + 30 * DAY_MS);
    });

    it('a notice the lifecycle did not apply says nothing about the stored status', async () => {
      const recordOrderState = jest.fn().mockResolvedValue(undefined);
      const linkConversion = jest.fn().mockResolvedValue({
        tap_id: new Types.ObjectId(TAP_HEX),
        tap_occurred_at: TAP_AT,
        tap_partner: 'involve',
        tap_flow: 'involve_create_affiliate',
      });
      for (const outcome of ['ignored_regression', 'stale', 'quarantined']) {
        recordOrderState.mockClear();
        const { service } = build({
          lifecycle: {
            ingest: jest.fn().mockResolvedValue({ outcome }),
          },
          taps: { linkConversion, recordOrderState },
        });

        await service.upsertConversion({
          conversion_id: 9302,
          offer_id: 1,
          aff_sub1: `user_id:${USER_HEX}`,
          aff_sub3: `t_${TAP_HEX}`,
          conversion_status: 'approved',
        });

        expect(recordOrderState).toHaveBeenCalledWith(
          new Types.ObjectId(TAP_HEX),
          'involve:default:9302',
          null,
        );
      }
    });

    it('an applied lifecycle write passes the status it stored', async () => {
      const recordOrderState = jest.fn().mockResolvedValue(undefined);
      const { service } = build({
        lifecycle: {
          ingest: jest
            .fn()
            .mockResolvedValue({ outcome: 'applied', to_status: 'rejected' }),
        },
        taps: {
          linkConversion: jest.fn().mockResolvedValue({
            tap_id: new Types.ObjectId(TAP_HEX),
            tap_occurred_at: TAP_AT,
            tap_partner: 'involve',
            tap_flow: 'involve_create_affiliate',
          }),
          recordOrderState,
        },
      });

      await service.upsertConversion({
        conversion_id: 9303,
        offer_id: 1,
        aff_sub1: `user_id:${USER_HEX}`,
        aff_sub3: `t_${TAP_HEX}`,
        conversion_status: 'rejected',
      });

      expect(recordOrderState).toHaveBeenCalledWith(
        new Types.ObjectId(TAP_HEX),
        'involve:default:9303',
        'rejected',
      );
    });

    it('an order with no tap ID never touches the tap log', async () => {
      const { service, tapModel, tapUpdates } = build();

      await service.upsertFromPostback(postback());

      expect(tapModel.findById).not.toHaveBeenCalled();
      expect(tapUpdates).toEqual([]);
    });
  });

  it('works unchanged when the tap service is not wired', async () => {
    const plain = build({ taps: 'none' });
    await plain.service.upsertFromPostback(
      postback({ aff_sub3: `t_${TAP_HEX}` }),
    );
    for (const field of TAP_FIELDS) {
      expect(plain.captured[0]).not.toHaveProperty(field);
    }
    expect(plain.captured[0].aff_sub3).toBe(`t_${TAP_HEX}`);
  });
});
