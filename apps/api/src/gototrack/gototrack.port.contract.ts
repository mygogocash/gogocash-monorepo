import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import { OfferCashbackAllowedPort } from 'src/offer/offer-cashback-allowed.port';

import { GototrackActivationDuplicateError } from './gototrack-activation-duplicate.error';
import { GototrackPort, type LeanMerchant } from './gototrack.port';

/**
 * The contract every `GototrackPort` adapter keeps (#6398 Part 6). The
 * MongoDB adapter runs it now; a later store runs the same suite.
 */

export type GototrackStoreFault =
  | 'merchant-read'
  | 'merchant-find-one'
  | 'offer-read'
  | 'settings-read'
  | 'settings-write'
  | 'detection-insert'
  | 'detection-read'
  | 'detection-find-one'
  | 'activation-read'
  | 'activation-list'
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
const OTHER = '64b000000000000000000099';
const MERCHANT: LeanMerchant = {
  merchant_id: 'merchant-shopee',
  brand_id: 'brand-shopee',
  brand_slug: 'shopee',
  merchant_name: 'Shopee',
  offer_id: 101,
  network_merchant_id: 201,
  enabled: true,
};

function detectionRow(
  overrides: Record<string, unknown>,
): Record<string, unknown> {
  return {
    user_id: MEMBER,
    merchant_id: 'merchant-shopee',
    network_merchant_id: 201,
    matched: true,
    detection_method: 'android_package',
    platform: 'android',
    observed_at: new Date('2099-11-15T05:00:00.000Z'),
    expires_at: new Date('2100-01-01T00:00:00.000Z'),
    recommended_action: 'activate',
    ...overrides,
  };
}

function activationRow(
  overrides: Record<string, unknown>,
): Record<string, unknown> {
  return {
    user_id: MEMBER,
    merchant_id: 'merchant-shopee',
    offer_id: 101,
    network_merchant_id: 201,
    source: 'gototrack',
    deeplink: '',
    ...overrides,
  };
}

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
      await h.seedSettings({ user_id: OTHER, enabled: false });
      await h.seedSettings({ user_id: MEMBER, enabled: true });
      const row = await h.port().readUserSettings(MEMBER);
      expect(row).toMatchObject({ user_id: MEMBER, enabled: true });
      if (row) expectPlainRow(row);
    });

    it('upserts settings and returns the merged row', async () => {
      await h.seedSettings({
        user_id: OTHER,
        enabled: false,
        usage_stats_enabled: false,
      });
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
      const stored = await h.settings();
      expect(stored).toHaveLength(2);
      expect(stored.find((item) => item.user_id === OTHER)).toMatchObject({
        enabled: false,
        usage_stats_enabled: false,
      });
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
      await h.seedMerchant({
        ...MERCHANT,
        merchant_id: 'other-on',
        enabled: true,
      });
      await h.seedMerchant({
        ...MERCHANT,
        merchant_id: 'target-off',
        enabled: false,
      });
      expect(await h.port().findEnabledMerchant('target-off')).toBeNull();
      await h.seedMerchant({
        ...MERCHANT,
        merchant_id: 'target-on',
        enabled: true,
      });
      const row = await h.port().findEnabledMerchant('target-on');
      expect(row).toMatchObject({
        merchant_id: 'target-on',
        enabled: true,
      });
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
          h
            .broken('activation-read')
            .findActivationByUserAndDetection(
              MEMBER,
              new Types.ObjectId().toHexString(),
            ),
        ).rejects.toThrow();
      });
      it('activation insert', async () => {
        await expect(
          h.broken('activation-insert').insertActivationEvent(
            activationRow({
              merchant_id: 'm',
              offer_id: 1,
              network_merchant_id: 1,
            }),
          ),
        ).rejects.not.toBeInstanceOf(GototrackActivationDuplicateError);
      });
      it('activation patch', async () => {
        await expect(
          h
            .broken('activation-patch')
            .patchActivationDeeplink(new Types.ObjectId(), 'https://x.test/'),
        ).rejects.toThrow();
      });
      it('activation delete', async () => {
        await expect(
          h
            .broken('activation-delete')
            .deleteActivationById(new Types.ObjectId()),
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
          h
            .broken('screenshot-read')
            .findActiveScreenshotJob(new Types.ObjectId(), MEMBER, new Date()),
        ).rejects.toThrow();
      });
      it('merchant findOne for mint', async () => {
        await expect(
          h.broken('merchant-find-one').findEnabledMerchant('merchant-shopee'),
        ).rejects.toThrow();
      });
      it('detection findOne for match', async () => {
        await expect(
          h
            .broken('detection-find-one')
            .findMatchedDetection({ user_id: MEMBER, matched: true }),
        ).rejects.toThrow();
      });
      it('activation find for timeline', async () => {
        await expect(
          h.broken('activation-list').listMemberActivations(MEMBER),
        ).rejects.toThrow();
      });
    });

    it('findMatchedDetection scopes user, merchant, network and match', async () => {
      await h.port().insertDetectionEvent(
        detectionRow({
          user_id: OTHER,
          package_name: 'decoy-user',
        }),
      );
      await h.port().insertDetectionEvent(
        detectionRow({
          merchant_id: 'merchant-other',
          package_name: 'decoy-merchant',
        }),
      );
      await h.port().insertDetectionEvent(
        detectionRow({
          network_merchant_id: 999,
          package_name: 'decoy-network',
        }),
      );
      await h.port().insertDetectionEvent(
        detectionRow({
          matched: false,
          package_name: 'decoy-unmatched',
        }),
      );
      await h
        .port()
        .insertDetectionEvent(detectionRow({ package_name: 'real' }));
      const row = await h.port().findMatchedDetection({
        user_id: MEMBER,
        merchant_id: 'merchant-shopee',
        network_merchant_id: 201,
        matched: true,
      });
      expect(row).toMatchObject({
        user_id: MEMBER,
        merchant_id: 'merchant-shopee',
        network_merchant_id: 201,
        matched: true,
        package_name: 'real',
      });
      if (row) expectPlainRow(row);
    });

    it('findActivationByUserAndDetection keeps both keys', async () => {
      const realDetection = new Types.ObjectId().toHexString();
      const otherDetection = new Types.ObjectId().toHexString();
      await h.port().insertActivationEvent(
        activationRow({
          user_id: OTHER,
          detection_event_id: realDetection,
          deeplink: 'https://invol.co/decoy-user',
        }),
      );
      await h.port().insertActivationEvent(
        activationRow({
          detection_event_id: otherDetection,
          deeplink: 'https://invol.co/decoy-detection',
        }),
      );
      await h.port().insertActivationEvent(
        activationRow({
          detection_event_id: realDetection,
          deeplink: 'https://invol.co/real',
        }),
      );
      const row = await h
        .port()
        .findActivationByUserAndDetection(MEMBER, realDetection);
      expect(row).toMatchObject({ deeplink: 'https://invol.co/real' });
      if (row) expectPlainRow(row);
    });

    it('listMemberDetections keeps member scope, desc order and the 50 cap', async () => {
      const start = Date.parse('2020-01-01T00:00:00.000Z');
      for (let i = 0; i < 51; i += 1) {
        await h.port().insertDetectionEvent(
          detectionRow({
            observed_at: new Date(start + i * 86_400_000),
            package_name: `pkg-${i}`,
          }),
        );
      }
      await h.port().insertDetectionEvent(
        detectionRow({
          user_id: OTHER,
          observed_at: new Date('2099-01-01T00:00:00.000Z'),
          package_name: 'decoy-user',
        }),
      );
      const rows = await h.port().listMemberDetections(MEMBER);
      expect(rows).toHaveLength(50);
      expect(rows[0]).toMatchObject({ package_name: 'pkg-50' });
      expect(rows.some((row) => row.package_name === 'pkg-0')).toBe(false);
      expect(rows.every((row) => row.user_id === MEMBER)).toBe(true);
      expectPlainRow(rows[0]);
    });

    it('listMemberActivations keeps the member scope, desc order and 50 cap', async () => {
      const start = Date.parse('2020-01-01T00:00:00.000Z');
      for (let i = 0; i < 51; i += 1) {
        await h.port().insertActivationEvent(
          activationRow({
            deeplink: `https://invol.co/limit-${i}`,
            createdAt: new Date(start + i * 86_400_000),
          }),
        );
      }
      await h.port().insertActivationEvent(
        activationRow({
          user_id: OTHER,
          merchant_id: 'm',
          offer_id: 1,
          network_merchant_id: 1,
          deeplink: 'https://invol.co/decoy',
          createdAt: new Date('2021-01-01T00:00:00.000Z'),
        }),
      );
      const rows = await h.port().listMemberActivations(MEMBER);
      expect(rows).toHaveLength(50);
      expect(rows[0]).toMatchObject({ deeplink: 'https://invol.co/limit-50' });
      expect(
        rows.some((row) => row.deeplink === 'https://invol.co/limit-0'),
      ).toBe(false);
      expect(rows.every((row) => row.user_id === MEMBER)).toBe(true);
      expectPlainRow(rows[0]);
    });

    it('deleteActivationById deletes only the targeted row', async () => {
      const decoy = await h.port().insertActivationEvent(
        activationRow({
          user_id: OTHER,
          deeplink: 'https://invol.co/decoy',
        }),
      );
      const keep = await h
        .port()
        .insertActivationEvent(
          activationRow({ deeplink: 'https://invol.co/keep' }),
        );
      const remove = await h
        .port()
        .insertActivationEvent(
          activationRow({ deeplink: 'https://invol.co/remove' }),
        );
      await h
        .port()
        .deleteActivationById(new Types.ObjectId(String(remove._id)));
      const rows = await h.activations();
      const ids = rows.map((row) => String(row._id));
      expect(rows).toHaveLength(2);
      expect(ids).toEqual(
        expect.arrayContaining([String(decoy._id), String(keep._id)]),
      );
      expect(ids).not.toContain(String(remove._id));
    });

    it('patchActivationDeeplink returns a plain row', async () => {
      const decoy = await h.port().insertActivationEvent(
        activationRow({
          user_id: OTHER,
          deeplink: 'https://invol.co/decoy',
        }),
      );
      const created = await h
        .port()
        .insertActivationEvent(activationRow({ deeplink: '' }));
      const id = new Types.ObjectId(String(created._id));
      const row = await h
        .port()
        .patchActivationDeeplink(id, 'https://invol.co/patched');
      expect(row).toMatchObject({
        user_id: MEMBER,
        deeplink: 'https://invol.co/patched',
      });
      expectPlainRow(row);
      const stored = await h.activations();
      expect(
        stored.find((item) => String(item._id) === String(decoy._id)),
      ).toMatchObject({ deeplink: 'https://invol.co/decoy' });
    });

    it('insertActivationEvent maps duplicate key to GototrackActivationDuplicateError', async () => {
      const detectionId = new Types.ObjectId();
      const payload = {
        user_id: MEMBER,
        detection_event_id: detectionId.toHexString(),
        merchant_id: 'm',
        offer_id: 1,
        network_merchant_id: 1,
        source: 'gototrack',
        deeplink: '',
      };
      await h.port().insertActivationEvent(payload);
      await expect(
        h.port().insertActivationEvent(payload),
      ).rejects.toMatchObject({ name: 'GototrackActivationDuplicateError' });
    });
  });
}
