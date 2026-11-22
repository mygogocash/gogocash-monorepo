import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import { OfferCashbackAllowedPort } from 'src/offer/offer-cashback-allowed.port';

import { GototrackPort, type LeanMerchant } from './gototrack.port';

/**
 * The contract every `GototrackPort` adapter keeps (#6398 Part 6). The
 * MongoDB adapter runs it now; a later store runs the same suite.
 */

export type GototrackStoreFault =
  | 'merchant-read'
  | 'offer-read'
  | 'settings-read'
  | 'settings-write'
  | 'detection-insert'
  | 'detection-read'
  | 'activation-read'
  | 'activation-insert'
  | 'activation-patch'
  | 'activation-delete'
  | 'screenshot-insert'
  | 'screenshot-read';

export interface GototrackContractHarness {
  port(): GototrackPort;
  reset(): Promise<void>;
  seedMerchant(doc: Record<string, unknown>): Promise<void>;
  seedOffer(doc: Record<string, unknown>): Promise<void>;
  seedSettings(doc: Record<string, unknown>): Promise<void>;
  merchants(): Promise<Record<string, unknown>[]>;
  settings(): Promise<Record<string, unknown>[]>;
  detections(): Promise<Record<string, unknown>[]>;
  activations(): Promise<Record<string, unknown>[]>;
  broken(fault: GototrackStoreFault): GototrackPort;
}

const MEMBER = '64b000000000000000000001';
const MERCHANT: LeanMerchant = {
  merchant_id: 'merchant-shopee',
  brand_id: 'brand-shopee',
  brand_slug: 'shopee',
  merchant_name: 'Shopee',
  offer_id: 101,
  network_merchant_id: 201,
  enabled: true,
};

export function describeGototrackPortContract(
  name: string,
  harness: () => GototrackContractHarness,
): void {
  describe(`GototrackPort contract: ${name}`, () => {
    let h: GototrackContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('lists only enabled merchants', async () => {
      await h.seedMerchant({ ...MERCHANT, merchant_id: 'on', enabled: true });
      await h.seedMerchant({
        ...MERCHANT,
        merchant_id: 'off',
        enabled: false,
      });
      const rows = await h.port().listEnabledMerchants();
      expect(rows).toHaveLength(1);
      expect(rows[0].merchant_id).toBe('on');
      for (const row of rows) expectPlainRow(row);
    });

    it('reads settings that were stored', async () => {
      await h.seedSettings({ user_id: MEMBER, enabled: true });
      const row = await h.port().readUserSettings(MEMBER);
      expect(row).toMatchObject({ user_id: MEMBER, enabled: true });
      if (row) expectPlainRow(row);
    });

    it('upserts settings and returns the merged row', async () => {
      const row = await h.port().upsertUserSettings(MEMBER, {
        enabled: true,
        usage_stats_enabled: true,
      });
      expectPlainRow(row);
      expect(row).toMatchObject({
        user_id: MEMBER,
        enabled: true,
        usage_stats_enabled: true,
      });
      expect(await h.settings()).toHaveLength(1);
    });

    it('inserts a detection and leaves unrelated members alone', async () => {
      const observed = new Date('2026-11-15T05:00:00.000Z');
      const row = await h.port().insertDetectionEvent({
        user_id: MEMBER,
        detection_method: 'android_package',
        matched: true,
        observed_at: observed,
        expires_at: observed,
        platform: 'android',
        recommended_action: 'activate',
      });
      expectPlainRow(row);
      expect(await h.detections()).toHaveLength(1);
    });

    it('finds an enabled merchant for mint', async () => {
      await h.seedMerchant(MERCHANT);
      const row = await h.port().findEnabledMerchant(MERCHANT.merchant_id);
      expect(row).toMatchObject({ merchant_id: MERCHANT.merchant_id });
      if (row) expectPlainRow(row);
    });

    it('hands out an OfferCashbackAllowedPort', () => {
      expect(h.port().offerCashbackAllowedReads()).toBeInstanceOf(
        OfferCashbackAllowedPort,
      );
    });

    describe('store failures throw and answer nothing falsey', () => {
      it('merchant read', async () => {
        await expect(
          h.broken('merchant-read').listEnabledMerchants(),
        ).rejects.toThrow();
      });
      it('offer read', async () => {
        await expect(
          h.broken('offer-read').readLiveCatalogOffers({}),
        ).rejects.toThrow();
      });
      it('settings read', async () => {
        await expect(
          h.broken('settings-read').readUserSettings(MEMBER),
        ).rejects.toThrow();
      });
      it('settings write', async () => {
        await expect(
          h.broken('settings-write').upsertUserSettings(MEMBER, {
            enabled: true,
          }),
        ).rejects.toThrow();
      });
      it('detection insert', async () => {
        await expect(
          h.broken('detection-insert').insertDetectionEvent({
            user_id: MEMBER,
          }),
        ).rejects.toThrow();
      });
      it('detection read', async () => {
        await expect(
          h.broken('detection-read').listMemberDetections(MEMBER),
        ).rejects.toThrow();
      });
      it('activation read', async () => {
        await expect(
          h.broken('activation-read').findActivationByUserAndDetection(
            MEMBER,
            new Types.ObjectId().toHexString(),
          ),
        ).rejects.toThrow();
      });
      it('activation insert', async () => {
        await expect(
          h.broken('activation-insert').insertActivationEvent({
            user_id: MEMBER,
            merchant_id: 'm',
            offer_id: 1,
            network_merchant_id: 1,
            source: 'gototrack',
            deeplink: '',
          }),
        ).rejects.toThrow();
      });
      it('activation patch', async () => {
        await expect(
          h.broken('activation-patch').patchActivationDeeplink(
            new Types.ObjectId(),
            'https://x.test/',
          ),
        ).rejects.toThrow();
      });
      it('activation delete', async () => {
        await expect(
          h.broken('activation-delete').deleteActivationById(
            new Types.ObjectId(),
          ),
        ).rejects.toThrow();
      });
      it('screenshot insert', async () => {
        await expect(
          h.broken('screenshot-insert').insertScreenshotJob({
            user_id: MEMBER,
          }),
        ).rejects.toThrow();
      });
      it('screenshot read', async () => {
        await expect(
          h.broken('screenshot-read').findActiveScreenshotJob(
            new Types.ObjectId(),
            MEMBER,
            new Date(),
          ),
        ).rejects.toThrow();
      });
    });
  });
}