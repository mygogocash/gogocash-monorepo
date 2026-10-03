import { GototrackAgentService } from './gototrack-agent.service';
import type { GototrackService } from './gototrack.service';

const TEST_USER_ID = '507f1f77bcf86cd799439011';

function makeAgentService(gototrackService: Partial<GototrackService>) {
  const analytics = { capture: jest.fn().mockResolvedValue(undefined) };
  const service = new GototrackAgentService(
    gototrackService as GototrackService,
    analytics as never,
  );
  return { service, analytics };
}

describe('GototrackAgentService searchMerchants', () => {
  it('searchMerchants > given query > then returns structured merchant options', async () => {
    const gototrackService = {
      searchMerchants: jest.fn().mockResolvedValue([
        {
          merchant_id: 'merchant-shopee',
          merchant_name: 'Shopee',
          brand_slug: 'shopee',
          cashback_rate: '5%',
          supported_platforms: ['android', 'web'],
        },
      ]),
    };
    const { service } = makeAgentService(gototrackService);

    await expect(service.searchMerchants('shopee')).resolves.toEqual({
      type: 'gototrack_merchant_options',
      options: [
        {
          merchantId: 'merchant-shopee',
          merchantName: 'Shopee',
          brandSlug: 'shopee',
          cashbackRate: '5%',
          platforms: ['android', 'web'],
          recommendedAction: 'match',
        },
      ],
      nextAction: 'ask_user_to_select_or_continue',
    });
  });
});

describe('GototrackAgentService matchMerchant', () => {
  it('matchMerchant > given matched hint > then returns continue card with detectionEventId', async () => {
    const gototrackService = {
      detect: jest.fn().mockResolvedValue({
        detectionEventId: '507f1f77bcf86cd799439012',
        matched: true,
        merchantId: 'merchant-shopee',
        merchantName: 'Shopee',
        brandSlug: 'shopee',
        offerId: 101,
        networkMerchantId: 201,
        cashbackRate: '5%',
        recommendedAction: 'activate',
      }),
    };
    const { service } = makeAgentService(gototrackService);

    await expect(
      service.matchMerchant(TEST_USER_ID, {
        merchantHint: 'Shopee',
        platform: 'web',
      }),
    ).resolves.toEqual({
      type: 'gototrack_merchant_match',
      matched: true,
      detectionEventId: '507f1f77bcf86cd799439012',
      option: {
        merchantId: 'merchant-shopee',
        merchantName: 'Shopee',
        brandSlug: 'shopee',
        offerId: 101,
        networkMerchantId: 201,
        cashbackRate: '5%',
        recommendedAction: 'activate',
      },
      nextAction: 'ask_user_to_continue',
    });

    expect(gototrackService.detect).toHaveBeenCalledWith(
      TEST_USER_ID,
      expect.objectContaining({
        method: 'manual',
        merchantHint: 'Shopee',
        platform: 'web',
      }),
    );
  });

  it('matchMerchant > given no match > then returns search again action', async () => {
    const gototrackService = {
      detect: jest.fn().mockResolvedValue({
        detectionEventId: '507f1f77bcf86cd799439012',
        matched: false,
        recommendedAction: 'ignore',
      }),
    };
    const { service } = makeAgentService(gototrackService);

    await expect(
      service.matchMerchant(TEST_USER_ID, { merchantHint: 'UnknownShop' }),
    ).resolves.toEqual({
      type: 'gototrack_merchant_match',
      matched: false,
      detectionEventId: '507f1f77bcf86cd799439012',
      nextAction: 'search_again',
    });
  });
});

describe('GototrackAgentService activateCashback', () => {
  it('activateCashback > given detection event > then returns affiliate and app deeplinks', async () => {
    const gototrackService = {
      activate: jest.fn().mockResolvedValue({
        activationEventId: 'activation-1',
        deeplink: 'https://track.gogocash.co/shopee',
      }),
    };
    const { service } = makeAgentService(gototrackService);

    await expect(
      service.activateCashback(TEST_USER_ID, {
        detectionEventId: '507f1f77bcf86cd799439012',
        merchantId: 'merchant-shopee',
        offerId: 101,
        networkMerchantId: 201,
        merchantName: 'Shopee',
      }),
    ).resolves.toEqual({
      type: 'gototrack_activation',
      activationEventId: 'activation-1',
      deeplink: 'https://track.gogocash.co/shopee',
      appDeepLink:
        'gogocash://gototrack/activate?merchantId=merchant-shopee&offerId=101&networkMerchantId=201&detectionEventId=507f1f77bcf86cd799439012&merchantName=Shopee',
      instructions:
        'Open the tracked link before checkout. Cashback appears in your GoGoCash wallet after the merchant confirms your order.',
      nextAction: 'open_tracked_link_before_checkout',
    });

    expect(gototrackService.activate).toHaveBeenCalledWith(
      TEST_USER_ID,
      {
        detectionEventId: '507f1f77bcf86cd799439012',
        merchantId: 'merchant-shopee',
        source: 'gototrack_agent',
      },
      undefined,
    );
  });

  it('hands the caller build to the activation tap (#3096)', async () => {
    const gototrackService = {
      activate: jest.fn().mockResolvedValue({
        activationEventId: 'activation-1',
        deeplink: 'https://track.gogocash.co/shopee',
      }),
    };
    const { service } = makeAgentService(gototrackService);
    const client = { platform: 'android' as const, version: '1.0.10' };

    await service.activateCashback(
      TEST_USER_ID,
      {
        detectionEventId: '507f1f77bcf86cd799439012',
        merchantId: 'merchant-shopee',
        offerId: 101,
        networkMerchantId: 201,
        merchantName: 'Shopee',
      },
      client,
    );

    expect(gototrackService.activate).toHaveBeenCalledWith(
      TEST_USER_ID,
      expect.objectContaining({ source: 'gototrack_agent' }),
      client,
    );
  });
});

describe('GototrackAgentService getTimeline', () => {
  /*
   * The agent timeline is read by an assistant, so it carries only what the
   * history view and a follow-up activation need: which merchant, when, the
   * outcome, and the ids to act on. What the device observed (URLs, app
   * package, notification text, screenshots) and the per-member tracking link
   * stay out.
   */
  const OBSERVED_AT = new Date('2026-09-20T10:00:00.000Z');
  const CREATED_AT = new Date('2026-09-20T10:01:00.000Z');
  const FUTURE = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const PAST = new Date(Date.now() - 24 * 60 * 60 * 1000);

  const detection = {
    _id: 'det-1',
    user_id: TEST_USER_ID,
    detection_method: 'notification',
    merchant_id: 'm-1',
    merchant_name: 'Shopee',
    brand_slug: 'shopee',
    offer_id: 101,
    network_merchant_id: 202,
    cashback_rate: '5%',
    confidence_score: 0.92,
    matched: true,
    package_name: 'com.shopee.th',
    url: 'https://shopee.co.th/cart?item=secret',
    notification_text: 'Your order for a private item shipped',
    screenshot_job_id: 'job-1',
    observed_at: OBSERVED_AT,
    platform: 'android',
    app_version: '1.2.3',
    recommended_action: 'activate',
    expires_at: FUTURE,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    __v: 0,
  };

  const activation = (overrides: Record<string, unknown> = {}) => ({
    _id: 'act-1',
    user_id: TEST_USER_ID,
    detection_event_id: 'det-1',
    merchant_id: 'm-1',
    offer_id: 101,
    network_merchant_id: 202,
    source: 'gototrack',
    deeplink: 'https://track.example/click?sub=member-123',
    expires_at: FUTURE,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  });

  it('getTimeline > given user history > then returns only the fields the timeline needs', async () => {
    const gototrackService = {
      getTimeline: jest.fn().mockResolvedValue({
        detections: [detection],
        activations: [activation()],
      }),
    };
    const { service } = makeAgentService(gototrackService);

    await expect(service.getTimeline(TEST_USER_ID)).resolves.toEqual({
      type: 'gototrack_timeline',
      detections: [
        {
          id: 'det-1',
          merchant_id: 'm-1',
          merchant_name: 'Shopee',
          offer_id: 101,
          network_merchant_id: 202,
          matched: true,
          recommended_action: 'activate',
          observed_at: OBSERVED_AT,
        },
      ],
      activations: [
        {
          id: 'act-1',
          detection_event_id: 'det-1',
          merchant_id: 'm-1',
          offer_id: 101,
          status: 'active',
          created_at: CREATED_AT,
          expires_at: FUTURE,
        },
      ],
    });
  });

  it('getTimeline > given activations still minting or past expiry > then reports their status without the link', async () => {
    const gototrackService = {
      getTimeline: jest.fn().mockResolvedValue({
        detections: [],
        activations: [
          activation({ _id: 'act-pending', deeplink: '' }),
          activation({ _id: 'act-expired', expires_at: PAST }),
          // GoGoTrack mints write no expires_at: the window is not known.
          activation({ _id: 'act-no-expiry', expires_at: undefined }),
        ],
      }),
    };
    const { service } = makeAgentService(gototrackService);

    const timeline = await service.getTimeline(TEST_USER_ID);

    expect(timeline.activations.map((row) => [row.id, row.status])).toEqual([
      ['act-pending', 'pending'],
      ['act-expired', 'expired'],
      ['act-no-expiry', 'unknown'],
    ]);
    expect(JSON.stringify(timeline)).not.toContain('track.example');
  });
});
