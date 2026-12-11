import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  TRANSACTION_PORT_PROVIDER,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { CountriesService } from 'src/countries/countries.service';
import { Brand } from 'src/brand/schemas/brand.schema';
import { Coupon } from 'src/offer/schemas/coupon.schema';
import { Offer } from 'src/offer/schemas/offer.schema';

import { FlashSaleAdminService } from './flash-sale-admin.service';
import { FLASH_SALE_PORT_PROVIDER } from './flash-sale.mongo.adapter';
import { FlashSaleService } from './flash-sale.service';
import { FlashSaleCampaignRecord } from './schemas/flash-sale-campaign.schema';
import { FlashSaleMarketLock } from './schemas/flash-sale-market-lock.schema';
import type { FlashSaleCampaignDto } from './dto/flash-sale-campaign.dto';

const NOW = new Date('2026-10-01T05:00:00.000Z');
const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
const CAMPAIGN_ID = new Types.ObjectId('65a000000000000000000001');
const OTHER_ID = new Types.ObjectId('65a000000000000000000002');
const SHOPEE = new Types.ObjectId('64b000000000000000000001');
const AGODA = new Types.ObjectId('64b000000000000000000003');
const COUPON_A = new Types.ObjectId('64c000000000000000000001');

const COUNTRY_TEAM: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const SEA_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['VN', 'PH'],
};

function query(result: unknown) {
  const q: Record<string, unknown> = {};
  for (const method of ['select', 'sort', 'limit', 'session', 'lean']) {
    q[method] = jest.fn(() => q);
  }
  q.exec = jest.fn(async () => result);
  return q;
}

function input(
  overrides: Partial<FlashSaleCampaignDto> = {},
): FlashSaleCampaignDto {
  return {
    market: 'th',
    title: '  11.11 Flash Sale  ',
    subtitle: '  Top deals, 3 hours only  ',
    // 18:00-21:00 Bangkok, sent with the market offset the admin editor labels.
    startsAt: '2026-10-01T18:00:00+07:00',
    endsAt: '2026-10-01T21:00:00+07:00',
    enabled: true,
    items: [
      { kind: 'coupon', refId: COUPON_A.toHexString().toUpperCase() },
      { kind: 'offer', refId: AGODA.toHexString() },
    ],
    ...overrides,
  } as FlashSaleCampaignDto;
}

function storedCampaign(overrides: Record<string, unknown> = {}) {
  return {
    _id: CAMPAIGN_ID,
    market: 'TH',
    title: '11.11 Flash Sale',
    subtitle: 'Top deals, 3 hours only',
    starts_at: new Date('2026-10-01T11:00:00.000Z'),
    ends_at: new Date('2026-10-01T14:00:00.000Z'),
    enabled: true,
    items: [
      { kind: 'coupon', ref_id: COUPON_A, position: 0 },
      { kind: 'offer', ref_id: AGODA, position: 1 },
    ],
    created_by: 'admin-0',
    updated_by: 'admin-0',
    createdAt: new Date('2026-09-30T00:00:00.000Z'),
    updatedAt: new Date('2026-09-30T00:00:00.000Z'),
    ...overrides,
  };
}

describe('FlashSaleAdminService', () => {
  it('saves appearance, preserves omitted updates and explicitly resets to null', async () => {
    const service = await build();
    stubHappyRefs();
    campaignModel.findOne.mockImplementation(() => query(null));
    let row = storedCampaign();
    campaignModel.create.mockImplementation(async ([value]) => {
      row = { ...row, ...value };
      return [{ toObject: () => row }];
    });
    campaignModel.findById.mockImplementation(() => query(row));
    campaignModel.findOneAndUpdate.mockImplementation((_filter, update) => {
      row = { ...row, ...update.$set };
      return query(row);
    });
    const created = await service.create(
      input({ appearance: { preset: 'blue' } }),
      ACTOR,
      HQ_ACCESS,
      NOW,
    );
    expect(created.appearance).toEqual({ preset: 'blue' });
    const updated = await service.update(
      created.id,
      input(),
      ACTOR,
      HQ_ACCESS,
      NOW,
    );
    expect(updated.appearance).toEqual({ preset: 'blue' });
    const reset = await service.update(
      created.id,
      input({ appearance: null }),
      ACTOR,
      HQ_ACCESS,
      NOW,
    );
    expect(reset.appearance).toBeNull();
  });

  it('rejects unreadable custom appearance before writing', async () => {
    const service = await build();
    stubHappyRefs();
    stubCreate();
    campaignModel.findOne.mockImplementation(() => query(null));
    const palette = {
      background: '#FFFFFF',
      text: '#CCCCCC',
      accent: '#000000',
    };
    await expect(
      service.create(
        input({
          appearance: { preset: 'custom', light: palette, dark: palette },
        }),
        ACTOR,
        HQ_ACCESS,
        NOW,
      ),
    ).rejects.toThrow('4.5:1');
    expect(campaignModel.create).not.toHaveBeenCalled();
  });
  const campaignModel = {
    find: jest.fn(),
    findOne: jest.fn(),
    findById: jest.fn(),
    create: jest.fn(),
    findOneAndUpdate: jest.fn(),
    deleteOne: jest.fn(),
  };
  const couponModel = { find: jest.fn() };
  const offerModel = { find: jest.fn() };
  const lockModel = { updateOne: jest.fn() };
  const session = {
    withTransaction: jest.fn(async (fn: () => Promise<unknown>) => fn()),
    endSession: jest.fn(async () => undefined),
  };
  const connection = { startSession: jest.fn(async () => session) };
  const appendRequired = jest.fn(async () => undefined);
  let recordedSessions: unknown[] = [];
  const assertRegistered = jest.fn();
  const invalidate = jest.fn();

  async function build(): Promise<FlashSaleAdminService> {
    const moduleRef = await Test.createTestingModule({
      providers: [
        FlashSaleAdminService,
        FLASH_SALE_PORT_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
        {
          provide: getModelToken(FlashSaleCampaignRecord.name),
          useValue: campaignModel,
        },
        { provide: getModelToken(Coupon.name), useValue: couponModel },
        { provide: getModelToken(Offer.name), useValue: offerModel },
        { provide: getModelToken(Brand.name), useValue: { find: jest.fn() } },
        {
          provide: getModelToken(FlashSaleMarketLock.name),
          useValue: lockModel,
        },
        { provide: getConnectionToken(), useValue: connection },
        {
          provide: AdminActivityService,
          useValue: { appendRequiredInTx: appendRequired },
        },
        { provide: CountriesService, useValue: { assertRegistered } },
        { provide: FlashSaleService, useValue: { invalidate } },
      ],
    }).compile();
    return moduleRef.get(FlashSaleAdminService);
  }

  /** A brand row whose shop page resolves (not manual, mint ids mapped). */
  function shopRow(
    id: Types.ObjectId,
    overrides: Record<string, unknown> = {},
  ) {
    return {
      _id: id,
      source: 'involve',
      offer_id: 101,
      merchant_id: 202,
      ...overrides,
    };
  }

  /** Both refs exist, are brand-linked and sell in the market; no overlap. */
  function stubHappyRefs() {
    couponModel.find.mockReturnValue(
      query([{ _id: COUPON_A, offer_id: SHOPEE }]),
    );
    offerModel.find.mockReturnValue(query([shopRow(SHOPEE), shopRow(AGODA)]));
    campaignModel.findOne.mockReturnValue(query(null));
  }

  function stubCreate() {
    campaignModel.create.mockImplementation(
      async ([doc]: [Record<string, unknown>]) => [
        {
          toObject: () => ({
            ...doc,
            _id: CAMPAIGN_ID,
            createdAt: NOW,
            updatedAt: NOW,
          }),
        },
      ],
    );
  }

  /** The `{ session }` option each lock write carried, in call order. */
  function lockCalls() {
    return lockModel.updateOne.mock.calls as unknown as [
      Record<string, unknown>,
      Record<string, unknown>,
      Record<string, unknown>,
    ][];
  }

  beforeEach(() => {
    jest.clearAllMocks();
    recordedSessions = [];
    appendRequired.mockImplementation(
      async (_entry?: unknown, tx?: unknown) => {
        if (tx && typeof tx === 'object' && 'kind' in tx) {
          recordedSessions.push(mongoSessionOf(tx as never));
        }
      },
    );
    lockModel.updateOne.mockImplementation(() => query({ acknowledged: true }));
    assertRegistered.mockImplementation(async (value: string) => {
      const code = value.trim().toUpperCase();
      if (!['TH', 'VN', 'PH'].includes(code)) {
        throw new BadRequestException(`Unknown country ${code}.`);
      }
      return code;
    });
  });

  describe('create', () => {
    it('stores a normalised campaign and its audit row in one transaction', async () => {
      const service = await build();
      stubHappyRefs();
      stubCreate();

      const result = await service.create(input(), ACTOR, HQ_ACCESS, NOW);

      expect(campaignModel.create).toHaveBeenCalledWith(
        [
          {
            market: 'TH',
            title: '11.11 Flash Sale',
            subtitle: 'Top deals, 3 hours only',
            starts_at: new Date('2026-10-01T11:00:00.000Z'),
            ends_at: new Date('2026-10-01T14:00:00.000Z'),
            enabled: true,
            items: [
              { kind: 'coupon', ref_id: COUPON_A, position: 0 },
              { kind: 'offer', ref_id: AGODA, position: 1 },
            ],
            created_by: 'admin-1',
            updated_by: 'admin-1',
          },
        ],
        { session },
      );
      expect(appendRequired).toHaveBeenCalledWith(
        {
          actor_type: 'admin',
          actor_id: 'admin-1',
          actor_label: 'ops@gogocash.co',
          action: 'flash_sale.created',
          entity_type: 'flash_sale_campaign',
          entity_id: CAMPAIGN_ID.toHexString(),
          summary: 'Created Flash Sale "11.11 Flash Sale" for TH',
          metadata: {
            market: 'TH',
            scope_kind: 'hq',
            starts_at: '2026-10-01T11:00:00.000Z',
            ends_at: '2026-10-01T14:00:00.000Z',
            enabled: true,
            item_count: 2,
          },
        },
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(recordedSessions).toEqual([session]);
      expect(session.endSession).toHaveBeenCalled();
      expect(invalidate).toHaveBeenCalledWith('TH');
      expect(result).toEqual({
        id: CAMPAIGN_ID.toHexString(),
        market: 'TH',
        title: '11.11 Flash Sale',
        subtitle: 'Top deals, 3 hours only',
        startsAt: '2026-10-01T11:00:00.000Z',
        endsAt: '2026-10-01T14:00:00.000Z',
        enabled: true,
        items: [
          { kind: 'coupon', refId: COUPON_A.toHexString() },
          { kind: 'offer', refId: AGODA.toHexString() },
        ],
        createdAt: NOW.toISOString(),
        updatedAt: NOW.toISOString(),
      });
    });

    it('stores a blank subtitle as null', async () => {
      const service = await build();
      stubHappyRefs();
      stubCreate();
      await service.create(input({ subtitle: '   ' }), ACTOR, HQ_ACCESS, NOW);
      expect(campaignModel.create.mock.calls[0][0][0].subtitle).toBeNull();
      await service.create(input({ subtitle: null }), ACTOR, HQ_ACCESS, NOW);
      expect(campaignModel.create.mock.calls[1][0][0].subtitle).toBeNull();
    });

    it('rejects an unregistered market', async () => {
      const service = await build();
      await expect(
        service.create(input({ market: 'TW' }), ACTOR, HQ_ACCESS, NOW),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(campaignModel.create).not.toHaveBeenCalled();
    });

    it.each([
      ['a blank title', { title: '    ' }, 'title'],
      ['a title over 40 characters', { title: 'x'.repeat(41) }, '40'],
      ['a subtitle over 60 characters', { subtitle: 'y'.repeat(61) }, '60'],
      [
        'a start without an offset',
        { startsAt: '2026-10-01T18:00:00' },
        'startsAt',
      ],
      ['an impossible end date', { endsAt: '2026-02-30T18:00:00Z' }, 'endsAt'],
      [
        'a window under 1 hour',
        { endsAt: '2026-10-01T18:59:59+07:00' },
        '1 hour',
      ],
      [
        'a window over 48 hours',
        { endsAt: '2026-10-03T18:00:01+07:00' },
        '48 hours',
      ],
      [
        'an end before the start',
        { endsAt: '2026-10-01T17:00:00+07:00' },
        '1 hour',
      ],
      ['no items', { items: [] }, 'at least 1'],
      [
        'a repeated item (ids compared case-insensitively)',
        {
          items: [
            { kind: 'offer', refId: AGODA.toHexString() },
            { kind: 'offer', refId: AGODA.toHexString().toUpperCase() },
          ],
        },
        'once',
      ],
    ])('rejects %s with a readable 400', async (_label, overrides, message) => {
      const service = await build();
      stubHappyRefs();
      const attempt = service.create(
        input(overrides as Partial<FlashSaleCampaignDto>),
        ACTOR,
        HQ_ACCESS,
        NOW,
      );
      await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
      await expect(attempt).rejects.toThrow(message);
      expect(campaignModel.create).not.toHaveBeenCalled();
    });

    it('accepts exactly 1 hour and exactly 48 hours', async () => {
      const service = await build();
      stubHappyRefs();
      stubCreate();
      await service.create(
        input({ endsAt: '2026-10-01T19:00:00+07:00' }),
        ACTOR,
        HQ_ACCESS,
        NOW,
      );
      await service.create(
        input({ endsAt: '2026-10-03T18:00:00+07:00' }),
        ACTOR,
        HQ_ACCESS,
        NOW,
      );
      expect(campaignModel.create).toHaveBeenCalledTimes(2);
    });

    it('rejects an enabled campaign that has already ended', async () => {
      const service = await build();
      stubHappyRefs();
      await expect(
        service.create(
          input({
            startsAt: '2026-09-30T08:00:00Z',
            endsAt: '2026-10-01T05:00:00Z',
          }),
          ACTOR,
          HQ_ACCESS,
          NOW,
        ),
      ).rejects.toThrow('must end in the future');
    });

    it('allows a disabled campaign in the past (an archive edit)', async () => {
      const service = await build();
      stubHappyRefs();
      stubCreate();
      await service.create(
        input({
          enabled: false,
          startsAt: '2026-09-30T08:00:00Z',
          endsAt: '2026-10-01T05:00:00Z',
        }),
        ACTOR,
        HQ_ACCESS,
        NOW,
      );
      expect(campaignModel.create).toHaveBeenCalled();
    });

    describe('brand-linked refs', () => {
      it('checks coupons are live rows and brands sell in the market', async () => {
        const service = await build();
        stubHappyRefs();
        stubCreate();
        await service.create(input(), ACTOR, HQ_ACCESS, NOW);

        expect(couponModel.find).toHaveBeenCalledWith({
          _id: { $in: [COUPON_A] },
          archived_at: { $exists: false },
        });
        const [offerFilter] = offerModel.find.mock.calls[0];
        expect(offerFilter._id.$in.map(String).sort()).toEqual(
          [SHOPEE, AGODA].map(String).sort(),
        );
        expect(offerFilter.$and).toEqual([
          {
            $or: [
              { is_global: true },
              { countries_iso: { $in: ['TH', 'INTERNATIONAL', 'GLOBAL'] } },
            ],
          },
        ]);
      });

      it('rejects a missing or archived coupon', async () => {
        const service = await build();
        stubHappyRefs();
        couponModel.find.mockReturnValue(query([]));
        await expect(
          service.create(input(), ACTOR, HQ_ACCESS, NOW),
        ).rejects.toThrow(`Coupon ${COUPON_A.toHexString()} was not found`);
      });

      it('rejects a coupon that is not linked to a brand', async () => {
        const service = await build();
        stubHappyRefs();
        couponModel.find.mockReturnValue(query([{ _id: COUPON_A }]));
        await expect(
          service.create(input(), ACTOR, HQ_ACCESS, NOW),
        ).rejects.toThrow('is not linked to a brand');
      });

      it('rejects a coupon whose brand does not sell in the market', async () => {
        const service = await build();
        stubHappyRefs();
        offerModel.find.mockReturnValue(query([{ _id: AGODA }]));
        await expect(
          service.create(input(), ACTOR, HQ_ACCESS, NOW),
        ).rejects.toThrow(
          `Coupon ${COUPON_A.toHexString()} belongs to a brand that is not available in TH`,
        );
      });

      // The public read drops a brand whose shop page would 404 (a manual
      // row, or unmapped mint ids), so a campaign built on one would save,
      // read as enabled in admin, and show members nothing. Refuse it at save.
      it.each([
        ['a manual brand', { source: 'manual' }],
        ['a brand with no mint offer id', { offer_id: undefined }],
        ['a brand with a zero merchant id', { merchant_id: 0 }],
        ['a brand with a string offer id', { offer_id: '101' }],
      ])(
        'rejects %s picked directly: it has no shop page',
        async (_label, gate) => {
          const service = await build();
          stubHappyRefs();
          offerModel.find.mockReturnValue(
            query([shopRow(SHOPEE), shopRow(AGODA, gate)]),
          );
          await expect(
            service.create(input(), ACTOR, HQ_ACCESS, NOW),
          ).rejects.toThrow(
            `Brand ${AGODA.toHexString()} has no shop page in the app, so it cannot be in a Flash Sale.`,
          );
          expect(campaignModel.create).not.toHaveBeenCalled();
        },
      );

      it('rejects a coupon whose brand has no shop page', async () => {
        const service = await build();
        stubHappyRefs();
        offerModel.find.mockReturnValue(
          query([shopRow(SHOPEE, { source: 'manual' }), shopRow(AGODA)]),
        );
        await expect(
          service.create(input(), ACTOR, HQ_ACCESS, NOW),
        ).rejects.toThrow(
          `Coupon ${COUPON_A.toHexString()} belongs to a brand with no shop page in the app, so it cannot be in a Flash Sale.`,
        );
        expect(campaignModel.create).not.toHaveBeenCalled();
      });

      it('reads the shop-page gate fields with the market check', async () => {
        const service = await build();
        stubHappyRefs();
        stubCreate();
        await service.create(input(), ACTOR, HQ_ACCESS, NOW);
        const select = offerModel.find.mock.results[0].value
          .select as jest.Mock;
        expect(select).toHaveBeenCalledWith('_id source offer_id merchant_id');
      });

      it('rejects a brand that does not sell in the market', async () => {
        const service = await build();
        stubHappyRefs();
        offerModel.find.mockReturnValue(query([{ _id: SHOPEE }]));
        await expect(
          service.create(input(), ACTOR, HQ_ACCESS, NOW),
        ).rejects.toThrow(
          `Brand ${AGODA.toHexString()} was not found or is not available in TH`,
        );
      });
    });

    describe('one live campaign per market', () => {
      it('rejects an overlapping enabled campaign with 409', async () => {
        const service = await build();
        stubHappyRefs();
        const overlap = query({
          _id: OTHER_ID,
          title: 'Payday',
          starts_at: new Date('2026-10-01T12:00:00.000Z'),
          ends_at: new Date('2026-10-01T16:00:00.000Z'),
        });
        campaignModel.findOne.mockReturnValue(overlap);

        const attempt = service.create(input(), ACTOR, HQ_ACCESS, NOW);

        await expect(attempt).rejects.toBeInstanceOf(ConflictException);
        await expect(attempt).rejects.toThrow('"Payday"');
        expect(campaignModel.create).not.toHaveBeenCalled();
        expect(appendRequired).not.toHaveBeenCalled();
      });

      it('uses half-open windows, so back-to-back campaigns do not overlap', async () => {
        const service = await build();
        stubHappyRefs();
        stubCreate();
        await service.create(input(), ACTOR, HQ_ACCESS, NOW);

        expect(campaignModel.findOne).toHaveBeenCalledWith({
          market: 'TH',
          enabled: true,
          starts_at: { $lt: new Date('2026-10-01T14:00:00.000Z') },
          ends_at: { $gt: new Date('2026-10-01T11:00:00.000Z') },
        });
      });

      it('skips the overlap check for a disabled campaign', async () => {
        const service = await build();
        stubHappyRefs();
        stubCreate();
        await service.create(input({ enabled: false }), ACTOR, HQ_ACCESS, NOW);
        expect(campaignModel.findOne).not.toHaveBeenCalled();
        expect(lockModel.updateOne).not.toHaveBeenCalled();
        expect(campaignModel.create).toHaveBeenCalled();
      });

      it('serialises enabled saves per market: bumps the market lock in the transaction before the overlap read', async () => {
        const service = await build();
        stubHappyRefs();
        stubCreate();

        await service.create(input(), ACTOR, HQ_ACCESS, NOW);

        const calls = lockCalls();
        // Provisioned outside the transaction, so the in-transaction write is
        // always an update that concurrent savers conflict on (and retry).
        expect(calls[0]).toEqual([
          { _id: 'TH' },
          { $setOnInsert: { rev: 0 } },
          { upsert: true },
        ]);
        expect(calls[1]).toEqual([
          { _id: 'TH' },
          { $inc: { rev: 1 } },
          { session, upsert: true },
        ]);
        expect(lockModel.updateOne.mock.invocationCallOrder[0]).toBeLessThan(
          connection.startSession.mock.invocationCallOrder[0],
        );
        expect(lockModel.updateOne.mock.invocationCallOrder[1]).toBeLessThan(
          campaignModel.findOne.mock.invocationCallOrder[0],
        );
      });

      it('lets a concurrent save that lost the lock retry into a 409 instead of committing an overlap', async () => {
        const service = await build();
        stubHappyRefs();
        stubCreate();
        // First attempt: another admin's save holds the lock row, so the bump
        // conflicts. The retry then sees that admin's committed campaign.
        const conflict = Object.assign(new Error('WriteConflict'), {
          errorLabels: ['TransientTransactionError'],
        });
        lockModel.updateOne
          .mockImplementationOnce(() => query({ acknowledged: true }))
          .mockImplementationOnce(() => ({
            exec: async () => {
              throw conflict;
            },
          }));
        campaignModel.findOne.mockReturnValue(
          query({
            _id: OTHER_ID,
            title: 'Payday',
            starts_at: new Date('2026-10-01T12:00:00.000Z'),
            ends_at: new Date('2026-10-01T16:00:00.000Z'),
          }),
        );
        session.withTransaction.mockImplementationOnce(
          async (fn: () => Promise<unknown>) => {
            try {
              return await fn();
            } catch (error) {
              if (error === conflict) return fn();
              throw error;
            }
          },
        );

        await expect(
          service.create(input(), ACTOR, HQ_ACCESS, NOW),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(campaignModel.create).not.toHaveBeenCalled();
        expect(appendRequired).not.toHaveBeenCalled();
      });
    });

    describe('admin geo scope', () => {
      it('refuses a country team (banner surfaces are HQ/region writes)', async () => {
        const service = await build();
        stubHappyRefs();
        await expect(
          service.create(input({ market: 'VN' }), ACTOR, COUNTRY_TEAM, NOW),
        ).rejects.toBeInstanceOf(ForbiddenException);
      });

      it('refuses a region lead outside their markets', async () => {
        const service = await build();
        stubHappyRefs();
        await expect(
          service.create(input({ market: 'TH' }), ACTOR, SEA_REGION, NOW),
        ).rejects.toBeInstanceOf(ForbiddenException);
      });

      it('lets a region lead write inside their markets and records the geo metadata', async () => {
        const service = await build();
        stubHappyRefs();
        stubCreate();
        await service.create(input({ market: 'VN' }), ACTOR, SEA_REGION, NOW);
        const [activity] = appendRequired.mock.calls[0] as unknown as [
          { metadata: Record<string, unknown> },
        ];
        expect(activity.metadata).toMatchObject({
          market: 'VN',
          scope_kind: 'region',
        });
      });
    });
  });

  describe('update', () => {
    function stubExisting(doc: unknown) {
      campaignModel.findById.mockReturnValue(query(doc));
    }

    it('replaces the campaign, keeps created_by, and audits the previous window', async () => {
      const service = await build();
      stubExisting(storedCampaign());
      stubHappyRefs();
      campaignModel.findOneAndUpdate.mockReturnValue(
        query(storedCampaign({ title: 'Renamed', updated_by: 'admin-1' })),
      );

      const result = await service.update(
        CAMPAIGN_ID.toHexString(),
        input({ title: 'Renamed' }),
        ACTOR,
        HQ_ACCESS,
        NOW,
      );

      const [filter, update, options] =
        campaignModel.findOneAndUpdate.mock.calls[0];
      // Bound to the market the scope check read, inside the transaction.
      expect(filter).toEqual({ _id: CAMPAIGN_ID, market: 'TH' });
      expect(update.$set).toMatchObject({
        market: 'TH',
        title: 'Renamed',
        updated_by: 'admin-1',
      });
      expect(update.$set).not.toHaveProperty('created_by');
      expect(options).toMatchObject({ session, returnDocument: 'after' });
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'flash_sale.updated',
          entity_id: CAMPAIGN_ID.toHexString(),
          summary: 'Updated Flash Sale "Renamed" for TH',
          metadata: expect.objectContaining({
            market: 'TH',
            previous: {
              market: 'TH',
              starts_at: '2026-10-01T11:00:00.000Z',
              ends_at: '2026-10-01T14:00:00.000Z',
              enabled: true,
              item_count: 2,
            },
          }),
        }),
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(recordedSessions).toEqual([session]);
      expect(result.title).toBe('Renamed');
      expect(invalidate).toHaveBeenCalledWith('TH');
    });

    it('reads the campaign it checks scope on inside the write transaction', async () => {
      const service = await build();
      const existing = query(storedCampaign());
      campaignModel.findById.mockReturnValue(existing);
      stubHappyRefs();
      campaignModel.findOneAndUpdate.mockReturnValue(query(storedCampaign()));

      await service.update(
        CAMPAIGN_ID.toHexString(),
        input(),
        ACTOR,
        HQ_ACCESS,
        NOW,
      );

      expect(existing.session).toHaveBeenCalledWith(session);
      expect(
        campaignModel.findById.mock.invocationCallOrder[0],
      ).toBeGreaterThan(connection.startSession.mock.invocationCallOrder[0]);
    });

    it('404s without auditing when the campaign changed market or vanished before the write', async () => {
      const service = await build();
      stubExisting(storedCampaign({ market: 'VN' }));
      stubHappyRefs();
      campaignModel.findOneAndUpdate.mockReturnValue(query(null));

      await expect(
        service.update(
          CAMPAIGN_ID.toHexString(),
          input({ market: 'VN' }),
          ACTOR,
          SEA_REGION,
          NOW,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(campaignModel.findOneAndUpdate.mock.calls[0][0]).toEqual({
        _id: CAMPAIGN_ID,
        market: 'VN',
      });
      expect(appendRequired).not.toHaveBeenCalled();
      expect(invalidate).not.toHaveBeenCalled();
    });

    it('excludes itself from the overlap check', async () => {
      const service = await build();
      stubExisting(storedCampaign());
      stubHappyRefs();
      campaignModel.findOneAndUpdate.mockReturnValue(query(storedCampaign()));
      await service.update(
        CAMPAIGN_ID.toHexString(),
        input(),
        ACTOR,
        HQ_ACCESS,
        NOW,
      );
      expect(campaignModel.findOne.mock.calls[0][0]._id).toEqual({
        $ne: CAMPAIGN_ID,
      });
    });

    it('invalidates both markets when a campaign moves', async () => {
      const service = await build();
      stubExisting(storedCampaign({ market: 'VN' }));
      stubHappyRefs();
      campaignModel.findOneAndUpdate.mockReturnValue(query(storedCampaign()));
      await service.update(
        CAMPAIGN_ID.toHexString(),
        input({ market: 'TH' }),
        ACTOR,
        HQ_ACCESS,
        NOW,
      );
      expect(invalidate).toHaveBeenCalledWith('VN');
      expect(invalidate).toHaveBeenCalledWith('TH');
    });

    it('refuses to move a campaign out of a region lead scope', async () => {
      const service = await build();
      stubExisting(storedCampaign({ market: 'TH' }));
      stubHappyRefs();
      await expect(
        service.update(
          CAMPAIGN_ID.toHexString(),
          input({ market: 'VN' }),
          ACTOR,
          SEA_REGION,
          NOW,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('404s for an unknown campaign and 400s for a malformed id', async () => {
      const service = await build();
      stubExisting(null);
      stubHappyRefs();
      await expect(
        service.update(OTHER_ID.toHexString(), input(), ACTOR, HQ_ACCESS, NOW),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.update('123', input(), ACTOR, HQ_ACCESS, NOW),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('remove', () => {
    it('deletes and audits a snapshot of what was removed', async () => {
      const service = await build();
      campaignModel.findById.mockReturnValue(query(storedCampaign()));
      campaignModel.deleteOne.mockReturnValue(query({ deletedCount: 1 }));

      const result = await service.remove(
        CAMPAIGN_ID.toHexString(),
        ACTOR,
        HQ_ACCESS,
      );

      expect(campaignModel.deleteOne).toHaveBeenCalledWith(
        { _id: CAMPAIGN_ID, market: 'TH' },
        { session },
      );
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'flash_sale.deleted',
          entity_type: 'flash_sale_campaign',
          entity_id: CAMPAIGN_ID.toHexString(),
          summary: 'Deleted Flash Sale "11.11 Flash Sale" for TH',
          metadata: expect.objectContaining({
            market: 'TH',
            starts_at: '2026-10-01T11:00:00.000Z',
            ends_at: '2026-10-01T14:00:00.000Z',
            enabled: true,
            item_count: 2,
          }),
        }),
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(recordedSessions).toEqual([session]);
      expect(result).toEqual({ id: CAMPAIGN_ID.toHexString(), deleted: true });
      expect(invalidate).toHaveBeenCalledWith('TH');
    });

    it('reads the campaign inside the transaction and 404s without auditing when it moved or vanished first', async () => {
      const service = await build();
      const existing = query(storedCampaign());
      campaignModel.findById.mockReturnValue(existing);
      campaignModel.deleteOne.mockReturnValue(query({ deletedCount: 0 }));

      await expect(
        service.remove(CAMPAIGN_ID.toHexString(), ACTOR, HQ_ACCESS),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(existing.session).toHaveBeenCalledWith(session);
      expect(appendRequired).not.toHaveBeenCalled();
      expect(invalidate).not.toHaveBeenCalled();
    });

    it('404s for an unknown campaign', async () => {
      const service = await build();
      campaignModel.findById.mockReturnValue(query(null));
      await expect(
        service.remove(OTHER_ID.toHexString(), ACTOR, HQ_ACCESS),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(appendRequired).not.toHaveBeenCalled();
    });

    it('refuses a region lead outside the campaign market', async () => {
      const service = await build();
      campaignModel.findById.mockReturnValue(query(storedCampaign()));
      await expect(
        service.remove(CAMPAIGN_ID.toHexString(), ACTOR, SEA_REGION),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(campaignModel.deleteOne).not.toHaveBeenCalled();
    });
  });

  describe('list', () => {
    it('lists every market newest window first for HQ', async () => {
      const service = await build();
      const q = query([storedCampaign()]);
      campaignModel.find.mockReturnValue(q);

      const result = await service.list(undefined, HQ_ACCESS);

      expect(campaignModel.find).toHaveBeenCalledWith({});
      expect(q.sort).toHaveBeenCalledWith({ starts_at: -1, _id: -1 });
      expect(q.limit).toHaveBeenCalledWith(200);
      expect(result.campaigns).toHaveLength(1);
      expect(result.campaigns[0]).toMatchObject({
        id: CAMPAIGN_ID.toHexString(),
        market: 'TH',
        startsAt: '2026-10-01T11:00:00.000Z',
      });
    });

    it('filters by one market', async () => {
      const service = await build();
      campaignModel.find.mockReturnValue(query([]));
      await service.list(' vn ', HQ_ACCESS);
      expect(campaignModel.find).toHaveBeenCalledWith({ market: 'VN' });
    });

    it('rejects a malformed market filter', async () => {
      const service = await build();
      await expect(service.list('Vietnam', HQ_ACCESS)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('limits a scoped admin to their markets', async () => {
      const service = await build();
      campaignModel.find.mockReturnValue(query([]));
      await service.list(undefined, SEA_REGION);
      expect(campaignModel.find).toHaveBeenCalledWith({
        market: { $in: ['VN', 'PH'] },
      });
    });

    it('returns nothing for a market outside the admin scope', async () => {
      const service = await build();
      const result = await service.list('TH', SEA_REGION);
      expect(result).toEqual({ campaigns: [] });
      expect(campaignModel.find).not.toHaveBeenCalled();
    });
  });
});
