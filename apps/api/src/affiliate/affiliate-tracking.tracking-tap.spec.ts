import { Types } from 'mongoose';

import { MongoTrackingTapDropCountAdapter } from 'src/tracking-tap/tracking-tap-drop-count.mongo.adapter';
import { MongoTrackingTapAdapter } from 'src/tracking-tap/tracking-tap.mongo.adapter';
import { TrackingTapService } from 'src/tracking-tap/tracking-tap.service';

import { MongoAffiliateCatalogueAdapter } from './affiliate-catalogue.mongo.adapter';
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
      new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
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
      deeplink: 'https://tracking.example/m',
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

/**
 * #3109 — the tap ID rides on the member's `/affiliate/tracking-link` answer
 * (`aff_sub3=t_<tap row id>`) for Involve links only, after the mint, and the
 * status poll stamps the cached link with the tap that started the mint.
 */
describe('AffiliateTrackingService tap ID slot (#3109)', () => {
  const SLOT_ENV = 'TRACKING_TAP_ID_SLOT_ENABLED';
  const previous = process.env[SLOT_ENV];
  afterEach(() => {
    if (previous === undefined) delete process.env[SLOT_ENV];
    else process.env[SLOT_ENV] = previous;
  });
  const userId = '68bf99fed9667685c1637607';
  const MINTED = 'https://tracking.example/m?aff_sub=user_id%3Ax';

  function build(source: 'involve' | 'accesstrade', recentTap?: string) {
    const offerModel = {
      findOne: jest.fn().mockReturnValue({
        select: () => ({
          lean: () =>
            Promise.resolve({
              offer_id: 520,
              merchant_id: 42,
              source,
              tracking_link: 'https://tracking.example/c/520',
              merchant_domains: ['merchant.example'],
            }),
        }),
      }),
    };
    const provider = {
      isEnabled: () => true,
      mintTrackingLink: jest.fn(() => Promise.resolve({ deeplink: MINTED })),
      isTrustedTrackingLink: () => true,
      readCachedTrackingLink: jest.fn().mockResolvedValue({ deeplink: MINTED }),
    };
    const create = jest.fn().mockResolvedValue({});
    const findOne = jest.fn(() => {
      const chain = {
        sort: () => chain,
        select: () => chain,
        maxTimeMS: () => chain,
        lean: () =>
          Promise.resolve(
            recentTap ? { _id: new Types.ObjectId(recentTap) } : null,
          ),
      };
      return chain;
    });
    const tapModel = { create, findOne } as never;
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
    const service = new AffiliateTrackingService(
      new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
      { providerFor: () => provider } as never,
      taps,
    );
    const request = { source, offer_id: 520, merchant_id: 42, deeplink: '' };
    return { service, taps, create, findOne, request };
  }

  it('switch on, Involve: the ready link carries t_<id of the recorded tap row>', async () => {
    process.env[SLOT_ENV] = '1';
    const { service, taps, create, request } = build('involve');
    const outcome = await service.mintForUserWithinBudget(
      request,
      userId,
      1_000,
    );
    await taps.flush();
    expect(create).toHaveBeenCalledTimes(1);
    const row = create.mock.calls[0][0];
    expect(outcome).toEqual({
      status: 'ready',
      deeplink: `${MINTED}&aff_sub3=t_${String(row._id)}`,
    });
  });

  it('switch on, another partner: the link is exactly as minted', async () => {
    process.env[SLOT_ENV] = '1';
    const { service, taps, request } = build('accesstrade');
    await expect(
      service.mintForUserWithinBudget(request, userId, 1_000),
    ).resolves.toEqual({ status: 'ready', deeplink: MINTED });
    await taps.flush();
  });

  it('switch off: the link is exactly as minted', async () => {
    delete process.env[SLOT_ENV];
    const { service, taps, request } = build('involve');
    await expect(
      service.mintForUserWithinBudget(request, userId, 1_000),
    ).resolves.toEqual({ status: 'ready', deeplink: MINTED });
    await taps.flush();
  });

  it("status poll: the cached link carries the member's tap that started the mint, and no row is written", async () => {
    process.env[SLOT_ENV] = '1';
    const recent = new Types.ObjectId().toHexString();
    const { service, taps, create, findOne, request } = build(
      'involve',
      recent,
    );
    await expect(service.readMintStatus(request, userId)).resolves.toEqual({
      status: 'ready',
      deeplink: `${MINTED}&aff_sub3=t_${recent}`,
    });
    expect(findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        flow: 'affiliate_tracking_link',
        partner: 'involve',
        offer_id: 520,
        result: 'success',
      }),
    );
    await taps.flush();
    expect(create).not.toHaveBeenCalled();
  });

  it('status poll with no recent tap: the cached link goes out unstamped', async () => {
    process.env[SLOT_ENV] = '1';
    const { service, request } = build('involve');
    await expect(service.readMintStatus(request, userId)).resolves.toEqual({
      status: 'ready',
      deeplink: MINTED,
    });
  });
});
