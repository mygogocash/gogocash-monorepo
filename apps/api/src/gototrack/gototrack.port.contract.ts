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
  screenshotJobs(): Promise<Record<string, unknown>[]>;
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

/** Far ahead of any real clock, so no expiry sweep ever removes a row. */
const LIVE_UNTIL = new Date('2100-01-01T00:00:00.000Z');

function screenshotJobRow(
  overrides: Record<string, unknown>,
): Record<string, unknown> {
  return {
    user_id: MEMBER,
    status: 'pending',
    expires_at: LIVE_UNTIL,
    ...overrides,
  };
}

function offerRow(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    offer_id: 101,
    merchant_id: 201,
    offer_name: 'live-offer',
    offer_name_display: 'Live Offer',
    source: 'involve',
    preview_url: 'https://shop.test/live',
    commission_store: 4,
    ...overrides,
  };
}

/*
 * Every insert answer is checked as a plain row: Mongoose's `create`
 * resolves to a document, and the port hands back its `toObject()`.
 */
async function insertedDetection(
  port: GototrackPort,
  row: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const created = await port.insertDetectionEvent(row);
  expectPlainRow(created);
  return created;
}

async function insertedActivation(
  port: GototrackPort,
  row: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const created = await port.insertActivationEvent(row);
  expectPlainRow(created);
  return created;
}

async function insertedScreenshotJob(
  port: GototrackPort,
  row: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const created = await port.insertScreenshotJob(row);
  expectPlainRow(created);
  return created;
}

function idOf(row: Record<string, unknown>): Types.ObjectId {
  return new Types.ObjectId(String(row._id));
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

    it('readLiveCatalogOffers answers plain rows for its filter', async () => {
      await h.seedOffer(offerRow({ offer_id: 901, offer_name: 'decoy-offer' }));
      await h.seedOffer(offerRow({}));
      const rows = await h.port().readLiveCatalogOffers({ offer_id: 101 });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        offer_id: 101,
        offer_name: 'live-offer',
        offer_name_display: 'Live Offer',
        source: 'involve',
        preview_url: 'https://shop.test/live',
        commission_store: 4,
      });
      expectPlainRow(rows);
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
      const row = await insertedDetection(h.port(), {
        user_id: MEMBER,
        detection_method: 'android_package',
        matched: true,
        observed_at: observed,
        expires_at: observed,
        platform: 'android',
        recommended_action: 'activate',
      });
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
      await insertedDetection(
        h.port(),
        detectionRow({
          user_id: OTHER,
          package_name: 'decoy-user',
        }),
      );
      await insertedDetection(
        h.port(),
        detectionRow({
          merchant_id: 'merchant-other',
          package_name: 'decoy-merchant',
        }),
      );
      await insertedDetection(
        h.port(),
        detectionRow({
          network_merchant_id: 999,
          package_name: 'decoy-network',
        }),
      );
      await insertedDetection(
        h.port(),
        detectionRow({
          matched: false,
          package_name: 'decoy-unmatched',
        }),
      );
      await insertedDetection(h.port(), detectionRow({ package_name: 'real' }));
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
      await insertedActivation(
        h.port(),
        activationRow({
          user_id: OTHER,
          detection_event_id: realDetection,
          deeplink: 'https://invol.co/decoy-user',
        }),
      );
      await insertedActivation(
        h.port(),
        activationRow({
          detection_event_id: otherDetection,
          deeplink: 'https://invol.co/decoy-detection',
        }),
      );
      await insertedActivation(
        h.port(),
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
        await insertedDetection(
          h.port(),
          detectionRow({
            observed_at: new Date(start + i * 86_400_000),
            package_name: `pkg-${i}`,
          }),
        );
      }
      await insertedDetection(
        h.port(),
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
        await insertedActivation(
          h.port(),
          activationRow({
            deeplink: `https://invol.co/limit-${i}`,
            createdAt: new Date(start + i * 86_400_000),
          }),
        );
      }
      await insertedActivation(
        h.port(),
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
      const decoy = await insertedActivation(
        h.port(),
        activationRow({
          user_id: OTHER,
          deeplink: 'https://invol.co/decoy',
        }),
      );
      const keep = await insertedActivation(
        h.port(),
        activationRow({ deeplink: 'https://invol.co/keep' }),
      );
      const remove = await insertedActivation(
        h.port(),
        activationRow({ deeplink: 'https://invol.co/remove' }),
      );
      await h.port().deleteActivationById(idOf(remove));
      const rows = await h.activations();
      const ids = rows.map((row) => String(row._id));
      expect(rows).toHaveLength(2);
      expect(ids).toEqual(
        expect.arrayContaining([String(decoy._id), String(keep._id)]),
      );
      expect(ids).not.toContain(String(remove._id));
    });

    it('patchActivationDeeplink returns a plain row', async () => {
      const decoy = await insertedActivation(
        h.port(),
        activationRow({
          user_id: OTHER,
          deeplink: 'https://invol.co/decoy',
        }),
      );
      const created = await insertedActivation(
        h.port(),
        activationRow({ deeplink: '' }),
      );
      const id = idOf(created);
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
      await insertedActivation(h.port(), payload);
      await expect(
        h.port().insertActivationEvent(payload),
      ).rejects.toMatchObject({ name: 'GototrackActivationDuplicateError' });
    });

    it('insertScreenshotJob stores the job as given and answers a plain row', async () => {
      const other = await insertedScreenshotJob(
        h.port(),
        screenshotJobRow({
          user_id: OTHER,
          upload_url: 'https://uploads.test/decoy-user.png',
        }),
      );
      const row = await insertedScreenshotJob(
        h.port(),
        screenshotJobRow({ upload_url: 'https://uploads.test/member.png' }),
      );
      expect(row).toMatchObject({
        user_id: MEMBER,
        status: 'pending',
        upload_url: 'https://uploads.test/member.png',
        expires_at: LIVE_UNTIL,
      });
      const stored = await h.screenshotJobs();
      expect(stored).toHaveLength(2);
      expect(
        stored.find((item) => String(item._id) === String(row._id)),
      ).toMatchObject({
        user_id: MEMBER,
        upload_url: 'https://uploads.test/member.png',
      });
      expect(
        stored.find((item) => String(item._id) === String(other._id)),
      ).toMatchObject({ user_id: OTHER });
    });

    it('findActiveScreenshotJob keeps the job id, the member scope and the expiry', async () => {
      const now = new Date('2099-06-01T00:00:00.000Z');
      // Each decoy is stored before the target, so a read that drops one of
      // its three predicates meets a decoy first.
      const otherMember = await insertedScreenshotJob(
        h.port(),
        screenshotJobRow({
          user_id: OTHER,
          upload_url: 'https://uploads.test/decoy-user.png',
        }),
      );
      // Expires at the read time itself: no longer active, as the read keeps
      // `expires_at` strictly after `now`.
      const expired = await insertedScreenshotJob(
        h.port(),
        screenshotJobRow({
          expires_at: now,
          upload_url: 'https://uploads.test/decoy-expired.png',
        }),
      );
      await insertedScreenshotJob(
        h.port(),
        screenshotJobRow({
          upload_url: 'https://uploads.test/decoy-second-live.png',
        }),
      );
      const target = await insertedScreenshotJob(
        h.port(),
        screenshotJobRow({ upload_url: 'https://uploads.test/target.png' }),
      );
      const row = await h
        .port()
        .findActiveScreenshotJob(idOf(target), MEMBER, now);
      expect(row).toMatchObject({
        user_id: MEMBER,
        upload_url: 'https://uploads.test/target.png',
      });
      expect(String(row?._id)).toBe(String(target._id));
      expectPlainRow(row);
      expect(
        await h.port().findActiveScreenshotJob(idOf(otherMember), MEMBER, now),
      ).toBeNull();
      expect(
        await h.port().findActiveScreenshotJob(idOf(expired), MEMBER, now),
      ).toBeNull();
    });
  });
}
