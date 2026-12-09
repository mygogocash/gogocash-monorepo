import { Types } from 'mongoose';

import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';

import type { BrandOpsPort } from './brand-ops.port';
import type { BrandSwitchedOff } from './schemas/brand.schema';

function idOf(doc: unknown): unknown {
  return (doc as { _id?: unknown } | null | undefined)?._id;
}

export interface BrandOpsContractHarness {
  port(): BrandOpsPort;
  portWithoutTerms?(): BrandOpsPort;
  transactions(): TransactionPort;
  reset(): Promise<void>;
  seedBrand(row: Record<string, unknown>): Promise<void>;
  seedOffer(row: Record<string, unknown>): Promise<void>;
  seedFeeRate(row: Record<string, unknown>): Promise<void>;
  seedCatalogProduct(row: Record<string, unknown>): Promise<void>;
  seedGrouping(row: Record<string, unknown>): Promise<void>;
  readBrands(): Promise<Array<Record<string, unknown>>>;
  readOffers(): Promise<Array<Record<string, unknown>>>;
  readBrandTermsVersions(): Promise<Array<Record<string, unknown>>>;
  readProductImports(): Promise<Array<Record<string, unknown>>>;
  isDuplicateError?(error: unknown): boolean;
  isValidationError?(error: unknown): boolean;
}

export function describeBrandOpsPortContract(
  label: string,
  createHarness: () => BrandOpsContractHarness,
): void {
  describe(`${label} — BrandOpsPort contract`, () => {
    const originalManualFeeFlag = process.env.PROGRAM_MANUAL_FEE_ENABLED;

    afterEach(() => {
      if (originalManualFeeFlag === undefined) {
        delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
      } else {
        process.env.PROGRAM_MANUAL_FEE_ENABLED = originalManualFeeFlag;
      }
    });

    beforeEach(async () => {
      delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
      await createHarness().reset();
    });

    describe('manual fee flag helpers & brand terms history', () => {
      it('skips reads while PROGRAM_MANUAL_FEE_ENABLED is off and reads fee_rates.system + managed offer when enabled', async () => {
        const harness = createHarness();
        const port = harness.port();
        const brandId = new Types.ObjectId();
        const managedId = new Types.ObjectId();
        const manualId = new Types.ObjectId();

        await harness.seedBrand({
          _id: brandId,
          brand_name: 'Flagged Brand',
          brand_slug: 'flagged-brand',
        });
        await harness.seedFeeRate({
          _id: new Types.ObjectId(),
          system: 22.5,
        });
        await harness.seedOffer({
          _id: managedId,
          brand_id: brandId,
          source: 'involve',
          offer_id: 7001,
          sync_mode: 'managed',
          fee_mode: 'manual',
          commission_store: 12.5,
          countries_iso: ['TH', 'SG'],
          countries: 'TH,SG',
        });
        await harness.seedOffer({
          _id: manualId,
          brand_id: brandId,
          source: 'manual',
          offer_id: 7002,
          sync_mode: 'manual',
          fee_mode: 'manual',
          commission_store: 9.0,
        });

        await expect(port.readManualFeeFlagPercent()).resolves.toBeUndefined();
        await expect(
          port.readManualFeeFlagBeforeForIntegration(brandId, managedId, 22.5),
        ).resolves.toMatchObject({
          _id: managedId,
          brand_id: brandId,
          fee_mode: 'manual',
          commission_store: 12.5,
          countries_iso: ['TH', 'SG'],
        });

        process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
        await expect(port.readManualFeeFlagPercent()).resolves.toBe(22.5);
        await expect(
          port.readManualFeeFlagBeforeForIntegration(
            brandId,
            managedId,
            undefined,
          ),
        ).resolves.toBeNull();
        await expect(
          port.readManualFeeFlagBeforeForIntegration(brandId, manualId, 22.5),
        ).resolves.toBeNull();
        await expect(
          port.readManualFeeFlagBeforeForIntegration(
            new Types.ObjectId(),
            managedId,
            22.5,
          ),
        ).resolves.toBeNull();
      });

      it('creates brand_terms_versions records when terms history is enabled', async () => {
        const harness = createHarness();
        const port = harness.port();
        expect(port.hasBrandTermsHistory()).toBe(true);

        const offerRef = new Types.ObjectId();
        const feeRateId = new Types.ObjectId();
        const effectiveFrom = new Date('2026-12-01T10:15:30.250Z');

        await port.createBrandTermsVersion({
          scope: 'offer',
          effective_from: effectiveFrom,
          before: { max_cap: 100 },
          after: { max_cap: 250 },
          actor_id: 'admin-42',
          actor_label: 'Admin Ops',
          actor_role: 'super_admin',
          fee_rate_id: feeRateId,
          offer_ref: offerRef,
          offer_source: 'involve',
          offer_id: 8899,
        });

        const rows = await harness.readBrandTermsVersions();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          scope: 'offer',
          before: { max_cap: 100 },
          after: { max_cap: 250 },
          actor_id: 'admin-42',
          offer_source: 'involve',
          offer_id: 8899,
        });
        expect((rows[0].effective_from as Date).toISOString()).toBe(
          effectiveFrom.toISOString(),
        );

        const noTermsPort = harness.portWithoutTerms?.();
        if (noTermsPort) {
          expect(noTermsPort.hasBrandTermsHistory()).toBe(false);
          await noTermsPort.createBrandTermsVersion({
            scope: 'offer',
            effective_from: effectiveFrom,
          });
          await expect(harness.readBrandTermsVersions()).resolves.toHaveLength(
            1,
          );
        }
      });
    });

    describe('integrations & unlinked candidates', () => {
      it('finds brand integration and updates managed integration sync outcome', async () => {
        const harness = createHarness();
        const port = harness.port();
        const brandId = new Types.ObjectId();
        const otherBrandId = new Types.ObjectId();
        const managedId = new Types.ObjectId();
        const manualId = new Types.ObjectId();

        await harness.seedOffer({
          _id: managedId,
          brand_id: brandId,
          source: 'involve',
          offer_id: 4100,
          sync_mode: 'managed',
          partner_availability: 'unknown',
          commission_store: 5.5,
        });
        await harness.seedOffer({
          _id: manualId,
          brand_id: brandId,
          source: 'manual',
          offer_id: 4101,
          sync_mode: 'manual',
        });

        const found = await port.findIntegrationOfBrand(brandId, managedId);
        expect(idOf(found)).toEqual(managedId);
        await expect(
          port.findIntegrationOfBrand(otherBrandId, managedId),
        ).resolves.toBeNull();

        const syncedAt = new Date('2026-12-05T14:20:00.125Z');
        const updated = await port.updateManagedIntegrationSyncOutcome(
          brandId,
          managedId,
          {
            commission_store: 8.75,
            partner_availability: 'available',
            partner_last_synced_at: syncedAt,
            partner_last_sync_state: 'succeeded',
            partner_last_sync_error: null,
          },
        );
        expect(updated).not.toBeNull();
        expect(updated?.commission_store).toBe(8.75);
        expect(updated?.partner_availability).toBe('available');
        expect((updated!.partner_last_synced_at as Date).toISOString()).toBe(
          syncedAt.toISOString(),
        );
        expect(updated?.partner_last_sync_error).toBeNull();

        await expect(
          port.updateManagedIntegrationSyncOutcome(brandId, manualId, {
            partner_last_sync_state: 'failed',
          }),
        ).resolves.toBeNull();
      });

      it('queries unlinked integration candidates with source filter, LIKE-safe search, numeric IDs, and sort order', async () => {
        const harness = createHarness();
        const port = harness.port();
        const linkedBrand = new Types.ObjectId();

        const idB = new Types.ObjectId('660000000000000000000002');
        const idNullDisplay = new Types.ObjectId('660000000000000000000001');
        const idMatchPct = new Types.ObjectId('660000000000000000000003');
        const idLinked = new Types.ObjectId('660000000000000000000004');
        const idManual = new Types.ObjectId('660000000000000000000005');
        const idUnavailable = new Types.ObjectId('660000000000000000000006');
        const idApproved = new Types.ObjectId('660000000000000000000007');

        await harness.seedOffer({
          _id: idB,
          source: 'involve',
          offer_id: 9001,
          merchant_id: 5001,
          sync_mode: 'managed',
          status: 'pending_review',
          partner_availability: 'available',
          partner_display_name: 'Beta Shop',
          offer_name: 'Beta Offer',
          commission_store: 6.25,
          countries: 'TH',
        });
        await harness.seedOffer({
          _id: idNullDisplay,
          source: 'impact',
          offer_id: 9002,
          merchant_id: 5002,
          sync_mode: 'managed',
          status: 'pending_review',
          partner_availability: 'unknown',
          offer_name: 'Alpha Offer',
          provider_external_id: 'ext_9002',
        });
        await harness.seedOffer({
          _id: idMatchPct,
          source: 'optimise',
          offer_id: 9003,
          merchant_id: 5003,
          sync_mode: 'managed',
          status: 'pending_review',
          partner_availability: 'available',
          partner_display_name: '100% Real_Deal',
          offer_name: 'Deal',
        });
        // Excluded rows: linked, manual, unavailable, approved
        await harness.seedOffer({
          _id: idLinked,
          brand_id: linkedBrand,
          source: 'involve',
          offer_id: 9004,
          sync_mode: 'managed',
          status: 'pending_review',
          partner_availability: 'available',
          partner_display_name: 'Linked Shop',
        });
        await harness.seedOffer({
          _id: idManual,
          source: 'manual',
          offer_id: 9005,
          sync_mode: 'manual',
          status: 'pending_review',
        });
        await harness.seedOffer({
          _id: idUnavailable,
          source: 'accesstrade',
          offer_id: 9006,
          sync_mode: 'managed',
          status: 'pending_review',
          partner_availability: 'unavailable',
        });
        await harness.seedOffer({
          _id: idApproved,
          source: 'involve',
          offer_id: 9007,
          sync_mode: 'managed',
          status: 'approved',
          partner_availability: 'available',
        });

        const all = await port.findUnlinkedIntegrationCandidates({});
        expect(all.map((r) => String(r._id))).toEqual([
          String(idNullDisplay),
          String(idMatchPct),
          String(idB),
        ]);
        expect(all[2].commission_store).toBe(6.25);

        const impactOnly = await port.findUnlinkedIntegrationCandidates({
          source: 'impact',
        });
        expect(impactOnly.map((r) => String(r._id))).toEqual([
          String(idNullDisplay),
        ]);

        // Special SQL LIKE characters must be treated literally.
        const pctMatches = await port.findUnlinkedIntegrationCandidates({
          search: '100% Real_',
        });
        expect(pctMatches.map((r) => String(r._id))).toEqual([
          String(idMatchPct),
        ]);

        // Numeric offer_id & non-integer numeric strings do not error.
        const byOfferId = await port.findUnlinkedIntegrationCandidates({
          search: '9001',
        });
        expect(byOfferId.map((r) => String(r._id))).toEqual([String(idB)]);

        const byFloat = await port.findUnlinkedIntegrationCandidates({
          search: '12.5',
        });
        expect(byFloat).toEqual([]);
      });
    });

    describe('affiliate product imports', () => {
      it('stages, lists, rejects, and approves product imports with brand-owned catalog checks', async () => {
        const harness = createHarness();
        const port = harness.port();
        const brandId = new Types.ObjectId();
        const otherBrandId = new Types.ObjectId();
        const integrationId = new Types.ObjectId();
        const catalogProductId = new Types.ObjectId();
        const otherCatalogProductId = new Types.ObjectId();

        await harness.seedCatalogProduct({
          _id: catalogProductId,
          brand_id: brandId,
          title: 'Shirt',
          slug: 'shirt-1',
          default_sku: 'SKU-1',
          price_amount: 199.95,
          currency: 'THB',
        });
        await harness.seedCatalogProduct({
          _id: otherCatalogProductId,
          brand_id: otherBrandId,
          title: 'Other Shirt',
          slug: 'shirt-2',
          default_sku: 'SKU-2',
          price_amount: 50,
          currency: 'THB',
        });

        const staged = await port.upsertStagedProductImport(
          brandId,
          integrationId,
          'ext-sku-1',
          {
            partner_title: 'Cool Shirt',
            partner_currency: 'THB',
            partner_price_amount: 199.95,
            partner_availability: 'available',
            partner_last_synced_at: new Date('2026-12-01T08:00:00.000Z'),
            partner_last_sync_state: 'succeeded',
            partner_payload_hash: 'hash-v1',
          },
        );
        expect(staged?.status).toBe('pending_review');
        expect(staged?.partner_price_amount).toBe(199.95);

        // Second upsert preserves identity and updates fields.
        const restaged = await port.upsertStagedProductImport(
          brandId,
          integrationId,
          'ext-sku-1',
          {
            partner_title: 'Cool Shirt v2',
            partner_price_amount: 149.5,
            partner_availability: 'available',
            partner_last_synced_at: new Date('2026-12-01T09:00:00.000Z'),
            partner_last_sync_state: 'succeeded',
          },
        );
        expect(idOf(restaged)).toEqual(idOf(staged));
        expect(restaged?.partner_title).toBe('Cool Shirt v2');
        expect(restaged?.partner_price_amount).toBe(149.5);

        const stagedReject = await port.upsertStagedProductImport(
          brandId,
          integrationId,
          'ext-sku-2',
          {
            partner_title: 'Reject Me',
            partner_availability: 'unavailable',
            partner_last_synced_at: new Date('2026-12-01T10:00:00.000Z'),
            partner_last_sync_state: 'succeeded',
          },
        );

        const listPending = await port.listProductImports(
          brandId,
          'pending_review',
        );
        expect(listPending).toHaveLength(2);

        // Catalog ownership check
        await expect(
          port.existsCatalogProductForBrand(brandId, catalogProductId),
        ).resolves.toBe(true);
        await expect(
          port.existsCatalogProductForBrand(brandId, otherCatalogProductId),
        ).resolves.toBe(false);

        const reviewedAt = new Date('2026-12-02T03:04:05.678Z');
        const approved = await harness.transactions().run((tx) =>
          port.approveProductImport(
            brandId,
            idOf(staged) as Types.ObjectId,
            {
              approved_catalog_product_id: catalogProductId,
              reviewed_by: 'admin-1',
              reviewed_at: reviewedAt,
            },
            tx,
          ),
        );
        expect(approved?.status).toBe('approved');
        expect(approved).not.toBeNull();
        expect(approved?.approved_catalog_product_id).toEqual(catalogProductId);
        expect((approved!.reviewed_at as Date).toISOString()).toBe(
          reviewedAt.toISOString(),
        );

        // Cannot re-reject an approved import.
        await expect(
          port.rejectProductImport(brandId, idOf(staged) as Types.ObjectId, {
            rejection_reason: 'late',
            reviewed_at: reviewedAt,
          }),
        ).resolves.toBeNull();

        const rejected = await port.rejectProductImport(
          brandId,
          idOf(stagedReject) as Types.ObjectId,
          {
            rejection_reason: 'Duplicate item',
            reviewed_by: 'admin-2',
            reviewed_at: reviewedAt,
          },
        );
        expect(rejected?.status).toBe('rejected');
        expect(rejected?.rejection_reason).toBe('Duplicate item');

        const forReview = await port.findProductImportForReview(
          brandId,
          idOf(stagedReject) as Types.ObjectId,
        );
        expect(forReview?.status).toBe('rejected');

        // Re-staging an approved row does NOT reset status back to pending_review.
        const syncedAfterApprove = await port.upsertStagedProductImport(
          brandId,
          integrationId,
          'ext-sku-1',
          {
            partner_title: 'Cool Shirt v3',
            partner_availability: 'available',
            partner_last_synced_at: new Date('2026-12-03T00:00:00.000Z'),
            partner_last_sync_state: 'succeeded',
          },
        );
        expect(syncedAfterApprove?.status).toBe('approved');
      });
    });

    describe('brand reads, updates, offer mirroring, switch-off/on & delete helpers', () => {
      it('updates brand, mirrors fields onto offers, and supports rollback inside transactions', async () => {
        const harness = createHarness();
        const port = harness.port();
        const brandId = new Types.ObjectId();
        const otherBrandId = new Types.ObjectId();
        const offerA = new Types.ObjectId();
        const offerOther = new Types.ObjectId();

        await harness.seedBrand({
          _id: brandId,
          brand_name: 'Lazada',
          brand_slug: 'lazada',
          default_country: 'Thailand',
          is_global: false,
        });
        await harness.seedBrand({
          _id: otherBrandId,
          brand_name: 'Shopee',
          brand_slug: 'shopee',
          default_country: 'Thailand',
          is_global: false,
        });
        await harness.seedOffer({
          _id: offerA,
          brand_id: brandId,
          source: 'involve',
          offer_id: 100,
          is_global: false,
          default_country: 'Thailand',
        });
        await harness.seedOffer({
          _id: offerOther,
          brand_id: otherBrandId,
          source: 'involve',
          offer_id: 101,
          is_global: false,
          default_country: 'Thailand',
        });

        const updated = await harness.transactions().run(async (tx) => {
          const nextBrand = await port.updateBrandById(
            brandId,
            {
              brand_name: 'Lazada SEA',
              brand_slug: '  Lazada-SEA ',
              is_global: true,
              default_country: 'SG',
              categories: ['shopping'],
            } as Record<string, unknown>,
            tx,
          );
          await port.mirrorBrandFieldsToOffers(
            brandId,
            { is_global: true, default_country: 'SG' },
            tx,
          );
          return nextBrand;
        });

        expect(updated?.brand_name).toBe('Lazada SEA');
        expect(updated?.brand_slug).toBe('lazada-sea');
        expect(updated?.is_global).toBe(true);

        const projected = await port.findBrandLeanById(
          brandId,
          'brand_name is_global',
        );
        expect(projected).toEqual({
          _id: brandId,
          brand_name: 'Lazada SEA',
          is_global: true,
        });

        const offers = await harness.readOffers();
        const storedA = offers.find((o) => String(o._id) === String(offerA));
        const storedOther = offers.find(
          (o) => String(o._id) === String(offerOther),
        );
        expect(storedA?.is_global).toBe(true);
        expect(storedA?.default_country).toBe('SG');
        expect(storedOther?.is_global).toBe(false);

        // Aborted transaction must leave brand untouched.
        await expect(
          harness.transactions().run(async (tx) => {
            await port.updateBrandById(
              brandId,
              { brand_name: 'RolledBack' },
              tx,
            );
            throw new Error('force-abort');
          }),
        ).rejects.toThrow('force-abort');

        const afterAbort = await port.findBrandLeanById(brandId, 'brand_name');
        expect(afterAbort?.brand_name).toBe('Lazada SEA');
      });

      it('claims brand switch-off atomically, hides/restores only switch-off offers, and clears matching switched_off.at', async () => {
        const harness = createHarness();
        const port = harness.port();
        const brandId = new Types.ObjectId();
        const liveOffer = new Types.ObjectId();
        const preDisabledOffer = new Types.ObjectId();
        const manualHidOffer = new Types.ObjectId();

        await harness.seedBrand({
          _id: brandId,
          brand_name: 'SwitchMe',
          brand_slug: 'switch-me',
          disabled: false,
        });
        await harness.seedOffer({
          _id: liveOffer,
          brand_id: brandId,
          source: 'involve',
          offer_id: 201,
          disabled: false,
        });
        await harness.seedOffer({
          _id: preDisabledOffer,
          brand_id: brandId,
          source: 'involve',
          offer_id: 202,
          disabled: true,
        });
        await harness.seedOffer({
          _id: manualHidOffer,
          brand_id: brandId,
          source: 'involve',
          offer_id: 203,
          disabled: false,
        });

        await expect(port.countBrandOffers(brandId)).resolves.toBe(3);
        await expect(
          port.countBrandOffers(brandId, { liveOnly: true }),
        ).resolves.toBe(2);

        const liveIds = await port.findLiveBrandOfferIds(brandId);
        expect(liveIds.map(String).sort()).toEqual(
          [String(liveOffer), String(manualHidOffer)].sort(),
        );

        const switchedOffAt = new Date('2026-12-06T07:08:09.123Z');
        const record: BrandSwitchedOff = {
          reason: 'merchant pause',
          by_id: 'admin-1',
          by: 'Ops Lead',
          at: switchedOffAt,
          offer_ids: liveIds,
        };

        // Concurrent switch-off claims: only one succeeds.
        const [claim1, claim2] = await Promise.all([
          port.claimBrandSwitchOff(brandId, record),
          port.claimBrandSwitchOff(brandId, record),
        ]);
        expect([claim1, claim2].filter(Boolean)).toHaveLength(1);

        await port.disableBrandOffersByIds(brandId, [liveOffer]);
        await expect(
          port.countBrandOffers(brandId, { liveOnly: true }),
        ).resolves.toBe(1);

        // Wrong switchedOffAt returns null.
        await expect(
          port.clearBrandSwitchOff(
            brandId,
            new Date(switchedOffAt.getTime() + 1000),
          ),
        ).resolves.toBeNull();

        const restorable = await port.findRestorableBrandOfferIds(brandId, [
          liveOffer,
          preDisabledOffer,
          manualHidOffer,
        ]);
        expect(restorable.map(String).sort()).toEqual(
          [String(liveOffer), String(preDisabledOffer)].sort(),
        );

        await port.enableBrandOffersByIds(brandId, [liveOffer]);
        const cleared = await port.clearBrandSwitchOff(brandId, switchedOffAt);
        expect(cleared).not.toBeNull();
        expect(cleared?.disabled).toBe(false);
        expect(cleared?.switched_off).toBeUndefined();

        // Empty offerId list no-ops cleanly.
        await port.disableBrandOffersByIds(brandId, []);
        await expect(
          port.findRestorableBrandOfferIds(brandId, []),
        ).resolves.toEqual([]);
        await port.enableBrandOffersByIds(brandId, []);
      });

      it('disables brand & offers via legacy/tx paths and reads applied groupings moving-out / on-brand', async () => {
        const harness = createHarness();
        const port = harness.port();
        const brandId = new Types.ObjectId();
        const destBrandId = new Types.ObjectId();
        const offerId = new Types.ObjectId();

        await harness.seedBrand({
          _id: brandId,
          brand_name: 'OldBrand',
          brand_slug: 'old-brand',
          disabled: false,
          switched_off: {
            reason: 'paused',
            by_id: 'a1',
            by: 'Admin',
            at: new Date('2026-12-01T00:00:00.000Z'),
            offer_ids: [offerId],
          },
        });
        await harness.seedOffer({
          _id: offerId,
          brand_id: brandId,
          source: 'involve',
          offer_id: 301,
          disabled: false,
        });

        await harness.seedGrouping({
          _id: new Types.ObjectId(),
          request_id: 'req-moving-out',
          payload_hash: 'h1',
          country: 'TH',
          brand_id: destBrandId,
          brand_created: false,
          links: [
            { offer_id: offerId, before_brand_id: brandId },
            { offer_id: new Types.ObjectId(), before_brand_id: null },
          ],
          brand_after: { brand_name: 'DestBrand' },
          status: 'applied',
          applied_by: { admin_id: 'a1' },
          applied_at: new Date('2026-12-02T01:00:00.000Z'),
        });
        await harness.seedGrouping({
          _id: new Types.ObjectId(),
          request_id: 'req-undone',
          payload_hash: 'h2',
          country: 'TH',
          brand_id: brandId,
          brand_created: false,
          links: [{ offer_id: offerId, before_brand_id: brandId }],
          brand_after: { brand_name: 'OldBrand' },
          status: 'undone',
          applied_by: { admin_id: 'a1' },
          applied_at: new Date('2026-12-02T02:00:00.000Z'),
        });
        const onBrandGroupingId = new Types.ObjectId();
        await harness.seedGrouping({
          _id: onBrandGroupingId,
          request_id: 'req-on-brand',
          payload_hash: 'h3',
          country: 'SG',
          brand_id: brandId,
          brand_created: true,
          links: [],
          brand_after: { brand_name: 'OldBrand' },
          status: 'applied',
          applied_by: { admin_id: 'a1' },
          applied_at: new Date('2026-12-02T03:00:00.000Z'),
        });

        const movingOut = await port.findAppliedGroupingsMovingOut(brandId);
        expect(movingOut).toHaveLength(1);
        expect(movingOut[0].country).toBe('TH');
        expect(movingOut[0].brand_after?.brand_name).toBe('DestBrand');

        const onBrand = await port.findAppliedGroupingsOnBrand(brandId);
        expect(onBrand).toEqual([
          { _id: String(onBrandGroupingId), country: 'SG' },
        ]);

        const disabledLegacy = await port.disableBrandLegacy(brandId);
        expect(disabledLegacy?._id).toEqual(brandId);
        await port.disableBrandOffers(brandId);

        const brandAfterLegacy = await port.findBrandLeanById(brandId);
        expect(brandAfterLegacy?.disabled).toBe(true);
        expect(brandAfterLegacy?.switched_off).toBeUndefined();

        const txBrandId = new Types.ObjectId();
        await harness.seedBrand({
          _id: txBrandId,
          brand_name: 'TxBrand',
          brand_slug: 'tx-brand',
          disabled: false,
        });
        const disabledInTx = await harness
          .transactions()
          .run((tx: TransactionToken) => port.disableBrandInTx(txBrandId, tx));
        expect(disabledInTx?._id).toEqual(txBrandId);
        const storedTxBrand = (await harness.readBrands()).find(
          (b) => String(b._id) === String(txBrandId),
        );
        expect(storedTxBrand?.disabled).toBe(true);
      });
    });
  });
}
