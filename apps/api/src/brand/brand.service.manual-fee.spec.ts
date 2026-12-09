import { Types } from 'mongoose';

import { BrandService } from './brand.service';
import { MongoBrandReadAdapter } from './brand-read.mongo.adapter';
import { MongoBrandWriteAdapter } from './brand-write.mongo.adapter';
import { MongoBrandRoutesAdapter } from './brand-routes.mongo.adapter';
import { MongoBrandOpsAdapter } from './brand-ops.mongo.adapter';
import { openTransactionSession } from './testing/open-transaction-session';

/**
 * #4969 (BE-26 fee) on the brand writes that bring a partner's rate. Founder
 * decision A (1 Nov 2026): members get exactly the rate the admin types; a
 * partner resync never overwrites it, and ops are flagged when the partner's
 * new rate puts the typed rate above the member-rate limit (partner x
 * (1 - Fee Structure fee), cut to 2 decimals, never rounded).
 *
 * - The Impact CSV import's commission re-run is the one partner write that
 *   sets a member rate today (partner x (1 - fee)). With
 *   PROGRAM_MANUAL_FEE_ENABLED=1 it keeps a Manual program's typed rate and
 *   writes the partner rate only.
 * - An admin's Sync now writes the partner rate; on a Manual program it is
 *   flagged like a scheduled resync, so the next sync cannot miss it.
 */

const SWITCH = 'PROGRAM_MANUAL_FEE_ENABLED';
const TRACKING_LINK = 'https://oppoth.pxf.io/c/6999675/3845909/50849';
const ADMIN = { id: 'admin-7', label: 'ploy.k' };

function makeLeanQuery<T>(value: T) {
  return {
    lean: jest.fn().mockResolvedValue(value),
    session: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
  };
}

/** A query that is awaited after `.lean()`, as findOneAndUpdate is. */
function leanResult<T>(value: T) {
  return { lean: jest.fn().mockResolvedValue(value) };
}

function setup() {
  const brandModel = {
    create: jest.fn(),
    find: jest.fn(),
    findById: jest.fn(),
    findOne: jest.fn(),
    countDocuments: jest.fn(),
    findByIdAndUpdate: jest.fn(),
  };
  const offerModel = {
    create: jest.fn(),
    find: jest.fn(),
    distinct: jest.fn(),
    findOne: jest.fn(),
    findByIdAndUpdate: jest.fn(),
    findOneAndUpdate: jest.fn(),
    updateMany: jest.fn(),
    countDocuments: jest.fn().mockResolvedValue(0),
  };
  const adminActivity = {
    append: jest.fn().mockResolvedValue(undefined),
    appendRequired: jest.fn().mockResolvedValue(undefined),
  };
  const affiliateProviders = { providerFor: jest.fn() };
  // The bulk preview reads `findOne().select().lean()`; the Manual fee flag
  // reads `findOne().lean()`. Both see a 30% fee.
  const feeRateModel = {
    findOne: jest.fn(() => ({
      select: jest.fn(() => makeLeanQuery({ system: 30 })),
      lean: jest.fn().mockResolvedValue({ system: 30 }),
    })),
  };
  const categoryIntegrity = {
    withNormalWrite: jest.fn(({ enforced }) => enforced()),
    withIntegrityMutation: jest.fn((writer) =>
      writer(openTransactionSession({ id: 'session' })),
    ),
  };
  const brandTermsVersionModel = { create: jest.fn().mockResolvedValue([]) };
  // #6464 Part 8: one BrandRoute stand-in, for the service and the routes port.
  const brandRouteModel = {
    find: jest.fn().mockReturnValue(makeLeanQuery([])),
    findOneAndUpdate: jest.fn(),
  };
  const productImportModel = { findOneAndUpdate: jest.fn() };
  const brandGroupingModel = {
    find: jest.fn().mockReturnValue(makeLeanQuery([])),
  };
  const service = new BrandService(
    { createProductInSession: jest.fn() } as never,
    categoryIntegrity as never,
    { touchAttachInSession: jest.fn() } as never,
    { execute: jest.fn() } as never,
    adminActivity as never,
    affiliateProviders as never,
    { assertGoLiveAllowed: jest.fn().mockResolvedValue(undefined) } as never,
    undefined, // BrandCategoryResolver
    // #6464 Part 4: the guards read through the port, over the same models.
    new MongoBrandReadAdapter(
      brandModel as never,
      offerModel as never,
      feeRateModel as never,
      {} as never, // BrandRoute: no route read here
    ),
    // #6464 Part 5: the brand create and media writes, over the same model.
    new MongoBrandWriteAdapter(brandModel as never),
    // #6464 Part 8: the route write path, over the same models.
    new MongoBrandRoutesAdapter(
      brandRouteModel as never,
      brandModel as never,
      offerModel as never,
    ),
    new MongoBrandOpsAdapter(
      brandModel as never,
      offerModel as never,
      productImportModel as never,
      {} as never,
      feeRateModel as never,
      brandGroupingModel as never,
      brandTermsVersionModel as never,
    ),
  );
  return {
    service,
    brandModel,
    offerModel,
    adminActivity,
    affiliateProviders,
    feeRateModel,
    brandTermsVersionModel,
  };
}

function flags(adminActivity: { append: jest.Mock }) {
  return adminActivity.append.mock.calls
    .map(([entry]) => entry)
    .filter((entry) => entry.action === 'offer.member_rate.above_partner');
}

describe('BrandService and the Manual GoGoCash fee (#4969)', () => {
  const OLD = process.env[SWITCH];
  const OLD_INDEXES = process.env.BRAND_AFFILIATE_INDEXES_READY;
  beforeEach(() => {
    process.env.BRAND_AFFILIATE_INDEXES_READY = 'true';
  });
  afterEach(() => {
    if (OLD === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = OLD;
    if (OLD_INDEXES === undefined) {
      delete process.env.BRAND_AFFILIATE_INDEXES_READY;
    } else {
      process.env.BRAND_AFFILIATE_INDEXES_READY = OLD_INDEXES;
    }
  });

  describe('the Impact CSV commission re-run', () => {
    const brandId = new Types.ObjectId();
    const integrationId = new Types.ObjectId();

    /** The attached Impact program: typed 3.00% while the partner paid 5%. */
    function storedImpact(feeMode?: 'manual' | 'auto') {
      return {
        _id: integrationId,
        brand_id: brandId,
        source: 'impact',
        tracking_link: TRACKING_LINK,
        provider_external_id: '50849',
        offer_id: 50849,
        ...(feeMode ? { fee_mode: feeMode } : {}),
        commission_store: 3,
        commissions: [{ Commission: '5%' }],
      };
    }

    /** The partner now pays 4%: Auto members would get 2.80. */
    const CSV = {
      rows: [
        {
          brand_name: 'OPPO',
          campaign_id: 50849,
          tracking_link: TRACKING_LINK,
          commission_type: 'percent' as const,
          default_rate: 4,
        },
      ],
    };

    function given(stored: Record<string, unknown>) {
      const ctx = setup();
      ctx.brandModel.find.mockReturnValue(
        makeLeanQuery([
          { _id: brandId, brand_name: 'OPPO', default_country: 'Thailand' },
        ]),
      );
      ctx.offerModel.find.mockReturnValue(makeLeanQuery([stored]));
      return ctx;
    }

    describe('with PROGRAM_MANUAL_FEE_ENABLED=1', () => {
      beforeEach(() => {
        process.env[SWITCH] = '1';
      });

      it('previews the partner rate only on a Manual program, and says its member rate is kept', async () => {
        const { service, offerModel } = given(storedImpact('manual'));

        const preview = await service.previewBulkImpactAttach(CSV);

        // The read that matches the attached program carries its fee mode.
        const select = String(
          offerModel.find.mock.results[0].value.select.mock.calls[0][0],
        );
        expect(select.split(' ')).toContain('fee_mode');
        expect(preview.commission_update).toHaveLength(1);
        const row = preview.commission_update[0];
        expect(row.proposed_commissions).toEqual([{ Commission: '4%' }]);
        expect(row).not.toHaveProperty('proposed_commission_store');
        expect(row.member_rate_kept).toBe(true);
      });

      it('still previews the member rate on an Auto program', async () => {
        const { service } = given(storedImpact('auto'));

        const preview = await service.previewBulkImpactAttach(CSV);

        const row = preview.commission_update[0];
        expect(row.proposed_commission_store).toBe(2.8);
        expect(row).not.toHaveProperty('member_rate_kept');
      });

      it('writes the partner rate only on a Manual program, and flags the typed rate the new partner rate puts above the limit', async () => {
        const { service, offerModel, adminActivity } = given(
          storedImpact('manual'),
        );
        offerModel.findOneAndUpdate.mockReturnValue(
          leanResult(storedImpact('manual')),
        );

        const result = await service.commitBulkImpactAttach(CSV, ADMIN);

        expect(offerModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
        const [, update] = offerModel.findOneAndUpdate.mock.calls[0];
        expect(update).toEqual({
          $set: { commissions: [{ Commission: '4%' }] },
        });
        expect(result.errors).toEqual([]);
        expect(result.commission_updated).toEqual([
          expect.objectContaining({
            integration_id: String(integrationId),
            commissions: [{ Commission: '4%' }],
            member_rate_kept: true,
          }),
        ]);
        expect(result.commission_updated[0]).not.toHaveProperty(
          'commission_store',
        );
        expect(flags(adminActivity)).toEqual([
          expect.objectContaining({
            actor_type: 'admin',
            actor_id: 'admin-7',
            actor_label: 'ploy.k',
            entity_id: String(integrationId),
            metadata: expect.objectContaining({
              trigger: 'impact_bulk_csv',
              fee_mode: 'manual',
              brand_id: String(brandId),
              findings: [
                { field: 'commission_store', member: '3%', ceiling: '2.8%' },
              ],
            }),
          }),
        ]);
      });

      it('writes the member rate on an Auto program only while it is still not Manual', async () => {
        const { service, offerModel, adminActivity } = given(
          storedImpact('auto'),
        );
        offerModel.findOneAndUpdate.mockReturnValue(
          leanResult(storedImpact('auto')),
        );

        const result = await service.commitBulkImpactAttach(CSV, ADMIN);

        expect(offerModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
        const [filter, update] = offerModel.findOneAndUpdate.mock.calls[0];
        expect(filter).toEqual(
          expect.objectContaining({
            source: 'impact',
            fee_mode: { $ne: 'manual' },
          }),
        );
        expect(update).toEqual({
          $set: { commissions: [{ Commission: '4%' }], commission_store: 2.8 },
        });
        expect(result.commission_updated).toEqual([
          expect.objectContaining({ commission_store: 2.8 }),
        ]);
        expect(flags(adminActivity)).toEqual([]);
      });

      it('keeps the typed rate of a program set to Manual while the import runs', async () => {
        // The preview read it as Auto; by the write it is Manual, so the
        // pinned write matches nothing and the partner rate goes on alone.
        const { service, offerModel, adminActivity, brandTermsVersionModel } =
          given(storedImpact('auto'));
        offerModel.findOneAndUpdate
          .mockReturnValueOnce(leanResult(null))
          .mockReturnValueOnce(leanResult(storedImpact('manual')));

        const result = await service.commitBulkImpactAttach(CSV, ADMIN);

        expect(offerModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
        const [filter, update] = offerModel.findOneAndUpdate.mock.calls[1];
        expect(filter).toEqual(
          expect.objectContaining({ source: 'impact', fee_mode: 'manual' }),
        );
        expect(update).toEqual({
          $set: { commissions: [{ Commission: '4%' }] },
        });
        expect(result.errors).toEqual([]);
        expect(result.commission_updated).toEqual([
          expect.objectContaining({ member_rate_kept: true }),
        ]);
        expect(result.commission_updated[0]).not.toHaveProperty(
          'commission_store',
        );
        expect(flags(adminActivity)).toHaveLength(1);
        // Review round 1, finding 6 (mutants B and C): the record says what
        // the import wrote, not what it meant to write. The member rate did
        // not move, so there is no brand-terms version, and the integration
        // entry lists the partner rate alone.
        expect(brandTermsVersionModel.create).not.toHaveBeenCalled();
        expect(
          adminActivity.append.mock.calls
            .map(([entry]) => entry)
            .filter((entry) => entry.action === 'brand.integration.updated')
            .map((entry) => entry.metadata),
        ).toEqual([
          expect.objectContaining({
            fields: ['commissions'],
            source: 'impact_bulk_csv',
          }),
        ]);
      });

      // Review round 1, finding 6 (mutant K): the usual re-run is a CSV of
      // rates only, with no tracking link, matched to the attached program by
      // its campaign id. It keeps a Manual program's typed rate too.
      const RATES_ONLY_CSV = {
        rows: [
          {
            brand_name: 'OPPO',
            campaign_id: 50849,
            commission_type: 'percent' as const,
            default_rate: 4,
          },
        ],
      };

      it('previews the partner rate only on a Manual program a rates-only row matches by campaign id', async () => {
        const { service } = given(storedImpact('manual'));

        const preview = await service.previewBulkImpactAttach(RATES_ONLY_CSV);

        expect(preview.commission_update).toHaveLength(1);
        const row = preview.commission_update[0];
        expect(row.proposed_commissions).toEqual([{ Commission: '4%' }]);
        expect(row).not.toHaveProperty('proposed_commission_store');
        expect(row.member_rate_kept).toBe(true);
      });

      it('writes the partner rate only on a Manual program a rates-only row matches by campaign id', async () => {
        const { service, offerModel } = given(storedImpact('manual'));
        offerModel.findOneAndUpdate.mockReturnValue(
          leanResult(storedImpact('manual')),
        );

        const result = await service.commitBulkImpactAttach(
          RATES_ONLY_CSV,
          ADMIN,
        );

        expect(offerModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
        expect(offerModel.findOneAndUpdate.mock.calls[0][1]).toEqual({
          $set: { commissions: [{ Commission: '4%' }] },
        });
        expect(result.errors).toEqual([]);
        expect(result.commission_updated).toEqual([
          expect.objectContaining({ member_rate_kept: true }),
        ]);
        expect(result.commission_updated[0]).not.toHaveProperty(
          'commission_store',
        );
      });

      it('still reports a program that is gone as not found', async () => {
        const { service, offerModel } = given(storedImpact('auto'));
        offerModel.findOneAndUpdate.mockReturnValue(leanResult(null));

        const result = await service.commitBulkImpactAttach(CSV, ADMIN);

        expect(result.commission_updated).toEqual([]);
        expect(result.errors).toEqual([
          expect.objectContaining({
            reason: 'Impact integration not found for commission update.',
          }),
        ]);
      });
    });

    describe('with PROGRAM_MANUAL_FEE_ENABLED off', () => {
      it('writes the member rate on a Manual program exactly as before, and flags nothing', async () => {
        delete process.env[SWITCH];
        const { service, offerModel, adminActivity } = given(
          storedImpact('manual'),
        );
        offerModel.findOneAndUpdate.mockReturnValue(
          leanResult(storedImpact('manual')),
        );

        const preview = await service.previewBulkImpactAttach(CSV);
        expect(preview.commission_update[0].proposed_commission_store).toBe(
          2.8,
        );
        expect(preview.commission_update[0]).not.toHaveProperty(
          'member_rate_kept',
        );

        await service.commitBulkImpactAttach(CSV, ADMIN);

        const [filter, update] = offerModel.findOneAndUpdate.mock.calls[0];
        expect(filter).not.toHaveProperty('fee_mode');
        expect(update).toEqual({
          $set: { commissions: [{ Commission: '4%' }], commission_store: 2.8 },
        });
        expect(flags(adminActivity)).toEqual([]);
      });
    });
  });

  describe("an admin's Sync now", () => {
    const brandId = new Types.ObjectId();
    const integrationId = new Types.ObjectId();

    function integration(feeMode: 'manual' | 'auto') {
      return {
        _id: integrationId,
        brand_id: brandId,
        source: 'involve',
        offer_id: 4969,
        sync_mode: 'managed',
        fee_mode: feeMode,
        commission_store: 3,
        commissions: [{ Commission: '5%' }],
      };
    }

    function given(
      feeMode: 'manual' | 'auto',
      /** The program as the write finds it; by default, as the sync loaded it. */
      current: Record<string, unknown> = integration(feeMode),
    ) {
      const ctx = setup();
      const provider = {
        isEnabled: jest.fn(() => true),
        // The partner now pays 4%; a feed member rate would be dropped anyway.
        refreshOffer: jest.fn().mockResolvedValue({
          commissions: [{ Commission: '4%' }],
          commission_store: 2.8,
        }),
      };
      ctx.affiliateProviders.providerFor.mockReturnValue(provider);
      // The sync's own load, then (review round 1, finding 3) the flag's read
      // just before the write.
      ctx.offerModel.findOne
        .mockReturnValueOnce(makeLeanQuery(integration(feeMode)))
        .mockReturnValue(makeLeanQuery(current));
      ctx.offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        partner_availability: 'available',
        partner_last_sync_state: 'succeeded',
        partner_last_sync_error: null,
      });
      return ctx;
    }

    it('with the switch on, writes no member rate and flags the Manual program the new partner rate puts above the limit', async () => {
      process.env[SWITCH] = '1';
      const { service, offerModel, adminActivity } = given('manual');

      await expect(
        service.syncIntegration(String(brandId), String(integrationId), ADMIN),
      ).resolves.toEqual(
        expect.objectContaining({ partner_last_sync_state: 'succeeded' }),
      );

      const [, update] = offerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set).toEqual(
        expect.objectContaining({ commissions: [{ Commission: '4%' }] }),
      );
      expect(update.$set).not.toHaveProperty('commission_store');
      expect(flags(adminActivity)).toEqual([
        expect.objectContaining({
          actor_type: 'admin',
          actor_id: 'admin-7',
          entity_id: String(integrationId),
          metadata: expect.objectContaining({
            trigger: 'partner_sync',
            fee_mode: 'manual',
            findings: [
              { field: 'commission_store', member: '3%', ceiling: '2.8%' },
            ],
          }),
        }),
      ]);
    });

    it('with the switch on, flags nothing on an Auto program', async () => {
      process.env[SWITCH] = '1';
      const { service, adminActivity } = given('auto');

      await service.syncIntegration(
        String(brandId),
        String(integrationId),
        ADMIN,
      );

      expect(flags(adminActivity)).toEqual([]);
    });

    // Review round 1, finding 3: Sync now loads the program, then waits on
    // the partner. A scheduled sync or a second click may save the same
    // partner rate meanwhile, so the write is judged against the program as
    // it is just before the write, read by the write's own filter.
    it('with the switch on, does not flag again a partner rate saved while it waited on the partner', async () => {
      process.env[SWITCH] = '1';
      const { service, offerModel, adminActivity } = given('manual', {
        ...integration('manual'),
        commissions: [{ Commission: '4%' }],
      });

      await service.syncIntegration(
        String(brandId),
        String(integrationId),
        ADMIN,
      );

      expect(offerModel.findOne).toHaveBeenLastCalledWith({
        _id: integrationId,
        brand_id: brandId,
        sync_mode: 'managed',
      });
      expect(offerModel.findOne.mock.invocationCallOrder[1]).toBeLessThan(
        offerModel.findOneAndUpdate.mock.invocationCallOrder[0],
      );
      expect(flags(adminActivity)).toEqual([]);
    });

    it('with the switch on, flags a program set to Manual while it waited on the partner', async () => {
      process.env[SWITCH] = '1';
      const { service, adminActivity } = given('auto', integration('manual'));

      await service.syncIntegration(
        String(brandId),
        String(integrationId),
        ADMIN,
      );

      expect(flags(adminActivity)).toEqual([
        expect.objectContaining({ entity_id: String(integrationId) }),
      ]);
    });

    it('with the switch off, reads no fee, no program before the write, and flags nothing', async () => {
      delete process.env[SWITCH];
      const { service, offerModel, adminActivity, feeRateModel } =
        given('manual');

      await service.syncIntegration(
        String(brandId),
        String(integrationId),
        ADMIN,
      );

      expect(feeRateModel.findOne).not.toHaveBeenCalled();
      expect(offerModel.findOne).toHaveBeenCalledTimes(1);
      expect(flags(adminActivity)).toEqual([]);
    });
  });
});
