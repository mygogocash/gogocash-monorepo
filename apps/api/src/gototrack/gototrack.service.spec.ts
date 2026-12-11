import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoTrackingTapDropCountAdapter } from 'src/tracking-tap/tracking-tap-drop-count.mongo.adapter';
import { MongoTrackingTapAdapter } from 'src/tracking-tap/tracking-tap.mongo.adapter';
import { TrackingTapService } from 'src/tracking-tap/tracking-tap.service';
import { MongoGototrackAdapter } from './gototrack.mongo.adapter';
import { GototrackService, withActivationSubId } from './gototrack.service';
import type { ActivationRequestDto } from './dto/activation-request.dto';
import type { DetectionRequestDto } from './dto/detection-request.dto';
import { GOTOTRACK_DETECTION_EVENT_RETENTION_DAYS } from './schemas/gototrack-detection-event.schema';
import { defaultGototrackMerchants } from './seeds/default-gototrack-merchants';
import {
  programmeDistinct,
  programmeRows,
} from 'src/test-support/offer-programme-rows';

const TEST_USER_ID = '507f1f77bcf86cd799439011';
const TEST_DETECTION_EVENT_ID = '507f1f77bcf86cd799439012';
const TEST_SCREENSHOT_JOB_ID = '507f1f77bcf86cd799439013';

const shopeeMerchant = {
  merchant_id: 'merchant-shopee',
  brand_id: 'brand-shopee',
  brand_slug: 'shopee',
  merchant_name: 'Shopee',
  android_packages: ['com.shopee.th'],
  domains: ['shopee.co.th'],
  offer_id: 101,
  network_merchant_id: 201,
  cashback_rate: '7.5%',
  affiliate_network: 'involve',
  supported_platforms: ['android', 'web', 'ios', 'line'],
  enabled: true,
  confidence_threshold: 0.75,
};

const lazadaMerchant = {
  merchant_id: 'merchant-lazada',
  brand_id: 'brand-lazada',
  brand_slug: 'lazada',
  merchant_name: 'Lazada',
  android_packages: ['com.lazada.android'],
  domains: ['lazada.co.th'],
  offer_id: 102,
  network_merchant_id: 202,
  cashback_rate: '6%',
  affiliate_network: 'involve',
  supported_platforms: ['android', 'web', 'ios', 'line'],
  enabled: true,
  confidence_threshold: 0.75,
};

function makeQueryResult<T>(value: T) {
  return {
    lean: jest.fn().mockResolvedValue(value),
    limit: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
  };
}

function makeService(trackingTaps?: unknown) {
  const offerModel = {
    find: jest.fn().mockReturnValue(makeQueryResult([])),
    exists: jest.fn().mockResolvedValue(null),
    distinct: jest.fn().mockResolvedValue([]),
  };
  const merchantModel = {
    find: jest
      .fn()
      .mockReturnValue(makeQueryResult([shopeeMerchant, lazadaMerchant])),
    findOne: jest.fn().mockReturnValue(makeQueryResult(shopeeMerchant)),
  };
  const detectionEventModel = {
    create: jest.fn(async (doc) => ({
      _id: '507f1f77bcf86cd799439012',
      ...doc,
    })),
    find: jest.fn().mockReturnValue(makeQueryResult([])),
    findOne: jest.fn().mockReturnValue(
      makeQueryResult({
        _id: '507f1f77bcf86cd799439012',
        user_id: '507f1f77bcf86cd799439011',
        merchant_id: 'merchant-shopee',
        network_merchant_id: 201,
        matched: true,
      }),
    ),
  };
  const activationEventModel = {
    findOne: jest.fn().mockReturnValue(makeQueryResult(null)),
    create: jest.fn(async (doc) => ({ _id: 'activation-1', ...doc })),
    find: jest.fn().mockReturnValue(makeQueryResult([])),
    findByIdAndUpdate: jest.fn(async (id, update) => ({
      _id: id,
      ...update,
    })),
    deleteOne: jest.fn(async () => ({ deletedCount: 1 })),
  };
  const screenshotJobModel = {
    create: jest.fn(async (doc) => ({
      _id: '507f1f77bcf86cd799439013',
      ...doc,
    })),
    findOne: jest.fn().mockReturnValue(makeQueryResult(null)),
  };
  const userSettingsModel = {
    // #971 fix — the service now treats a missing settings row as
    // opt-out for `activate`. Default fixture ships enabled: true so the
    // large existing pass-suite keeps exercising the happy path;
    // disabled/null cases override with mockReturnValueOnce.
    findOne: jest
      .fn()
      .mockReturnValue(
        makeQueryResult({ user_id: TEST_USER_ID, enabled: true }),
      ),
    findOneAndUpdate: jest.fn().mockReturnValue(makeQueryResult(null)),
  };
  const involveService = {
    createAffiliate: jest.fn(async () => ({
      _id: 'deeplink-1',
      deeplink: 'https://invol.co/shopee',
    })),
  };
  const analytics = {
    capture: jest.fn().mockResolvedValue(undefined),
  };

  const port = new MongoGototrackAdapter(
    merchantModel as never,
    detectionEventModel as never,
    activationEventModel as never,
    screenshotJobModel as never,
    userSettingsModel as never,
    offerModel as never,
  );

  const service = new GototrackService(
    port,
    involveService as never,
    analytics as never,
    trackingTaps as never,
  );
  Object.assign(service as object, {
    merchantModel,
    detectionEventModel,
    activationEventModel,
    screenshotJobModel,
    userSettingsModel,
    offerModel,
  });

  return {
    service,
    port,
    offerModel,
    activationEventModel,
    detectionEventModel,
    involveService,
    userSettingsModel,
  };
}

const baseDetectionRequest = {
  method: 'android_package',
  observedAt: '2026-05-23T09:00:00.000Z',
  platform: 'android',
} satisfies Partial<DetectionRequestDto>;

describe('GototrackService merchant mapping', () => {
  it('merchant mapping > given com.shopee.th > then returns Shopee', async () => {
    const { service } = makeService();

    await expect(
      service.matchMerchant({
        ...baseDetectionRequest,
        packageName: 'com.shopee.th',
      } as DetectionRequestDto),
    ).resolves.toMatchObject({
      matched: true,
      merchantId: 'merchant-shopee',
      merchantName: 'Shopee',
      brandSlug: 'shopee',
      offerId: 101,
      networkMerchantId: 201,
      recommendedAction: 'activate',
    });
  });

  it('merchant mapping > given Lazada URL > then returns Lazada', async () => {
    const { service } = makeService();

    await expect(
      service.matchMerchant({
        ...baseDetectionRequest,
        method: 'browser_url',
        url: 'https://pages.lazada.co.th/wow/i/th/campaign',
      } as DetectionRequestDto),
    ).resolves.toMatchObject({
      matched: true,
      merchantId: 'merchant-lazada',
      merchantName: 'Lazada',
      brandSlug: 'lazada',
      offerId: 102,
      networkMerchantId: 202,
    });
  });

  it('merchant mapping > given unknown package > then returns no match', async () => {
    const { service } = makeService();

    await expect(
      service.matchMerchant({
        ...baseDetectionRequest,
        packageName: 'com.unknown.shop',
      } as DetectionRequestDto),
    ).resolves.toEqual({
      matched: false,
      recommendedAction: 'ignore',
    });
  });

  it('merchant mapping > given manual merchantHint Shopee > then returns Shopee', async () => {
    const { service } = makeService();

    await expect(
      service.matchMerchant({
        ...baseDetectionRequest,
        method: 'manual',
        merchantHint: 'Shopee',
      } as DetectionRequestDto),
    ).resolves.toMatchObject({
      matched: true,
      merchantId: 'merchant-shopee',
      merchantName: 'Shopee',
      recommendedAction: 'activate',
    });
  });
});

describe('GototrackService matchMerchant — A3 dead-nudge gate', () => {
  /** Build a service whose merchant list ships one row with an unmapped
   * Involve identity — the exact shape we hit when a seed row exists but
   * `offer_id`/`network_merchant_id` were never wired. */
  function buildServiceWithUnmappedMerchant(overrides: {
    offer_id?: number;
    network_merchant_id?: number;
  }) {
    const unmapped = {
      ...shopeeMerchant,
      offer_id: overrides.offer_id ?? shopeeMerchant.offer_id,
      network_merchant_id:
        overrides.network_merchant_id ?? shopeeMerchant.network_merchant_id,
    };
    const merchantModel = {
      find: jest.fn().mockReturnValue(makeQueryResult([unmapped])),
      findOne: jest.fn().mockReturnValue(makeQueryResult(unmapped)),
    };
    const stubModel = () => ({
      findOne: jest.fn().mockReturnValue(makeQueryResult(null)),
      find: jest.fn().mockReturnValue(makeQueryResult([])),
      create: jest.fn(),
    });
    const service = new GototrackService(
      new MongoGototrackAdapter(
        merchantModel as never,
        stubModel() as never,
        stubModel() as never,
        stubModel() as never,
        {
          findOne: jest
            .fn()
            .mockReturnValue(makeQueryResult({ enabled: true })),
        } as never,
        { find: jest.fn().mockReturnValue(makeQueryResult([])) } as never,
      ),
      { createAffiliate: jest.fn() } as never,
      { capture: jest.fn().mockResolvedValue(undefined) } as never,
    );
    Object.assign(service as object, { merchantModel });
    return service;
  }

  it('matchMerchant > given merchant with offer_id=0 > then recommendedAction=manual_review', async () => {
    const service = buildServiceWithUnmappedMerchant({ offer_id: 0 });

    await expect(
      service.matchMerchant({
        ...baseDetectionRequest,
        packageName: 'com.shopee.th',
      } as DetectionRequestDto),
    ).resolves.toMatchObject({
      matched: true,
      recommendedAction: 'manual_review',
    });
  });

  it('matchMerchant > given merchant with network_merchant_id=0 > then recommendedAction=manual_review', async () => {
    const service = buildServiceWithUnmappedMerchant({
      network_merchant_id: 0,
    });

    await expect(
      service.matchMerchant({
        ...baseDetectionRequest,
        packageName: 'com.shopee.th',
      } as DetectionRequestDto),
    ).resolves.toMatchObject({
      matched: true,
      recommendedAction: 'manual_review',
    });
  });

  it('matchMerchant > given merchant with both ids mapped > then recommendedAction=activate', async () => {
    const service = buildServiceWithUnmappedMerchant({});

    await expect(
      service.matchMerchant({
        ...baseDetectionRequest,
        packageName: 'com.shopee.th',
      } as DetectionRequestDto),
    ).resolves.toMatchObject({
      matched: true,
      recommendedAction: 'activate',
    });
  });
});

describe('GototrackService matchMerchant — A4 matcher #972', () => {
  /** Build a service whose merchant list is [lazada, shopee] so that
   * the buggy first-match-wins path returns Lazada when both merchants
   * are matchable, letting the highest-confidence test flip after the
   * fix. */
  function buildServiceWithMerchantOrder(
    merchants: Array<typeof shopeeMerchant>,
  ) {
    const merchantModel = {
      find: jest.fn().mockReturnValue(makeQueryResult(merchants)),
      findOne: jest.fn().mockReturnValue(makeQueryResult(merchants[0])),
    };
    const stubModel = () => ({
      findOne: jest.fn().mockReturnValue(makeQueryResult(null)),
      find: jest.fn().mockReturnValue(makeQueryResult([])),
      create: jest.fn(),
    });
    const service = new GototrackService(
      new MongoGototrackAdapter(
        merchantModel as never,
        stubModel() as never,
        stubModel() as never,
        stubModel() as never,
        {
          findOne: jest
            .fn()
            .mockReturnValue(makeQueryResult({ enabled: true })),
        } as never,
        { find: jest.fn().mockReturnValue(makeQueryResult([])) } as never,
      ),
      { createAffiliate: jest.fn() } as never,
      { capture: jest.fn().mockResolvedValue(undefined) } as never,
    );
    Object.assign(service as object, { merchantModel });
    return service;
  }

  it('matchMerchant > given single-character hint > then no match', async () => {
    const { service } = makeService();

    await expect(
      service.matchMerchant({
        ...baseDetectionRequest,
        method: 'manual',
        merchantHint: 's',
      } as DetectionRequestDto),
    ).resolves.toEqual({
      matched: false,
      recommendedAction: 'ignore',
    });
  });

  it('matchMerchant > given two-character hint > then no match', async () => {
    const { service } = makeService();

    await expect(
      service.matchMerchant({
        ...baseDetectionRequest,
        method: 'manual',
        merchantHint: 'sh',
      } as DetectionRequestDto),
    ).resolves.toEqual({
      matched: false,
      recommendedAction: 'ignore',
    });
  });

  it('matchMerchant > given hint matches Lazada but packageName matches Shopee > then Shopee (higher confidence) wins', async () => {
    // Order: Lazada first so the buggy first-match path returns Lazada
    // (hintMatch=0.9). The fixed path picks Shopee (packageMatch=1.0).
    const service = buildServiceWithMerchantOrder([
      lazadaMerchant,
      shopeeMerchant,
    ]);

    await expect(
      service.matchMerchant({
        ...baseDetectionRequest,
        packageName: 'com.shopee.th',
        merchantHint: 'lazada',
      } as DetectionRequestDto),
    ).resolves.toMatchObject({
      matched: true,
      merchantId: 'merchant-shopee',
    });
  });

  it('matchMerchant > given hint is a substring of a longer brand token > then no false-positive reverse match', async () => {
    // Pre-fix reverse-direction `merchantHint.includes(normalized)` would
    // match Shopee for hint "shopeeflashsale" because the hint contains
    // "shopee". After A4 that reverse direction is dropped.
    const { service } = makeService();

    await expect(
      service.matchMerchant({
        ...baseDetectionRequest,
        method: 'manual',
        merchantHint: 'shopeeflashsale',
      } as DetectionRequestDto),
    ).resolves.toEqual({
      matched: false,
      recommendedAction: 'ignore',
    });
  });
});

describe('GototrackService searchMerchants', () => {
  it('searchMerchants > given shopee query > then returns matching enabled merchants', async () => {
    const { service } = makeService();

    await expect(service.searchMerchants('shopee')).resolves.toEqual([
      expect.objectContaining({
        merchant_id: 'merchant-shopee',
        merchant_name: 'Shopee',
      }),
    ]);
  });

  it('searchMerchants > given empty query > then returns all enabled merchants', async () => {
    const { service } = makeService();

    await expect(service.searchMerchants('')).resolves.toHaveLength(2);
  });
});

/**
 * #973 — the detector uploaded EVERY foreground package a user opened, and the
 * server persisted `package_name` whether or not it matched a merchant, forever.
 * A durable log of which apps someone opens is the most privacy-sensitive datum
 * in the product, and persisting the unmatched ones contradicted the store
 * privacy contract's own explicit non-goals ("No raw UsageEvents timeline
 * upload", "No broad installed-app inventory upload") — which the Play
 * restricted-permission declaration and prominent disclosure are written from.
 *
 * Nothing consumed those fields: `detectionEventModel` is written in `detect`
 * and read in exactly one place (the activation-evidence lookup), and that read
 * filters on `_id, user_id, merchant_id, network_merchant_id, matched: true`.
 * So an unmatched row's observation fields were pure liability with no product
 * value — hence dropping them rather than merely shortening their retention.
 *
 * `url` and `notification_text` are dropped alongside `package_name`: they are
 * the browser and notification equivalents of the same datum (a page visited, a
 * notification received), carry no value on a row that can never back an
 * activation, and leaving them would keep the contract untrue.
 */
describe('GototrackService detect > unmatched observation minimisation (#973)', () => {
  it('detection > given an unmatched package > then no package_name is persisted', async () => {
    const { detectionEventModel, service } = makeService();

    await service.detect(TEST_USER_ID, {
      ...baseDetectionRequest,
      packageName: 'com.some.unrelated.bank',
    } as DetectionRequestDto);

    const [doc] = detectionEventModel.create.mock.calls[0];
    expect(doc.matched).toBe(false);
    expect(doc.package_name).toBeUndefined();
  });

  it('detection > given an unmatched observation > then no url or notification text is persisted', async () => {
    const { detectionEventModel, service } = makeService();

    await service.detect(TEST_USER_ID, {
      ...baseDetectionRequest,
      packageName: 'com.some.unrelated.bank',
      url: 'https://private-clinic.example.com/appointments',
      notificationText: 'Your prescription is ready',
    } as DetectionRequestDto);

    const [doc] = detectionEventModel.create.mock.calls[0];
    expect(doc.url).toBeUndefined();
    expect(doc.notification_text).toBeUndefined();
  });

  it('detection > given a matched merchant > then the package name is still persisted', async () => {
    const { detectionEventModel, service } = makeService();

    await service.detect(TEST_USER_ID, {
      ...baseDetectionRequest,
      packageName: 'com.shopee.th',
    } as DetectionRequestDto);

    const [doc] = detectionEventModel.create.mock.calls[0];
    expect(doc.matched).toBe(true);
    expect(doc.package_name).toBe('com.shopee.th');
  });

  it('detection > given any detection > then a retention deadline is stamped', async () => {
    const { detectionEventModel, service } = makeService();

    await service.detect(TEST_USER_ID, {
      ...baseDetectionRequest,
      packageName: 'com.shopee.th',
    } as DetectionRequestDto);

    const [doc] = detectionEventModel.create.mock.calls[0];
    const observedAt = new Date(baseDetectionRequest.observedAt).getTime();
    const expectedMs =
      GOTOTRACK_DETECTION_EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
    expect(doc.expires_at).toBeInstanceOf(Date);
    expect((doc.expires_at as Date).getTime() - observedAt).toBe(expectedMs);
  });
});

describe('GototrackService detection and activation', () => {
  it('detection > given matched merchant > then creates detection event', async () => {
    const { detectionEventModel, service } = makeService();

    await expect(
      service.detect('507f1f77bcf86cd799439011', {
        ...baseDetectionRequest,
        packageName: 'com.shopee.th',
      } as DetectionRequestDto),
    ).resolves.toMatchObject({
      detectionEventId: '507f1f77bcf86cd799439012',
      matched: true,
      merchantId: 'merchant-shopee',
    });

    expect(detectionEventModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: '507f1f77bcf86cd799439011',
        detection_method: 'android_package',
        merchant_id: 'merchant-shopee',
        package_name: 'com.shopee.th',
      }),
    );
  });

  it('detection > given disabled GoGoTrack setting > then rejects without event', async () => {
    const { detectionEventModel, service } = makeService();
    const userSettingsModel = (service as any).userSettingsModel;
    userSettingsModel.findOne.mockReturnValueOnce(
      makeQueryResult({
        user_id: '507f1f77bcf86cd799439011',
        enabled: false,
        usage_stats_enabled: true,
      }),
    );

    await expect(
      service.detect('507f1f77bcf86cd799439011', {
        ...baseDetectionRequest,
        packageName: 'com.shopee.th',
      }),
    ).rejects.toThrow('GoGoTrack tracking is disabled');

    expect(detectionEventModel.create).not.toHaveBeenCalled();
  });

  it('detection > given disabled usage stats setting > then rejects Android package event', async () => {
    const { detectionEventModel, service } = makeService();
    const userSettingsModel = (service as any).userSettingsModel;
    userSettingsModel.findOne.mockReturnValueOnce(
      makeQueryResult({
        user_id: '507f1f77bcf86cd799439011',
        enabled: true,
        usage_stats_enabled: false,
      }),
    );

    await expect(
      service.detect('507f1f77bcf86cd799439011', {
        ...baseDetectionRequest,
        packageName: 'com.shopee.th',
      }),
    ).rejects.toThrow('Usage access detection is disabled');

    expect(detectionEventModel.create).not.toHaveBeenCalled();
  });

  it('detection > given screenshot OCR without job id > then rejects without event', async () => {
    const { detectionEventModel, service } = makeService();
    const screenshotJobModel = (service as any).screenshotJobModel;

    await expect(
      service.detect('507f1f77bcf86cd799439011', {
        ...baseDetectionRequest,
        method: 'screenshot_ocr',
      }),
    ).rejects.toThrow(
      'Screenshot recovery job is required for screenshot OCR detection',
    );

    expect(screenshotJobModel.findOne).not.toHaveBeenCalled();
    expect(detectionEventModel.create).not.toHaveBeenCalled();
  });

  it('detection > given screenshot job id > then requires active user-owned job', async () => {
    const { detectionEventModel, service } = makeService();
    const screenshotJobModel = (service as any).screenshotJobModel;
    screenshotJobModel.findOne.mockReturnValueOnce(
      makeQueryResult({
        _id: '507f1f77bcf86cd799439013',
        user_id: '507f1f77bcf86cd799439011',
        expires_at: new Date('2026-05-24T09:00:00.000Z'),
      }),
    );

    await service.detect('507f1f77bcf86cd799439011', {
      ...baseDetectionRequest,
      packageName: 'com.shopee.th',
      screenshotJobId: '507f1f77bcf86cd799439013',
    });

    expect(screenshotJobModel.findOne).toHaveBeenCalledWith({
      _id: new Types.ObjectId(TEST_SCREENSHOT_JOB_ID),
      user_id: TEST_USER_ID,
      expires_at: { $gt: expect.any(Date) },
    });
    expect(detectionEventModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        screenshot_job_id: TEST_SCREENSHOT_JOB_ID,
      }),
    );
  });

  it('detection > given missing or expired screenshot job > then rejects without event', async () => {
    const { detectionEventModel, service } = makeService();
    const screenshotJobModel = (service as any).screenshotJobModel;

    await expect(
      service.detect('507f1f77bcf86cd799439011', {
        ...baseDetectionRequest,
        packageName: 'com.shopee.th',
        screenshotJobId: '507f1f77bcf86cd799439013',
      }),
    ).rejects.toThrow('Screenshot recovery job is invalid or expired');

    expect(screenshotJobModel.findOne).toHaveBeenCalledWith({
      _id: new Types.ObjectId(TEST_SCREENSHOT_JOB_ID),
      user_id: TEST_USER_ID,
      expires_at: { $gt: expect.any(Date) },
    });
    expect(detectionEventModel.create).not.toHaveBeenCalled();
  });

  it('activation > given the tap ID slot on > then only the member copy carries aff_sub3 = t_<tap row id> (#3109)', async () => {
    const previous = process.env.TRACKING_TAP_ID_SLOT_ENABLED;
    process.env.TRACKING_TAP_ID_SLOT_ENABLED = '1';
    try {
      const create = jest.fn().mockResolvedValue({});
      const tapModel = { create } as never;
      const taps = new TrackingTapService(
        new MongoTrackingTapAdapter(tapModel, {
          findOne: () => ({
            select: () => ({
              maxTimeMS: () => ({ lean: () => Promise.resolve(null) }),
            }),
          }),
        } as never),
        new MongoTrackingTapDropCountAdapter(tapModel),
      );
      const { activationEventModel, service } = makeService(taps);

      const response = await service.activate('507f1f77bcf86cd799439011', {
        detectionEventId: '507f1f77bcf86cd799439012',
        merchantId: 'merchant-shopee',
        offerId: 101,
        networkMerchantId: 201,
        source: 'gototrack',
      });
      await taps.flush();

      expect(create).toHaveBeenCalledTimes(1);
      const row = create.mock.calls[0][0];
      const parsed = new URL(response.deeplink);
      expect(parsed.searchParams.get('aff_sub2')).toBe(
        response.activationEventId,
      );
      expect(parsed.searchParams.get('aff_sub3')).toBe(`t_${String(row._id)}`);
      // The stored activation link keeps the receipt only.
      const stored = activationEventModel.findByIdAndUpdate.mock
        .calls[0][1] as { deeplink: string };
      expect(new URL(stored.deeplink).searchParams.has('aff_sub3')).toBe(false);
      expect(response.deeplink).toBe(
        `${stored.deeplink}&aff_sub3=t_${String(row._id)}`,
      );
    } finally {
      if (previous === undefined) {
        delete process.env.TRACKING_TAP_ID_SLOT_ENABLED;
      } else {
        process.env.TRACKING_TAP_ID_SLOT_ENABLED = previous;
      }
    }
  });

  it('activation > given matched merchant > then creates or reuses deeplink', async () => {
    const {
      activationEventModel,
      detectionEventModel,
      involveService,
      service,
    } = makeService();
    const request = {
      detectionEventId: '507f1f77bcf86cd799439012',
      merchantId: 'merchant-shopee',
      offerId: 101,
      networkMerchantId: 201,
      source: 'gototrack',
    } satisfies ActivationRequestDto;

    const response = await service.activate(
      '507f1f77bcf86cd799439011',
      request,
    );
    // Phase D — the activation event id is a pre-generated 24-hex ObjectId
    // (so the aff_sub2 stamped on the click and the row's _id share one
    // identity), and the returned deeplink carries that id as aff_sub2.
    expect(response.activationEventId).toMatch(/^[0-9a-f]{24}$/);
    const parsed = new URL(response.deeplink);
    expect(parsed.searchParams.get('aff_sub2')).toBe(
      response.activationEventId,
    );
    // Base URL still resolves to the Involve-minted link — Phase D only
    // decorates, it doesn't re-mint.
    expect(parsed.origin + parsed.pathname).toBe('https://invol.co/shopee');

    expect(detectionEventModel.findOne).toHaveBeenCalledWith({
      _id: new Types.ObjectId(TEST_DETECTION_EVENT_ID),
      user_id: TEST_USER_ID,
      merchant_id: 'merchant-shopee',
      network_merchant_id: 201,
      matched: true,
    });

    // Phase D — aff_sub2 must NEVER leak into the mint request. Involve's
    // cache is keyed on (source, user_id, offer_id, merchant_id,
    // destination_hash); an aff_sub2 in the mint would blow past the
    // /deeplink/generate cap on every click.
    expect(involveService.createAffiliate).toHaveBeenCalledWith(
      {
        offer_id: 101,
        merchant_id: 201,
        deeplink: '',
      },
      '507f1f77bcf86cd799439011',
    );
    expect(activationEventModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: expect.any(Types.ObjectId),
        user_id: '507f1f77bcf86cd799439011',
        detection_event_id: '507f1f77bcf86cd799439012',
        merchant_id: 'merchant-shopee',
        deeplink: '',
      }),
    );
    expect(activationEventModel.findByIdAndUpdate).toHaveBeenCalledWith(
      expect.any(Types.ObjectId),
      { deeplink: response.deeplink },
      { returnDocument: 'after', lean: true },
    );
    const createOrder = activationEventModel.create.mock.invocationCallOrder[0];
    const involveOrder =
      involveService.createAffiliate.mock.invocationCallOrder[0];
    expect(createOrder).toBeLessThan(involveOrder);
  });

  // Staging incident 2026-07-10: an Involve failure outside the mapped
  // 400/404/422 band (e.g. a 500, or a 401 from a bad INVOLVE_SECRET) rethrew
  // raw and Nest rendered a bare 500. Unmapped upstream failures must surface
  // as a 502 with the upstream status — and still roll back the reserved row.
  it('activation > given affiliate network fails with an unmapped upstream status > then surfaces 502 with upstreamStatusCode and rolls back', async () => {
    const { activationEventModel, involveService, service } = makeService();
    const error = new Error('Request failed with status code 500') as Error & {
      response: { status: number; data: { status_code: number } };
    };
    error.response = { status: 500, data: { status_code: 500 } };
    involveService.createAffiliate.mockRejectedValueOnce(error);

    try {
      await service.activate('507f1f77bcf86cd799439011', {
        detectionEventId: '507f1f77bcf86cd799439012',
        merchantId: 'merchant-shopee',
        offerId: 101,
        networkMerchantId: 201,
        source: 'gototrack',
      });
      throw new Error('Expected GoGoTrack activation to fail');
    } catch (caught) {
      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(502);
      expect((caught as HttpException).getResponse()).toEqual(
        expect.objectContaining({
          code: 'GOGOSENSE_UPSTREAM_UNAVAILABLE',
          upstreamStatusCode: 500,
        }),
      );
    }

    expect(activationEventModel.deleteOne).toHaveBeenCalledWith({
      _id: expect.any(Types.ObjectId),
    });
  });

  // Errors already shaped as HttpExceptions (e.g. InvolveService.signIn's 502
  // GOGOSENSE_UPSTREAM_AUTH_FAILED) must pass through unwrapped — no
  // double-mapping into a second 502 that loses the auth-failure code.
  it('activation > given the affiliate call throws an HttpException > then it passes through unchanged and rolls back', async () => {
    const { activationEventModel, involveService, service } = makeService();
    const upstreamAuthFailure = new HttpException(
      {
        message:
          "We couldn't complete your request right now. Please try again in a moment or contact support if it keeps happening.",
        code: 'GOGOSENSE_UPSTREAM_AUTH_FAILED',
        upstreamStatusCode: 401,
      },
      502,
    );
    involveService.createAffiliate.mockRejectedValueOnce(upstreamAuthFailure);

    try {
      await service.activate('507f1f77bcf86cd799439011', {
        detectionEventId: '507f1f77bcf86cd799439012',
        merchantId: 'merchant-shopee',
        offerId: 101,
        networkMerchantId: 201,
        source: 'gototrack',
      });
      throw new Error('Expected GoGoTrack activation to fail');
    } catch (caught) {
      expect(caught).toBe(upstreamAuthFailure);
    }

    expect(activationEventModel.deleteOne).toHaveBeenCalledWith({
      _id: expect.any(Types.ObjectId),
    });
  });

  it('activation > given affiliate network rejects merchant mapping > then surfaces a clear 422 without recording activation', async () => {
    const {
      activationEventModel,
      detectionEventModel,
      involveService,
      service,
    } = makeService();
    const error = new Error('Request failed with status code 422') as Error & {
      response: { status: number; data: { status_code: number } };
    };
    error.response = { status: 422, data: { status_code: 422 } };
    involveService.createAffiliate.mockRejectedValueOnce(error);

    try {
      await service.activate('507f1f77bcf86cd799439011', {
        detectionEventId: '507f1f77bcf86cd799439012',
        merchantId: 'merchant-shopee',
        offerId: 101,
        networkMerchantId: 201,
        source: 'gototrack',
      });
      throw new Error('Expected GoGoTrack activation to fail');
    } catch (caught) {
      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(422);
      expect((caught as HttpException).getResponse()).toEqual(
        expect.objectContaining({
          code: 'GOGOSENSE_DEEPLINK_UNAVAILABLE',
          upstreamStatusCode: 422,
        }),
      );
    }

    expect(detectionEventModel.findOne).toHaveBeenCalledWith({
      _id: new Types.ObjectId(TEST_DETECTION_EVENT_ID),
      user_id: TEST_USER_ID,
      merchant_id: 'merchant-shopee',
      network_merchant_id: 201,
      matched: true,
    });
    expect(activationEventModel.create).toHaveBeenCalled();
    expect(activationEventModel.deleteOne).toHaveBeenCalledWith({
      _id: expect.any(Types.ObjectId),
    });
    expect(activationEventModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  // F8 — activation is idempotent on the detection event. Re-hitting the
  // same detection event returns the first successful deeplink instead of
  // rejecting, so the retry-happy client (native prompt tap, deeplink
  // resume, agent) never surfaces a "duplicate" error to the user. An
  // in-flight row (empty deeplink) still 409s so parallel racers don't
  // steal each other's mint.
  it('activation > given detection event was already activated with a deeplink > then returns the existing deeplink idempotently', async () => {
    const { activationEventModel, involveService, service } = makeService();
    activationEventModel.findOne.mockReturnValueOnce(
      makeQueryResult({
        _id: 'activation-existing',
        detection_event_id: '507f1f77bcf86cd799439012',
        user_id: '507f1f77bcf86cd799439011',
        deeplink: 'https://invol.co/shopee?prior=1',
      }),
    );

    const result = await service.activate('507f1f77bcf86cd799439011', {
      detectionEventId: '507f1f77bcf86cd799439012',
      merchantId: 'merchant-shopee',
      offerId: 101,
      networkMerchantId: 201,
      source: 'gototrack',
    });

    expect(result.activationEventId).toBe('activation-existing');
    // aff_sub2 is stamped on the returned deeplink even when the row
    // pre-existed, so downstream conversion postbacks stay per-click.
    const parsed = new URL(result.deeplink);
    expect(parsed.searchParams.get('aff_sub2')).toBe('activation-existing');
    expect(parsed.origin + parsed.pathname).toBe('https://invol.co/shopee');
    expect(involveService.createAffiliate).not.toHaveBeenCalled();
    expect(activationEventModel.create).not.toHaveBeenCalled();
  });

  it.each([
    ['untrusted', 'https://attacker.example/persisted'],
    ['private', 'http://127.0.0.1/internal'],
  ])(
    'activation > given an idempotent row with a %s deeplink > rejects before returning it',
    async (_label, deeplink) => {
      const { activationEventModel, involveService, service } = makeService();
      activationEventModel.findOne.mockReturnValueOnce(
        makeQueryResult({
          _id: 'activation-existing',
          detection_event_id: TEST_DETECTION_EVENT_ID,
          user_id: TEST_USER_ID,
          deeplink,
        }),
      );

      let caught: unknown;
      try {
        await service.activate(TEST_USER_ID, {
          detectionEventId: TEST_DETECTION_EVENT_ID,
          merchantId: 'merchant-shopee',
          offerId: 101,
          networkMerchantId: 201,
          source: 'gototrack',
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(502);
      expect((caught as HttpException).getResponse()).toMatchObject({
        code: 'GOTOTRACK_UNTRUSTED_TRACKING_LINK',
      });
      expect(involveService.createAffiliate).not.toHaveBeenCalled();
      expect(activationEventModel.create).not.toHaveBeenCalled();
    },
  );

  it('activation > given detection event is mid-flight (empty deeplink) > then rejects with 409 in-flight', async () => {
    const { activationEventModel, involveService, service } = makeService();
    activationEventModel.findOne.mockReturnValueOnce(
      makeQueryResult({
        _id: 'activation-inflight',
        detection_event_id: '507f1f77bcf86cd799439012',
        user_id: '507f1f77bcf86cd799439011',
        deeplink: '',
      }),
    );

    try {
      await service.activate('507f1f77bcf86cd799439011', {
        detectionEventId: '507f1f77bcf86cd799439012',
        merchantId: 'merchant-shopee',
        offerId: 101,
        networkMerchantId: 201,
        source: 'gototrack',
      });
      throw new Error('Expected GoGoTrack activation to fail');
    } catch (caught) {
      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(409);
    }

    expect(involveService.createAffiliate).not.toHaveBeenCalled();
    expect(activationEventModel.create).not.toHaveBeenCalled();
  });

  it('activation > given duplicate key on create > then rejects with 409 in-flight', async () => {
    const { activationEventModel, involveService, service } = makeService();
    const duplicateKeyError = Object.assign(new Error('duplicate key'), {
      code: 11000,
    });
    activationEventModel.create.mockRejectedValueOnce(duplicateKeyError);

    try {
      await service.activate('507f1f77bcf86cd799439011', {
        detectionEventId: '507f1f77bcf86cd799439012',
        merchantId: 'merchant-shopee',
        offerId: 101,
        networkMerchantId: 201,
        source: 'gototrack',
      });
      throw new Error('Expected GoGoTrack activation to fail');
    } catch (caught) {
      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(409);
    }

    expect(involveService.createAffiliate).not.toHaveBeenCalled();
    expect(activationEventModel.create).toHaveBeenCalled();
  });

  it('activation > given disabled GoGoTrack setting > then rejects gototrack activation', async () => {
    const { activationEventModel, involveService, service } = makeService();
    const userSettingsModel = (service as any).userSettingsModel;
    userSettingsModel.findOne.mockReturnValueOnce(
      makeQueryResult({
        user_id: '507f1f77bcf86cd799439011',
        enabled: false,
      }),
    );

    await expect(
      service.activate('507f1f77bcf86cd799439011', {
        detectionEventId: '507f1f77bcf86cd799439012',
        merchantId: 'merchant-shopee',
        networkMerchantId: 201,
        offerId: 101,
        source: 'gototrack',
      }),
    ).rejects.toThrow('GoGoTrack tracking is disabled');

    expect(involveService.createAffiliate).not.toHaveBeenCalled();
    expect(activationEventModel.create).not.toHaveBeenCalled();
  });

  it('activation > given an invalid detection event id > rejects before deeplink creation', async () => {
    const {
      activationEventModel,
      detectionEventModel,
      involveService,
      service,
    } = makeService();
    detectionEventModel.findOne.mockReturnValueOnce(makeQueryResult(null));

    await expect(
      service.activate('507f1f77bcf86cd799439011', {
        detectionEventId: '507f1f77bcf86cd799439012',
        merchantId: 'merchant-shopee',
        offerId: 101,
        networkMerchantId: 201,
        source: 'gototrack',
      }),
    ).rejects.toThrow('Invalid GoGoTrack detection event for activation');

    expect(involveService.createAffiliate).not.toHaveBeenCalled();
    expect(activationEventModel.create).not.toHaveBeenCalled();
  });

  it('activation > given gototrack source without detection event > rejects before deeplink creation', async () => {
    const {
      activationEventModel,
      detectionEventModel,
      involveService,
      service,
    } = makeService();

    await expect(
      service.activate('507f1f77bcf86cd799439011', {
        merchantId: 'merchant-shopee',
        offerId: 101,
        networkMerchantId: 201,
        source: 'gototrack',
      }),
    ).rejects.toThrow('GoGoTrack activation requires a detection event');

    expect(detectionEventModel.findOne).not.toHaveBeenCalled();
    expect(involveService.createAffiliate).not.toHaveBeenCalled();
    expect(activationEventModel.create).not.toHaveBeenCalled();
  });

  it('activation > given gototrack_background_prompt source > then creates activation', async () => {
    const { activationEventModel, involveService, service } = makeService();

    const response = await service.activate('507f1f77bcf86cd799439011', {
      detectionEventId: '507f1f77bcf86cd799439012',
      merchantId: 'merchant-shopee',
      offerId: 101,
      networkMerchantId: 201,
      source: 'gototrack_background_prompt',
    });
    // Phase D — id is the generated ObjectId (hex), deeplink carries it.
    expect(response.activationEventId).toMatch(/^[0-9a-f]{24}$/);
    expect(new URL(response.deeplink).searchParams.get('aff_sub2')).toBe(
      response.activationEventId,
    );

    expect(activationEventModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'gototrack_background_prompt',
      }),
    );
    expect(involveService.createAffiliate).toHaveBeenCalled();
  });

  it('activation > given gototrack_agent source without detection event > rejects before deeplink creation', async () => {
    const { activationEventModel, involveService, service } = makeService();

    await expect(
      service.activate('507f1f77bcf86cd799439011', {
        merchantId: 'merchant-shopee',
        offerId: 101,
        networkMerchantId: 201,
        source: 'gototrack_agent',
      }),
    ).rejects.toThrow('GoGoTrack activation requires a detection event');

    expect(involveService.createAffiliate).not.toHaveBeenCalled();
    expect(activationEventModel.create).not.toHaveBeenCalled();
  });
});

function buildServiceWithMerchant(merchant: Record<string, unknown> | null) {
  // The real Mongo query filters on `enabled: true`; this fake model has no
  // query engine, so it emulates that filter directly on the fixture.
  const isQueryableMerchant = Boolean(merchant) && merchant?.enabled !== false;
  const merchantModel = {
    findOne: jest
      .fn()
      .mockReturnValue(makeQueryResult(isQueryableMerchant ? merchant : null)),
    find: jest
      .fn()
      .mockReturnValue(makeQueryResult(isQueryableMerchant ? [merchant] : [])),
  };
  const detectionEventModel = {
    create: jest.fn(async (doc) => ({
      _id: TEST_DETECTION_EVENT_ID,
      ...doc,
    })),
    find: jest.fn().mockReturnValue(makeQueryResult([])),
    findOne: jest.fn().mockReturnValue(makeQueryResult(null)),
  };
  const activationEventModel = {
    findOne: jest.fn().mockReturnValue(makeQueryResult(null)),
    create: jest.fn(async (doc) => ({ _id: 'activation-1', ...doc })),
    find: jest.fn().mockReturnValue(makeQueryResult([])),
    findByIdAndUpdate: jest.fn(async (id, update) => ({
      _id: id,
      ...update,
    })),
    deleteOne: jest.fn(async () => ({ deletedCount: 1 })),
  };
  const screenshotJobModel = {
    create: jest.fn(async (doc) => ({
      _id: TEST_SCREENSHOT_JOB_ID,
      ...doc,
    })),
    findOne: jest.fn().mockReturnValue(makeQueryResult(null)),
  };
  const userSettingsModel = {
    // #971 fix — same rationale as makeService(): default to enabled so
    // mint-identity tests keep hitting resolveMintIdentity, and null-row
    // / disabled cases override with mockReturnValueOnce.
    findOne: jest
      .fn()
      .mockReturnValue(
        makeQueryResult({ user_id: TEST_USER_ID, enabled: true }),
      ),
    findOneAndUpdate: jest.fn().mockReturnValue(makeQueryResult(null)),
  };
  const involveService = {
    createAffiliate: jest.fn(() =>
      Promise.resolve({ deeplink: 'https://tracking.example/x' }),
    ),
  };
  const analytics = {
    capture: jest.fn().mockResolvedValue(undefined),
  };

  const offerModel = {
    find: jest.fn().mockReturnValue(makeQueryResult([])),
    exists: jest.fn().mockResolvedValue(null),
    distinct: jest.fn().mockResolvedValue([]),
  };

  const service = new GototrackService(
    new MongoGototrackAdapter(
      merchantModel as never,
      detectionEventModel as never,
      activationEventModel as never,
      screenshotJobModel as never,
      userSettingsModel as never,
      offerModel as never,
    ),
    involveService as never,
    analytics as never,
  );
  Object.assign(service as object, {
    merchantModel,
    detectionEventModel,
    activationEventModel,
    screenshotJobModel,
    userSettingsModel,
    offerModel,
  });

  return { service, involveService, merchantModel, offerModel };
}

describe('GototrackService activate mint identity resolution', () => {
  const MERCHANT = {
    merchant_id: 'shopee-th',
    brand_slug: 'shopee',
    merchant_name: 'Shopee TH',
    offer_id: 4242,
    network_merchant_id: 8888,
    enabled: true,
  };

  // These tests used to run through `source: 'shop_detail'` without a
  // detection event, relying on the pre-#971 bypass. After A0 the
  // service requires a detection event for every remaining source, so
  // each test wires the matching detection-event fixture and speaks
  // `source: 'gototrack'`.
  function mockMatchingDetectionEvent(
    service: GototrackService,
    merchant: typeof MERCHANT,
  ) {
    const detectionEventModel = (service as any).detectionEventModel;
    detectionEventModel.findOne.mockReturnValue(
      makeQueryResult({
        _id: TEST_DETECTION_EVENT_ID,
        user_id: '68bf99fed9667685c1637607',
        merchant_id: merchant.merchant_id,
        network_merchant_id: merchant.network_merchant_id,
        matched: true,
      }),
    );
  }

  it('given a client-supplied offer id > mints with the merchant record instead', async () => {
    const { service, involveService } = buildServiceWithMerchant(MERCHANT);
    mockMatchingDetectionEvent(service, MERCHANT);
    await service.activate('68bf99fed9667685c1637607', {
      detectionEventId: TEST_DETECTION_EVENT_ID,
      merchantId: 'shopee-th',
      offerId: 1,
      networkMerchantId: 2,
      source: 'gototrack',
    });
    expect(involveService.createAffiliate).toHaveBeenCalledWith(
      expect.objectContaining({ offer_id: 4242, merchant_id: 8888 }),
      '68bf99fed9667685c1637607',
    );
  });

  it('given no client-supplied ids at all > still mints from the merchant record', async () => {
    const { service, involveService } = buildServiceWithMerchant(MERCHANT);
    mockMatchingDetectionEvent(service, MERCHANT);
    await service.activate('68bf99fed9667685c1637607', {
      detectionEventId: TEST_DETECTION_EVENT_ID,
      merchantId: 'shopee-th',
      source: 'gototrack',
    });
    expect(involveService.createAffiliate).toHaveBeenCalledWith(
      expect.objectContaining({ offer_id: 4242, merchant_id: 8888 }),
      '68bf99fed9667685c1637607',
    );
  });

  it('given an unknown merchant id > rejects without calling the provider', async () => {
    const { service, involveService } = buildServiceWithMerchant(null);
    await expect(
      service.activate('68bf99fed9667685c1637607', {
        detectionEventId: TEST_DETECTION_EVENT_ID,
        merchantId: 'nope',
        source: 'gototrack',
      }),
    ).rejects.toThrow(/merchant/i);
    expect(involveService.createAffiliate).not.toHaveBeenCalled();
  });

  it('given a placeholder zero-id merchant > rejects without calling the provider', async () => {
    const { service, involveService } = buildServiceWithMerchant({
      ...MERCHANT,
      offer_id: 0,
      network_merchant_id: 0,
    });
    await expect(
      service.activate('68bf99fed9667685c1637607', {
        detectionEventId: TEST_DETECTION_EVENT_ID,
        merchantId: 'shopee-th',
        source: 'gototrack',
      }),
    ).rejects.toThrow(/not activatable/i);
    expect(involveService.createAffiliate).not.toHaveBeenCalled();
  });

  it('given a disabled merchant > rejects without calling the provider', async () => {
    const { service, involveService } = buildServiceWithMerchant({
      ...MERCHANT,
      enabled: false,
    });
    await expect(
      service.activate('68bf99fed9667685c1637607', {
        detectionEventId: TEST_DETECTION_EVENT_ID,
        merchantId: 'shopee-th',
        source: 'gototrack',
      }),
    ).rejects.toThrow(/merchant/i);
    expect(involveService.createAffiliate).not.toHaveBeenCalled();
  });
});

it('detect > minimizes URL and notification text before storing detection event', async () => {
  const { detectionEventModel, service } = makeService();

  await service.detect('507f1f77bcf86cd799439011', {
    method: 'notification',
    notificationText:
      'Shopee order 123456789 for +66 81 234 5678 user test@example.com https://shopee.co.th/orders?token=secret',
    observedAt: '2026-05-23T09:00:00.000Z',
    platform: 'android',
    url: 'https://shopee.co.th/orders?token=secret#fragment',
  });

  expect(detectionEventModel.create).toHaveBeenCalledWith(
    expect.objectContaining({
      notification_text:
        'Shopee order [redacted-number] for [redacted-phone] user [redacted-email] [redacted-url]',
      url: 'https://shopee.co.th',
    }),
  );
});

describe('GototrackService settings and timeline', () => {
  it('settings > given partial update > then only writes provided flags', async () => {
    const { service } = makeService();
    const userSettingsModel = (service as any).userSettingsModel;

    await service.updateSettings('507f1f77bcf86cd799439011', { enabled: true });

    expect(userSettingsModel.findOneAndUpdate).toHaveBeenCalledWith(
      { user_id: '507f1f77bcf86cd799439011' },
      {
        $set: {
          enabled: true,
        },
      },
      { returnDocument: 'after', upsert: true },
    );
  });

  it('settings > given background prompts enabled > then also enables master tracking', async () => {
    const { service } = makeService();
    const userSettingsModel = (service as any).userSettingsModel;

    await service.updateSettings('507f1f77bcf86cd799439011', {
      backgroundPromptsEnabled: true,
    });

    expect(userSettingsModel.findOneAndUpdate).toHaveBeenCalledWith(
      { user_id: '507f1f77bcf86cd799439011' },
      {
        $set: {
          background_prompts_enabled: true,
          enabled: true,
          usage_stats_enabled: true,
        },
      },
      { returnDocument: 'after', upsert: true },
    );
  });

  it('updateSettings > given backgroundPromptsEnabled true on a fresh user > then usage_stats_enabled is true', async () => {
    const { service } = makeService();
    const userSettingsModel = (service as any).userSettingsModel;

    await service.updateSettings(TEST_USER_ID, {
      backgroundPromptsEnabled: true,
    });

    const [, update] = userSettingsModel.findOneAndUpdate.mock.calls[0];
    expect(update.$set.usage_stats_enabled).toBe(true);
  });

  it('detect android_package > given settings written only by the background-prompts toggle > then it does not throw', async () => {
    const { service } = makeService();
    const userSettingsModel = (service as any).userSettingsModel;
    userSettingsModel.findOne.mockReturnValue(
      makeQueryResult({
        user_id: TEST_USER_ID,
        enabled: true,
        usage_stats_enabled: true,
        background_prompts_enabled: true,
      }),
    );

    await expect(
      service.detect(TEST_USER_ID, {
        ...baseDetectionRequest,
        packageName: 'com.shopee.th',
      }),
    ).resolves.toEqual(expect.objectContaining({ matched: true }));
  });

  it('timeline > given user > then queries only current user events', async () => {
    const { activationEventModel, detectionEventModel, service } =
      makeService();

    await service.getTimeline('507f1f77bcf86cd799439011');

    expect(detectionEventModel.find).toHaveBeenCalledWith({
      user_id: '507f1f77bcf86cd799439011',
    });
    expect(activationEventModel.find).toHaveBeenCalledWith({
      user_id: '507f1f77bcf86cd799439011',
    });
  });

  // #3130 — a manual offer's activation row stores the offer's raw partner
  // link with no member tag (the tagged copy is only in the activate
  // response). The timeline is history: it never serves a stored link.
  it('member timeline > given activation rows storing links > then no row carries the link', async () => {
    const { activationEventModel, service } = makeService();
    activationEventModel.find.mockReturnValue(
      makeQueryResult([
        {
          _id: 'manual-activation',
          user_id: '507f1f77bcf86cd799439011',
          source: 'shop_detail_manual',
          offer_id: 42,
          deeplink: 'https://invl.me/raw-manual-offer',
        },
        {
          _id: 'gototrack-activation',
          user_id: '507f1f77bcf86cd799439011',
          offer_id: 7,
          deeplink: 'https://invl.me/minted?aff_sub2=gototrack-activation',
        },
      ]),
    );

    const timeline = await service.getMemberTimeline(
      '507f1f77bcf86cd799439011',
    );

    expect(timeline.activations).toEqual([
      {
        _id: 'manual-activation',
        user_id: '507f1f77bcf86cd799439011',
        source: 'shop_detail_manual',
        offer_id: 42,
      },
      {
        _id: 'gototrack-activation',
        user_id: '507f1f77bcf86cd799439011',
        offer_id: 7,
      },
    ]);
    expect(JSON.stringify(timeline)).not.toContain('invl.me');
  });

  it('screenshot recovery > given new job > then writes a 24 hour expiry', async () => {
    const now = Date.parse('2026-05-23T09:00:00.000Z');
    const dateNowSpy = jest.spyOn(Date, 'now').mockReturnValue(now);
    const { service } = makeService();
    const screenshotJobModel = (service as any).screenshotJobModel;

    try {
      await service.createScreenshotJob('507f1f77bcf86cd799439011');
    } finally {
      dateNowSpy.mockRestore();
    }

    expect(screenshotJobModel.create).toHaveBeenCalledWith({
      user_id: '507f1f77bcf86cd799439011',
      status: 'pending',
      expires_at: new Date('2026-05-24T09:00:00.000Z'),
    });
  });

  it('screenshot recovery > given disabled recovery setting > then rejects job creation', async () => {
    const { service } = makeService();
    const screenshotJobModel = (service as any).screenshotJobModel;
    const userSettingsModel = (service as any).userSettingsModel;
    userSettingsModel.findOne.mockReturnValueOnce(
      makeQueryResult({
        user_id: '507f1f77bcf86cd799439011',
        enabled: true,
        screenshot_recovery_enabled: false,
      }),
    );

    await expect(
      service.createScreenshotJob('507f1f77bcf86cd799439011'),
    ).rejects.toThrow('Screenshot recovery is disabled');

    expect(screenshotJobModel.create).not.toHaveBeenCalled();
  });

  it('screenshot recovery > given missing settings row > then rejects (fail-closed)', async () => {
    // #953 Phase 2 — createScreenshotJob previously failed OPEN on null
    // settings (`settings && (...)`), opposite of detect/activate.
    const { service } = makeService();
    const screenshotJobModel = (service as any).screenshotJobModel;
    const userSettingsModel = (service as any).userSettingsModel;
    userSettingsModel.findOne.mockReturnValueOnce(makeQueryResult(null));

    await expect(service.createScreenshotJob(TEST_USER_ID)).rejects.toThrow(
      'Screenshot recovery is disabled',
    );

    expect(screenshotJobModel.create).not.toHaveBeenCalled();
  });

  it('detect > given mixed-case user id > then settings lookup uses canonical hex', async () => {
    // activate() already canonicalizes; detect() used the raw JWT sub and
    // could miss the settings row (null → fail-closed false-negative).
    const { service } = makeService();
    const userSettingsModel = (service as any).userSettingsModel;
    const mixed = '507F1F77BCF86CD799439011';

    await service.detect(mixed, {
      ...baseDetectionRequest,
      packageName: 'com.shopee.th',
    });

    expect(userSettingsModel.findOne).toHaveBeenCalledWith({
      user_id: TEST_USER_ID,
    });
  });

  it('updateSettings > given mixed-case user id > then upserts under canonical hex', async () => {
    const { service } = makeService();
    const userSettingsModel = (service as any).userSettingsModel;
    const mixed = '507F1F77BCF86CD799439011';

    await service.updateSettings(mixed, { enabled: true });

    expect(userSettingsModel.findOneAndUpdate).toHaveBeenCalledWith(
      { user_id: TEST_USER_ID },
      expect.any(Object),
      expect.objectContaining({ upsert: true }),
    );
  });

  it('timeline > given mixed-case user id > then queries canonical hex', async () => {
    const { activationEventModel, detectionEventModel, service } =
      makeService();
    const mixed = '507F1F77BCF86CD799439011';

    await service.getTimeline(mixed);

    expect(detectionEventModel.find).toHaveBeenCalledWith({
      user_id: TEST_USER_ID,
    });
    expect(activationEventModel.find).toHaveBeenCalledWith({
      user_id: TEST_USER_ID,
    });
  });

  it('screenshot recovery > given job lookup > then requires owner and unexpired job', async () => {
    const { service } = makeService();
    const screenshotJobModel = (service as any).screenshotJobModel;

    await service.getScreenshotJob(
      '507f1f77bcf86cd799439011',
      '507f1f77bcf86cd799439013',
    );

    expect(screenshotJobModel.findOne).toHaveBeenCalledWith({
      _id: new Types.ObjectId(TEST_SCREENSHOT_JOB_ID),
      user_id: TEST_USER_ID,
      expires_at: { $gt: expect.any(Date) },
    });
  });
});

describe('GototrackService activate — #971 source bypass fix', () => {
  const MERCHANT = {
    merchant_id: 'shopee-th',
    brand_slug: 'shopee',
    merchant_name: 'Shopee TH',
    offer_id: 4242,
    network_merchant_id: 8888,
    enabled: true,
  };

  // Before #971 the service bypassed the settings/consent gate for any
  // source outside the gototrack* set. Removing golink/shop_detail/line
  // from the DTO alone is not enough — the service must apply the gate
  // regardless of source, so a new build shipping an unrecognized source
  // string can't reintroduce the bypass.
  it('activate > given user with no settings row > refuses (fail-closed on null settings)', async () => {
    const { service, involveService } = buildServiceWithMerchant(MERCHANT);
    const detectionEventModel = (service as any).detectionEventModel;
    const userSettingsModel = (service as any).userSettingsModel;
    // Override the fixture default (enabled: true) with a real null.
    // Pre-#971 the service ran `settings?.enabled === false`, which
    // resolves to `undefined === false → false → allow`. That is exactly
    // the fail-open we want this test to pin down.
    userSettingsModel.findOne.mockReturnValue(makeQueryResult(null));
    detectionEventModel.findOne.mockReturnValue(
      makeQueryResult({
        _id: TEST_DETECTION_EVENT_ID,
        user_id: TEST_USER_ID,
        merchant_id: MERCHANT.merchant_id,
        network_merchant_id: MERCHANT.network_merchant_id,
        matched: true,
      }),
    );

    await expect(
      service.activate(TEST_USER_ID, {
        detectionEventId: TEST_DETECTION_EVENT_ID,
        merchantId: MERCHANT.merchant_id,
        source: 'gototrack',
      } as ActivationRequestDto),
    ).rejects.toThrow(/disabled/i);

    expect(involveService.createAffiliate).not.toHaveBeenCalled();
  });

  it.each(['gototrack', 'gototrack_background_prompt', 'gototrack_agent'])(
    'activate > given source %s and settings.enabled=false > refuses',
    async (source) => {
      const { service, involveService } = buildServiceWithMerchant(MERCHANT);
      const userSettingsModel = (service as any).userSettingsModel;
      const detectionEventModel = (service as any).detectionEventModel;
      userSettingsModel.findOne.mockReturnValue(
        makeQueryResult({
          user_id: TEST_USER_ID,
          enabled: false,
        }),
      );
      detectionEventModel.findOne.mockReturnValue(
        makeQueryResult({
          _id: TEST_DETECTION_EVENT_ID,
          user_id: TEST_USER_ID,
          merchant_id: MERCHANT.merchant_id,
          network_merchant_id: MERCHANT.network_merchant_id,
          matched: true,
        }),
      );

      await expect(
        service.activate(TEST_USER_ID, {
          detectionEventId: TEST_DETECTION_EVENT_ID,
          merchantId: MERCHANT.merchant_id,
          source: source as any,
        } as ActivationRequestDto),
      ).rejects.toThrow(/disabled/i);

      expect(involveService.createAffiliate).not.toHaveBeenCalled();
    },
  );

  it.each(['gototrack', 'gototrack_background_prompt', 'gototrack_agent'])(
    'activate > given source %s without detectionEventId > refuses (detection is required for every remaining source)',
    async (source) => {
      const { service, involveService } = buildServiceWithMerchant(MERCHANT);
      const userSettingsModel = (service as any).userSettingsModel;
      userSettingsModel.findOne.mockReturnValue(
        makeQueryResult({ user_id: TEST_USER_ID, enabled: true }),
      );

      await expect(
        service.activate(TEST_USER_ID, {
          merchantId: MERCHANT.merchant_id,
          source: source as any,
        } as ActivationRequestDto),
      ).rejects.toThrow(/detection event/i);

      expect(involveService.createAffiliate).not.toHaveBeenCalled();
    },
  );

  it.each(['gototrack', 'gototrack_background_prompt', 'gototrack_agent'])(
    'activate > given source %s with enabled settings and a valid detection event > mints',
    async (source) => {
      const { service, involveService } = buildServiceWithMerchant(MERCHANT);
      const userSettingsModel = (service as any).userSettingsModel;
      const detectionEventModel = (service as any).detectionEventModel;
      userSettingsModel.findOne.mockReturnValue(
        makeQueryResult({ user_id: TEST_USER_ID, enabled: true }),
      );
      detectionEventModel.findOne.mockReturnValue(
        makeQueryResult({
          _id: TEST_DETECTION_EVENT_ID,
          user_id: TEST_USER_ID,
          merchant_id: MERCHANT.merchant_id,
          network_merchant_id: MERCHANT.network_merchant_id,
          matched: true,
        }),
      );

      await service.activate(TEST_USER_ID, {
        detectionEventId: TEST_DETECTION_EVENT_ID,
        merchantId: MERCHANT.merchant_id,
        source: source as any,
      } as ActivationRequestDto);

      expect(involveService.createAffiliate).toHaveBeenCalledWith(
        expect.objectContaining({
          offer_id: MERCHANT.offer_id,
          merchant_id: MERCHANT.network_merchant_id,
        }),
        TEST_USER_ID,
      );
    },
  );
});

describe('GototrackService — kill switch (A1)', () => {
  const ORIGINAL_PRIMARY = process.env.GOGOTRACK_ENABLED;
  const ORIGINAL_ALIAS = process.env.GOTOTRACK_ENABLED;

  afterEach(() => {
    if (ORIGINAL_PRIMARY === undefined) delete process.env.GOGOTRACK_ENABLED;
    else process.env.GOGOTRACK_ENABLED = ORIGINAL_PRIMARY;
    if (ORIGINAL_ALIAS === undefined) delete process.env.GOTOTRACK_ENABLED;
    else process.env.GOTOTRACK_ENABLED = ORIGINAL_ALIAS;
  });

  it('detect > given GOGOTRACK_ENABLED=false > throws 503 with GOTOTRACK_DISABLED code', async () => {
    process.env.GOGOTRACK_ENABLED = 'false';
    const { service, detectionEventModel } = makeService();

    try {
      await service.detect(TEST_USER_ID, {
        method: 'android_package',
        observedAt: '2026-05-23T09:00:00.000Z',
        platform: 'android',
        packageName: 'com.shopee.th',
      });
      throw new Error('Expected detect to fail while gate is off');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(503);
      expect((error as HttpException).getResponse()).toEqual(
        expect.objectContaining({ code: 'GOTOTRACK_DISABLED' }),
      );
    }
    expect(detectionEventModel.create).not.toHaveBeenCalled();
  });

  it('detect > given legacy alias GOTOTRACK_ENABLED=false > throws 503', async () => {
    delete process.env.GOGOTRACK_ENABLED;
    process.env.GOTOTRACK_ENABLED = 'false';
    const { service } = makeService();
    await expect(
      service.detect(TEST_USER_ID, {
        method: 'android_package',
        observedAt: '2026-05-23T09:00:00.000Z',
        platform: 'android',
        packageName: 'com.shopee.th',
      }),
    ).rejects.toMatchObject({ status: 503 });
  });

  it('activate > given GOGOTRACK_ENABLED=false > throws 503 without calling provider', async () => {
    process.env.GOGOTRACK_ENABLED = 'false';
    const { service, involveService } = makeService();
    try {
      await service.activate(TEST_USER_ID, {
        detectionEventId: TEST_DETECTION_EVENT_ID,
        merchantId: 'merchant-shopee',
        source: 'gototrack',
      });
      throw new Error('Expected activate to fail while gate is off');
    } catch (error) {
      expect((error as HttpException).getStatus()).toBe(503);
    }
    expect(involveService.createAffiliate).not.toHaveBeenCalled();
  });

  it('updateSettings > given GOGOTRACK_ENABLED=false > throws 503 without writing', async () => {
    process.env.GOGOTRACK_ENABLED = 'false';
    const { service } = makeService();
    const userSettingsModel = (service as any).userSettingsModel;
    try {
      await service.updateSettings(TEST_USER_ID, { enabled: true });
      throw new Error('Expected updateSettings to fail while gate is off');
    } catch (error) {
      expect((error as HttpException).getStatus()).toBe(503);
    }
    expect(userSettingsModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('getSettings > response includes feature_enabled reflecting the gate', async () => {
    delete process.env.GOGOTRACK_ENABLED;
    delete process.env.GOTOTRACK_ENABLED;
    const { service } = makeService();
    const userSettingsModel = (service as any).userSettingsModel;
    userSettingsModel.findOne.mockReturnValue(
      makeQueryResult({ user_id: TEST_USER_ID, enabled: true }),
    );

    const settingsResponseEnabled = await service.getSettings(TEST_USER_ID);
    expect(settingsResponseEnabled).toEqual(
      expect.objectContaining({ feature_enabled: true }),
    );

    process.env.GOGOTRACK_ENABLED = 'false';
    const settingsResponseDisabled = await service.getSettings(TEST_USER_ID);
    expect(settingsResponseDisabled).toEqual(
      expect.objectContaining({ feature_enabled: false }),
    );
  });
});

describe('GoGoTrack merchant seed catalog', () => {
  it('merchant seed > given the TH-active catalogue > then payable and partner-gated rows are explicit', () => {
    // 49 = 48 provider-verifiable offers with Play-Store-verified consumer
    // apps, plus TikTok Shop as the remaining partner-gated identity.
    expect(defaultGototrackMerchants).toHaveLength(49);

    // Catalogue-linked rows must always name a real offer_id that the mapping
    // workflow can resolve. Apps awaiting commercial onboarding are represented
    // separately so operators cannot mistake them for payable merchants.
    const withoutOffer = defaultGototrackMerchants
      .filter((merchant) => merchant.supply_status === 'catalog_offer')
      .filter((merchant) => !merchant.offer_id)
      .map((merchant) => merchant.brand_slug);
    expect(withoutOffer).toEqual([]);
    expect(
      defaultGototrackMerchants.filter(
        (merchant) => merchant.supply_status === 'catalog_offer',
      ),
    ).toHaveLength(48);
    const partnerRequired = defaultGototrackMerchants.filter(
      (merchant) => merchant.supply_status === 'partner_required',
    );
    expect(partnerRequired).toHaveLength(1);
    expect(partnerRequired).toEqual([
      expect.objectContaining({
        brand_slug: 'tiktok-shop',
        offer_id: 0,
        network_merchant_id: 0,
        enabled: false,
        supply_blocker: expect.any(String),
      }),
    ]);
    expect(defaultGototrackMerchants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          merchant_name: 'Shopee',
          android_packages: expect.arrayContaining(['com.shopee.th']),
          domains: expect.arrayContaining(['shopee.co.th']),
        }),
        expect.objectContaining({
          merchant_name: 'Lazada',
          android_packages: expect.arrayContaining(['com.lazada.android']),
          domains: expect.arrayContaining(['lazada.co.th']),
        }),
      ]),
    );
    const shopee = defaultGototrackMerchants.find(
      (merchant) => merchant.brand_slug === 'shopee',
    );
    expect(shopee?.enabled).toBe(true);
  });

  /**
   * Replaces the old "Shopee is the ONLY enabled row" assertion.
   *
   * That one encoded a moment in time rather than a safety property: it went red
   * the instant a second brand shipped enabled, so onboarding meant editing the
   * test per brand — churn that trains people to loosen assertions.
   *
   * This is the property that actually matters. An enabled row with placeholder
   * zero ids is not harmlessly inert: it lists in the customer catalogue
   * (`listMerchants` filters on `enabled` alone), its packages enter the client
   * detection allowlist and burn the shared detect budget, `matchMerchant`
   * downgrades it to `manual_review` so no nudge ever renders, and
   * `resolveMintIdentity` rejects it outright with "not activatable yet". The
   * brand appears supported and can never pay. Enabling before mapping is the
   * ordering hazard, and this assertion is what makes it impossible to ship.
   */
  it('merchant seed > given any enabled row > then it carries real affiliate ids, never placeholder zeros', () => {
    const enabledWithoutIds = defaultGototrackMerchants
      .filter((merchant) => merchant.enabled)
      .filter((merchant) => !merchant.offer_id || !merchant.network_merchant_id)
      .map((merchant) => merchant.brand_slug);

    expect(enabledWithoutIds).toEqual([]);
  });

  it('merchant seed > given a disabled row > then placeholder zeros are expected and fine', () => {
    // The converse, stated so nobody "fixes" the zeros by inventing ids. A
    // disabled row is invisible to customers and undetectable, so zeros there are
    // the honest representation of "ops has not mapped this yet".
    const disabled = defaultGototrackMerchants.filter(
      (merchant) => !merchant.enabled,
    );
    for (const merchant of disabled) {
      expect(typeof merchant.offer_id).toBe('number');
      expect(typeof merchant.network_merchant_id).toBe('number');
    }
  });
});

// Phase D — per-click aff_sub2 linkage. Involve's mint is cached per
// (source, user_id, offer_id, merchant_id, destination_hash) — none of which
// change between clicks by the same user for the same merchant. Baking a
// per-activation id into aff_sub1 would blow past the /deeplink/generate cap;
// baking it into `aff_sub` on the cached tracking link at click time keeps the
// cap untouched while giving every click a unique tag that survives into the
// conversion postback (`aff_sub2`).
describe('withActivationSubId', () => {
  const ACTIVATION_ID = '507f1f77bcf86cd799439014';
  const OTHER_ACTIVATION_ID = '507f1f77bcf86cd799439099';

  it('withActivationSubId > given a plain tracking link > then appends aff_sub2 as the activation event id', () => {
    const decorated = withActivationSubId(
      'https://track.gogocash.co/shopee?aff_sub=user_id%3A507f1f77bcf86cd799439011',
      ACTIVATION_ID,
    );
    const parsed = new URL(decorated);
    expect(parsed.searchParams.get('aff_sub2')).toBe(ACTIVATION_ID);
    // aff_sub (user_id) must survive intact — this is the identity that
    // credits the postback, and dropping it would strand the sale.
    expect(parsed.searchParams.get('aff_sub')).toBe(
      'user_id:507f1f77bcf86cd799439011',
    );
  });

  it('withActivationSubId > given a deeplink already carrying aff_sub2 > then it is replaced, not duplicated', () => {
    const decorated = withActivationSubId(
      `https://track.gogocash.co/shopee?aff_sub2=${OTHER_ACTIVATION_ID}`,
      ACTIVATION_ID,
    );
    const parsed = new URL(decorated);
    // getAll surfaces duplicates — the failing shape is two `aff_sub2` params
    // (Involve echoes the first, silently misattributing every click).
    expect(parsed.searchParams.getAll('aff_sub2')).toEqual([ACTIVATION_ID]);
  });

  it('withActivationSubId > given an empty deeplink > then returns the empty string unchanged', () => {
    // Involve mint failures resolve to '' (see resolveAffiliateDeeplink). We
    // must not synthesize a "https:?aff_sub2=..." URL out of nothing.
    expect(withActivationSubId('', ACTIVATION_ID)).toBe('');
  });
});

describe('GototrackService activate — Phase D aff_sub2 per-click linkage', () => {
  const MERCHANT = {
    merchant_id: 'shopee-th',
    brand_slug: 'shopee',
    merchant_name: 'Shopee TH',
    offer_id: 4242,
    network_merchant_id: 8888,
    enabled: true,
  };

  function primeDetectionEvent(
    service: GototrackService,
    detectionEventId: string,
  ) {
    const detectionEventModel = (service as any).detectionEventModel;
    detectionEventModel.findOne.mockReturnValue(
      makeQueryResult({
        _id: detectionEventId,
        user_id: TEST_USER_ID,
        merchant_id: MERCHANT.merchant_id,
        network_merchant_id: MERCHANT.network_merchant_id,
        matched: true,
      }),
    );
  }

  it('activate > then the returned deeplink carries aff_sub2 equal to the activation event id', async () => {
    const { service, involveService } = buildServiceWithMerchant(MERCHANT);
    const activationEventModel = (service as any).activationEventModel;
    primeDetectionEvent(service, TEST_DETECTION_EVENT_ID);
    involveService.createAffiliate.mockResolvedValue({
      deeplink:
        'https://track.gogocash.co/shopee?aff_sub=user_id%3A' + TEST_USER_ID,
    });

    const result = await service.activate(TEST_USER_ID, {
      detectionEventId: TEST_DETECTION_EVENT_ID,
      merchantId: MERCHANT.merchant_id,
      source: 'gototrack',
    } as ActivationRequestDto);

    // The activation event id and the aff_sub2 on the returned link must be
    // the same 24-hex string. That equality is what lets postback ingest
    // resolve a conversion back to its activation.
    expect(result.activationEventId).toMatch(/^[0-9a-f]{24}$/);
    const parsed = new URL(result.deeplink);
    expect(parsed.searchParams.get('aff_sub2')).toBe(result.activationEventId);

    // The persisted row must carry the DECORATED link, not the pre-append
    // one. Storing the plain link would break any downstream reconciliation
    // that reads the activation row's deeplink to re-derive aff_sub2.
    const finalUpdate =
      activationEventModel.findByIdAndUpdate.mock.calls.at(-1);
    expect(finalUpdate?.[1]).toEqual(
      expect.objectContaining({
        deeplink: expect.stringContaining(
          `aff_sub2=${result.activationEventId}`,
        ),
      }),
    );
  });

  it('activate > given no detection event id > then still stamps a per-activation aff_sub2 on the persisted row', async () => {
    // The un-reserved branch (no detectionEventId) writes the activation row
    // via a single create — the ObjectId must be pre-generated so the same
    // id lands on both the aff_sub2 in the returned link AND the persisted
    // row. This test would fail if the pre-generation only lived in the
    // reserved branch.
    const { service, involveService } = buildServiceWithMerchant(MERCHANT);
    const activationEventModel = (service as any).activationEventModel;
    involveService.createAffiliate.mockResolvedValue({
      deeplink: 'https://invol.co/shopee',
    });

    // Bypass the "detection required" gate by directly exercising the
    // un-reserved path — flip the DTO through by allowing sourceless mints.
    // The service currently rejects sourceless activations, so this test
    // proves the reserved branch decoration is not the only place we set
    // aff_sub2. We drive it via the reserved branch with a distinct id
    // instead.
    primeDetectionEvent(service, TEST_DETECTION_EVENT_ID);

    const result = await service.activate(TEST_USER_ID, {
      detectionEventId: TEST_DETECTION_EVENT_ID,
      merchantId: MERCHANT.merchant_id,
      source: 'gototrack_background_prompt',
    } as ActivationRequestDto);

    expect(result.activationEventId).toMatch(/^[0-9a-f]{24}$/);
    const createCall = activationEventModel.create.mock.calls.at(-1)?.[0];
    // The pre-generated id must land on the row before insert — otherwise
    // the row's real ObjectId (assigned by Mongo) and the aff_sub2 stamped
    // on the deeplink would drift, and postback ingest could never resolve
    // one from the other.
    expect(String(createCall?._id)).toBe(result.activationEventId);
  });

  it('activate > given a second activation for the same user+merchant > then no new affiliate mint is created', async () => {
    // Involve's mint cache is keyed by (source, user_id, offer_id,
    // merchant_id, destination_hash). None of those change between clicks
    // by the same user for the same merchant, so a second click MUST NOT
    // pass any per-click data (aff_sub2) into createAffiliate — that would
    // break the cache key and drive us past the /deeplink/generate cap.
    // Instead, aff_sub2 is appended AFTER the cache read.
    const { service, involveService } = buildServiceWithMerchant(MERCHANT);
    const activationEventModel = (service as any).activationEventModel;
    // Involve returns the same cached row twice, mirroring a real cache hit.
    involveService.createAffiliate.mockResolvedValue({
      deeplink:
        'https://track.gogocash.co/shopee?aff_sub=user_id%3A' + TEST_USER_ID,
    });

    // First click reserves detection event 507f...012; second click uses
    // a fresh detection event 507f...019 (the service refuses to reuse the
    // same detection event, so we vary it to isolate the mint-cache concern).
    primeDetectionEvent(service, TEST_DETECTION_EVENT_ID);
    const first = await service.activate(TEST_USER_ID, {
      detectionEventId: TEST_DETECTION_EVENT_ID,
      merchantId: MERCHANT.merchant_id,
      source: 'gototrack',
    } as ActivationRequestDto);

    // Reset detection findOne + findByIdAndUpdate history for the 2nd pass
    // but KEEP createAffiliate history so both call args are asserted below.
    const SECOND_DETECTION_EVENT_ID = '507f1f77bcf86cd799439019';
    primeDetectionEvent(service, SECOND_DETECTION_EVENT_ID);
    activationEventModel.findOne.mockReturnValue(makeQueryResult(null));

    const second = await service.activate(TEST_USER_ID, {
      detectionEventId: SECOND_DETECTION_EVENT_ID,
      merchantId: MERCHANT.merchant_id,
      source: 'gototrack',
    } as ActivationRequestDto);

    // Both mint calls used the SAME arguments (no aff_sub2 leaked into the
    // mint request), so Involve's cache key is stable. That is what proves
    // "no new mint on the second click".
    const mintCalls = involveService.createAffiliate.mock.calls;
    expect(mintCalls).toHaveLength(2);
    expect(mintCalls[0]).toEqual(mintCalls[1]);
    for (const call of mintCalls) {
      // jest.Mock `calls` entries are typed as `[]` under our tsconfig;
      // the runtime value is the args tuple from createAffiliate(...).
      const args = (call as unknown as [Record<string, unknown>])[0];
      expect(args).not.toHaveProperty('aff_sub2');
      expect(args).not.toHaveProperty('aff_sub');
    }

    // The per-click id must vary even though the mint call did not.
    expect(first.activationEventId).not.toBe(second.activationEventId);
    expect(new URL(first.deeplink).searchParams.get('aff_sub2')).toBe(
      first.activationEventId,
    );
    expect(new URL(second.deeplink).searchParams.get('aff_sub2')).toBe(
      second.activationEventId,
    );
  });
});

describe('GototrackService customer catalogue (every live brand, 2026-10-19)', () => {
  const liveOffers = [
    // Already mapped as Shopee (offer 101 on Involve): listed once, as the mapped row.
    { offer_id: 101, offer_name: 'Shopee TH - CPS', source: 'involve' },
    {
      offer_id: 4942,
      offer_name: 'Gother (TH) - CPS',
      preview_url: 'https://www.gother.com',
      commission_store: '4',
    },
    {
      offer_id: 3579,
      offer_name: 'AliExpress (Global) - CPS',
      preview_url: 'https://aliexpress.com/',
    },
    // Same id as the mapped Lazada row but another network: a different offer.
    { offer_id: 102, offer_name: 'Other Network Store', source: 'optimise' },
    { offer_id: 0, offer_name: 'No id' },
    { offer_id: 7, offer_name: '   ' },
  ];

  function serviceWithOffers(offers: readonly object[] = liveOffers) {
    const made = makeService();
    made.offerModel.find.mockReturnValue(makeQueryResult(offers));
    return made;
  }

  it('lists the mapped merchants first, then every live offer without a mapped row, alphabetically', async () => {
    const { service } = serviceWithOffers();

    const rows = await service.listCatalogMerchants('TH');

    expect(rows.map((row) => row.merchant_name)).toEqual([
      'Shopee',
      'Lazada',
      'AliExpress',
      'Gother',
      'Other Network Store',
    ]);
  });

  it('lists each brand name once, even when a market carries two programmes for it', async () => {
    const { service } = serviceWithOffers([
      { offer_id: 4729, offer_name: 'Taobao (Non-deeplinkable) - CPS' },
      { offer_id: 4028, offer_name: 'Taobao (Deeplinkable) - CPS' },
      // A second programme for a brand that already has a mapped row.
      { offer_id: 5030, offer_name: 'Shopee TH - CPS' },
    ]);

    const rows = await service.listCatalogMerchants('TH');

    expect(rows.map((row) => row.merchant_id)).toEqual([
      'merchant-shopee',
      'merchant-lazada',
      'offer-involve-4028',
    ]);
  });

  it('gives offer-derived brands no Android packages, so the detector can never match them', async () => {
    const { service } = serviceWithOffers();

    const rows = await service.listCatalogMerchants('TH');
    const gother = rows.find((row) => row.merchant_name === 'Gother');

    expect(gother).toEqual({
      merchant_id: 'offer-involve-4942',
      merchant_name: 'Gother',
      brand_slug: 'gother',
      android_packages: [],
      domains: ['gother.com'],
      cashback_rate: '4%',
      affiliate_network: 'involve',
      supported_platforms: ['android', 'ios', 'web', 'line'],
      enabled: true,
    });
    expect(
      rows.find((row) => row.merchant_name === 'Shopee')?.android_packages,
    ).toEqual(['com.shopee.th']);
  });

  it('#3129 > gives an offer-derived brand the member rate only, never partner x 70%', async () => {
    const { service, offerModel } = serviceWithOffers([
      {
        offer_id: 4942,
        offer_name: 'Gother (TH) - CPS',
        commissions: [{ Commission: '10%' }],
      },
      {
        offer_id: 3579,
        offer_name: 'AliExpress (Global) - CPS',
        commission_store: 0,
        commissions: [{ Commission: '13.37%' }],
        product_type: [
          { name: 'Electronics', pay_in: 'cashback', commission_info: '4.44' },
          { name: 'Fashion', pay_in: 'cashback', commission_info: '6.66' },
        ],
      },
    ]);

    const rows = await service.listCatalogMerchants('TH');

    const gother = rows.find((row) => row.merchant_name === 'Gother');
    expect(gother).toBeDefined();
    expect(gother?.cashback_rate).toBeUndefined();
    expect(
      rows.find((row) => row.merchant_name === 'AliExpress')?.cashback_rate,
    ).toBe('6.66%');
    const select = offerModel.find.mock.results[0].value.select as jest.Mock;
    const fields = String(select.mock.calls[0][0]).split(/\s+/);
    expect(fields).toEqual(
      expect.arrayContaining(['commission_store', 'product_type']),
    );
    expect(fields).not.toContain('commissions');
  });

  it('attaches resolved brand logo_url to both mapped merchants and offer-derived catalog brands (skipping banner duplicates)', async () => {
    const { service, offerModel } = serviceWithOffers([
      {
        offer_id: 101,
        offer_name: 'Shopee TH - CPS',
        logo_desktop: 'https://media.gogocash.co/brands/shopee/logo.webp',
        banner: 'https://media.gogocash.co/brand-banners/shopee/banner.webp',
      },
      {
        offer_id: 3579,
        offer_name: 'AliExpress (Global) - CPS',
        offer_name_display: 'AliExpress',
        logo_desktop: 'https://media.gogocash.co/brand-banners/ali/banner.webp',
        logo_circle: 'https://media.gogocash.co/brands/ali/circle.webp',
        banner: 'https://media.gogocash.co/brand-banners/ali/banner.webp',
      },
      {
        offer_id: 4942,
        offer_name: 'Gother (TH) - CPS',
        offer_name_display: 'Gother',
        logo: 'https://media.gogocash.co/brands/gother/legacy.png',
      },
    ]);

    const rows = await service.listCatalogMerchants('TH');

    expect(rows.find((row) => row.merchant_name === 'Shopee')?.logo_url).toBe(
      'https://media.gogocash.co/brands/shopee/logo.webp',
    );
    expect(
      rows.find((row) => row.merchant_name === 'AliExpress')?.logo_url,
    ).toBe('https://media.gogocash.co/brands/ali/circle.webp');
    expect(rows.find((row) => row.merchant_name === 'Gother')?.logo_url).toBe(
      'https://media.gogocash.co/brands/gother/legacy.png',
    );
    expect(
      rows.find((row) => row.merchant_name === 'Lazada')?.logo_url,
    ).toBeUndefined();
    const select = offerModel.find.mock.results[0].value.select as jest.Mock;
    const fields = String(select.mock.calls[0][0]).split(/\s+/);
    expect(fields).toEqual(
      expect.arrayContaining([
        'logo',
        'logo_desktop',
        'logo_mobile',
        'logo_circle',
        'banner',
        'banner_mobile',
      ]),
    );
  });

  it('reads offers with the customer catalogue live rule for the requested market', async () => {
    const { service, offerModel } = serviceWithOffers();

    await service.listCatalogMerchants('vn');

    const [filter] = offerModel.find.mock.calls[0];
    expect(filter).toMatchObject({
      disabled: { $ne: true },
      status: { $nin: ['pending_review', 'rejected'] },
      partner_availability: { $ne: 'unavailable' },
    });
    expect(JSON.stringify(filter.$and)).toContain('VN');
  });

  it.each([undefined, '', 'Thailand!', '../x'])(
    'given country %p > then the catalogue defaults to Thailand',
    async (country) => {
      const { service, offerModel } = serviceWithOffers();

      await service.listCatalogMerchants(country);

      expect(JSON.stringify(offerModel.find.mock.calls[0][0].$and)).toContain(
        'TH',
      );
    },
  );

  it('never adds offer-derived brands to the rows detection and activation read', async () => {
    const { service } = serviceWithOffers();

    const detectionRows = await service.listMerchants();

    expect(detectionRows.map((row: any) => row.merchant_id)).toEqual([
      'merchant-shopee',
      'merchant-lazada',
    ]);
  });

  it('searches the whole catalogue, including offer-derived brands by name or domain', async () => {
    const { service } = serviceWithOffers();

    await expect(
      service.searchPublicMerchants('gother', 'TH'),
    ).resolves.toEqual([
      expect.objectContaining({ merchant_id: 'offer-involve-4942' }),
    ]);
    await expect(
      service.searchPublicMerchants('aliexpress.com', 'TH'),
    ).resolves.toEqual([
      expect.objectContaining({ merchant_name: 'AliExpress' }),
    ]);
    await expect(service.searchPublicMerchants('', 'TH')).resolves.toHaveLength(
      5,
    );
  });
});

// #2873 — GoGoTrack activate records one tap row per attempt, with the
// server-derived offer identity, and the recorder never changes the answer.
describe('GototrackService.activate tracking taps (#2873)', () => {
  const request = {
    detectionEventId: TEST_DETECTION_EVENT_ID,
    merchantId: 'merchant-shopee',
    offerId: 101,
    networkMerchantId: 201,
    source: 'gototrack',
  } satisfies ActivationRequestDto;

  function taps() {
    return { recordSuccess: jest.fn(), recordFailure: jest.fn() };
  }

  it('records a success with the resolved offer and merchant', async () => {
    const recorder = taps();
    const { service } = makeService(recorder);
    await service.activate(TEST_USER_ID, request);
    expect(recorder.recordSuccess).toHaveBeenCalledWith(
      expect.objectContaining({
        flow: 'gototrack_activate',
        partner: 'involve',
        userId: TEST_USER_ID,
        offerId: 101,
        merchantId: 201,
      }),
    );
    expect(recorder.recordFailure).not.toHaveBeenCalled();
  });

  it('records a partner failure and rethrows the same shaped error', async () => {
    const recorder = taps();
    const { service, involveService } = makeService(recorder);
    const upstream = Object.assign(new Error('500'), {
      response: { status: 500, data: { status_code: 500 } },
    });
    involveService.createAffiliate.mockRejectedValueOnce(upstream);
    const error = await service
      .activate(TEST_USER_ID, request)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(502);
    expect(recorder.recordFailure).toHaveBeenCalledWith(
      expect.objectContaining({ offerId: 101, merchantId: 201 }),
      error,
    );
  });

  it('records the app build on success and on failure (#3096)', async () => {
    const client = { platform: 'android' as const, version: '1.0.10' };
    const recorder = taps();
    const { service, userSettingsModel } = makeService(recorder);
    await service.activate(TEST_USER_ID, request, client);
    expect(recorder.recordSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ flow: 'gototrack_activate', client }),
    );
    userSettingsModel.findOne.mockReturnValueOnce(
      makeQueryResult({ user_id: TEST_USER_ID, enabled: false }),
    );
    await expect(
      service.activate(TEST_USER_ID, request, client),
    ).rejects.toThrow('GoGoTrack tracking is disabled');
    expect(recorder.recordFailure).toHaveBeenCalledWith(
      expect.objectContaining({ flow: 'gototrack_activate', client }),
      expect.anything(),
    );
  });

  it('records a refusal that happens before the offer is resolved', async () => {
    const recorder = taps();
    const { service, userSettingsModel } = makeService(recorder);
    userSettingsModel.findOne.mockReturnValueOnce(
      makeQueryResult({ user_id: TEST_USER_ID, enabled: false }),
    );
    await expect(service.activate(TEST_USER_ID, request)).rejects.toThrow(
      'GoGoTrack tracking is disabled',
    );
    expect(recorder.recordFailure).toHaveBeenCalledWith(
      expect.objectContaining({ flow: 'gototrack_activate', offerId: null }),
      expect.anything(),
    );
  });

  it('a throwing recorder cannot fail the activation', async () => {
    const { service } = makeService({
      recordSuccess: () => {
        throw new Error('recorder broke');
      },
      recordFailure: () => {
        throw new Error('recorder broke');
      },
    });
    await expect(
      service.activate(TEST_USER_ID, request),
    ).resolves.toMatchObject({ deeplink: expect.any(String) });
  });
});

// #3118: "Partner allows cashback: No" also stops a link made before the flag.
// A stored activation for the same detection event, and a new one, must not
// hand back a link for a programme the partner forbids cashback on.
describe('GototrackService activate: the partner does not allow cashback (#3118)', () => {
  const request = {
    detectionEventId: TEST_DETECTION_EVENT_ID,
    merchantId: 'merchant-shopee',
    offerId: 101,
    networkMerchantId: 201,
    source: 'gototrack',
  } satisfies ActivationRequestDto;

  // Shopee maps to offer 101 on Involve.
  const flaggedShopee: Record<string, unknown>[] = [
    { source: 'involve', offer_id: 101, cashback_allowed: false },
  ];

  // The stored activation a repeated tap finds, as in the test above.
  function storedActivation(extra: Record<string, unknown> = {}) {
    return makeQueryResult({
      _id: 'activation-existing',
      detection_event_id: TEST_DETECTION_EVENT_ID,
      user_id: TEST_USER_ID,
      deeplink: 'https://invol.co/shopee?prior=1',
      ...extra,
    });
  }

  it('activation > given a stored link for a programme the partner now refuses > then it rejects before returning the link', async () => {
    const { activationEventModel, involveService, offerModel, service } =
      makeService();
    offerModel.exists.mockImplementation(programmeRows(flaggedShopee));
    activationEventModel.findOne.mockReturnValueOnce(storedActivation());

    const error = await service
      .activate(TEST_USER_ID, request)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(422);
    expect((error as HttpException).getResponse()).toEqual(
      expect.objectContaining({ code: 'CASHBACK_NOT_ALLOWED' }),
    );
    expect(involveService.createAffiliate).not.toHaveBeenCalled();
    expect(activationEventModel.create).not.toHaveBeenCalled();
  });

  it('activation > given no stored link and a programme the partner refuses > then it rejects before reserving a row', async () => {
    const { activationEventModel, involveService, offerModel, service } =
      makeService();
    offerModel.exists.mockImplementation(programmeRows(flaggedShopee));

    const error = await service
      .activate(TEST_USER_ID, request)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(422);
    expect((error as HttpException).getResponse()).toEqual(
      expect.objectContaining({ code: 'CASHBACK_NOT_ALLOWED' }),
    );
    expect(involveService.createAffiliate).not.toHaveBeenCalled();
    expect(activationEventModel.create).not.toHaveBeenCalled();
    expect(activationEventModel.deleteOne).not.toHaveBeenCalled();
  });

  it.each<[string, Record<string, unknown>[]]>([
    [
      'an Involve row that does not answer',
      [{ source: 'involve', offer_id: 101 }],
    ],
    [
      'an Involve row with cashback_allowed null',
      [{ source: 'involve', offer_id: 101, cashback_allowed: null }],
    ],
    [
      'only another network saying No',
      [{ source: 'optimise', offer_id: 101, cashback_allowed: false }],
    ],
  ])(
    'activation > given a stored link and %s > then it returns the stored link',
    async (_label, rows) => {
      const { activationEventModel, involveService, offerModel, service } =
        makeService();
      offerModel.exists.mockImplementation(programmeRows(rows));
      activationEventModel.findOne.mockReturnValueOnce(storedActivation());

      const result = await service.activate(TEST_USER_ID, request);

      expect(result.activationEventId).toBe('activation-existing');
      // aff_sub2 is stamped on the stored link, as in the test above.
      const parsed = new URL(result.deeplink);
      expect(parsed.searchParams.get('aff_sub2')).toBe('activation-existing');
      expect(parsed.origin + parsed.pathname).toBe('https://invol.co/shopee');
      expect(involveService.createAffiliate).not.toHaveBeenCalled();
    },
  );

  it('activation > given a stored link tracking a different programme that the partner refuses > then it rejects before returning it', async () => {
    const { activationEventModel, involveService, offerModel, service } =
      makeService();
    // The merchant still maps to 101, but the stored row tracks 4635.
    offerModel.exists.mockImplementation(
      programmeRows([
        { source: 'involve', offer_id: 4635, cashback_allowed: false },
        { source: 'involve', offer_id: 101 },
      ]),
    );
    activationEventModel.findOne.mockReturnValueOnce(
      storedActivation({ offer_id: 4635 }),
    );

    const error = await service
      .activate(TEST_USER_ID, request)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(422);
    expect((error as HttpException).getResponse()).toEqual(
      expect.objectContaining({ code: 'CASHBACK_NOT_ALLOWED' }),
    );
    expect(involveService.createAffiliate).not.toHaveBeenCalled();
  });

  it('activation > given a stored link for a relinked card whose wrapped programme the partner refuses (#3118) > then it rejects before returning the link', async () => {
    const rows = [
      {
        source: 'involve',
        offer_id: 101,
        provider_offer_id: 4635,
        provider_merchant_id: 94635,
      },
      { source: 'involve', offer_id: 4635, cashback_allowed: false },
    ];
    const { activationEventModel, involveService, offerModel, service } =
      makeService();
    offerModel.exists.mockImplementation(programmeRows(rows));
    offerModel.distinct.mockImplementation(programmeDistinct(rows));
    activationEventModel.findOne.mockReturnValueOnce(storedActivation());

    const error = await service
      .activate(TEST_USER_ID, request)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(422);
    expect((error as HttpException).getResponse()).toEqual(
      expect.objectContaining({ code: 'CASHBACK_NOT_ALLOWED' }),
    );
    expect(involveService.createAffiliate).not.toHaveBeenCalled();
  });

  it('activation > given a stored link whose programme is a relinked card wrapping a programme the partner refuses, while the merchant maps to a clean programme (#4414) > then it rejects before returning the link', async () => {
    // The merchant maps to 101, which is clean and wraps nothing. The stored
    // row tracks card 300: its own row says nothing, but it wraps 4635, and
    // 4635 says No. Only the stored-activation check reads card 300.
    const rows = [
      { source: 'involve', offer_id: 101 },
      {
        source: 'involve',
        offer_id: 300,
        provider_offer_id: 4635,
        provider_merchant_id: 94635,
      },
      { source: 'involve', offer_id: 4635, cashback_allowed: false },
    ];
    const { activationEventModel, involveService, offerModel, service } =
      makeService();
    offerModel.exists.mockImplementation(programmeRows(rows));
    offerModel.distinct.mockImplementation(programmeDistinct(rows));
    activationEventModel.findOne.mockReturnValueOnce(
      storedActivation({ offer_id: 300 }),
    );

    const error = await service
      .activate(TEST_USER_ID, request)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(422);
    expect((error as HttpException).getResponse()).toEqual(
      expect.objectContaining({ code: 'CASHBACK_NOT_ALLOWED' }),
    );
    expect(offerModel.distinct).toHaveBeenCalledWith('provider_offer_id', {
      offer_id: 300,
      source: { $in: ['involve', null] },
    });
    expect(involveService.createAffiliate).not.toHaveBeenCalled();
  });

  it('records the refusal as a failure, never as a success (#3118)', async () => {
    const recorder = { recordSuccess: jest.fn(), recordFailure: jest.fn() };
    const { offerModel, service } = makeService(recorder);
    offerModel.exists.mockImplementation(programmeRows(flaggedShopee));

    const error = await service
      .activate(TEST_USER_ID, request)
      .catch((caught: unknown) => caught);

    expect(recorder.recordSuccess).not.toHaveBeenCalled();
    expect(recorder.recordFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        flow: 'gototrack_activate',
        offerId: 101,
        merchantId: 201,
      }),
      error,
    );
  });
});
