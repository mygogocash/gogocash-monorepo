import { AffiliateTrackingService } from './affiliate-tracking.service';

/**
 * #2873 — `/affiliate/tracking-link` (Optimise, AccessTrade, Involve, Impact)
 * records one tap per mint attempt: a catalogue refusal, a provider failure
 * that lands after the 202 budget, and a success are all recorded, and the
 * recorder never changes the answer the member gets.
 */
describe('AffiliateTrackingService tracking taps (#2873)', () => {
  const userId = '68bf99fed9667685c1637607';
  const request = {
    source: 'accesstrade' as const,
    offer_id: 520,
    merchant_id: 42,
    deeplink: '',
  };

  function build(opts: {
    offer?: Record<string, unknown> | null;
    mint?: () => Promise<{ deeplink: string }>;
    taps?: Record<string, jest.Mock> | undefined;
  }) {
    const offer =
      opts.offer === undefined
        ? {
            offer_id: 520,
            merchant_id: 42,
            source: 'accesstrade',
            tracking_link: 'https://tracking.example/c/520',
            merchant_domains: ['merchant.example'],
          }
        : opts.offer;
    const offerModel = {
      findOne: jest.fn().mockReturnValue({
        select: () => ({ lean: () => Promise.resolve(offer) }),
      }),
    };
    const provider = {
      isEnabled: () => true,
      mintTrackingLink: jest.fn(
        opts.mint ??
          (() => Promise.resolve({ deeplink: 'https://tracking.example/m' })),
      ),
      isTrustedTrackingLink: () => true,
      readCachedTrackingLink: jest.fn().mockResolvedValue(null),
    };
    const taps =
      'taps' in opts
        ? opts.taps
        : {
            recordSuccess: jest.fn(),
            recordFailure: jest.fn(),
            observe: jest.fn((ctx: unknown, work: Promise<unknown>) =>
              Promise.resolve(work).then(
                (v) => {
                  taps!.recordSuccess(ctx);
                  return v;
                },
                (e) => {
                  taps!.recordFailure(ctx, e);
                  throw e;
                },
              ),
            ),
          };
    const service = new AffiliateTrackingService(
      offerModel as never,
      { providerFor: () => provider } as never,
      taps as never,
    );
    return { service, taps: taps!, provider };
  }

  it('records a success with partner = the requested network', async () => {
    const { service, taps } = build({});
    await expect(
      service.mintForUserWithinBudget(request, userId, 1_000),
    ).resolves.toEqual({
      status: 'ready',
      // #3109 — client-facing URL carries secured aff_sub3 after mint.
      deeplink: expect.stringMatching(
        /^https:\/\/tracking\.example\/m\?aff_sub3=t_[0-9a-f]{24}$/,
      ),
    });
    await new Promise((r) => setImmediate(r));
    expect(taps.recordSuccess).toHaveBeenCalledWith(
      expect.objectContaining({
        flow: 'affiliate_tracking_link',
        partner: 'accesstrade',
        userId,
        offerId: 520,
        merchantId: 42,
      }),
    );
    expect(taps.recordFailure).not.toHaveBeenCalled();
  });

  it('records the app build passed by the controller (#3096)', async () => {
    const { service, taps } = build({});
    const client = { platform: 'ios' as const, version: '1.0.10' };
    await service.mintForUserWithinBudget(request, userId, 1_000, client);
    await new Promise((r) => setImmediate(r));
    expect(taps.recordSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ flow: 'affiliate_tracking_link', client }),
    );
  });

  it('records the app build on a catalogue refusal too (#3096)', async () => {
    const { service, taps } = build({ offer: null });
    const client = { platform: 'android' as const, version: '1.0.9' };
    await expect(
      service.mintForUserWithinBudget(request, userId, 1_000, client),
    ).rejects.toMatchObject({ status: 400 });
    expect(taps.recordFailure).toHaveBeenCalledWith(
      expect.objectContaining({ client }),
      expect.anything(),
    );
  });

  it('records a catalogue refusal (no active offer) as a failure', async () => {
    const { service, taps } = build({ offer: null });
    await expect(
      service.mintForUserWithinBudget(request, userId, 1_000),
    ).rejects.toMatchObject({ status: 400 });
    expect(taps.recordFailure).toHaveBeenCalledWith(
      expect.objectContaining({ partner: 'accesstrade', offerId: 520 }),
      expect.anything(),
    );
  });

  it('records a provider failure that settles after the 202 budget', async () => {
    let fail!: (e: unknown) => void;
    const { service, taps } = build({
      mint: () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    });
    await expect(
      service.mintForUserWithinBudget(request, userId, 5),
    ).resolves.toEqual({ status: 'pending' });
    expect(taps.recordFailure).not.toHaveBeenCalled();
    fail(
      Object.assign(new Error('partner 500'), { response: { status: 500 } }),
    );
    await new Promise((r) => setImmediate(r));
    expect(taps.recordFailure).toHaveBeenCalledTimes(1);
    expect(taps.recordSuccess).not.toHaveBeenCalled();
  });

  it('a throwing recorder cannot fail the mint', async () => {
    const boom = () => {
      throw new Error('recorder broke');
    };
    const { service } = build({
      taps: {
        recordSuccess: jest.fn(boom),
        recordFailure: jest.fn(boom),
        observe: jest.fn(boom),
      },
    });
    await expect(
      service.mintForUserWithinBudget(request, userId, 1_000),
    ).resolves.toMatchObject({ status: 'ready' });
  });

  it('works unchanged when the recorder is not wired', async () => {
    const { service } = build({ taps: undefined });
    await expect(
      service.mintForUserWithinBudget(request, userId, 1_000),
    ).resolves.toMatchObject({ status: 'ready' });
  });
});
