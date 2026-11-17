import { ServiceUnavailableException } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoTrackingTapDropCountAdapter } from 'src/tracking-tap/tracking-tap-drop-count.mongo.adapter';
import { MongoTrackingTapAdapter } from 'src/tracking-tap/tracking-tap.mongo.adapter';
import { TrackingTapService } from 'src/tracking-tap/tracking-tap.service';

import { SponsorGoService } from './sponsor-go.service';
import { MongoSponsorGoAdapter } from './sponsor-go.mongo.adapter';

/**
 * #2873 — the Sponsor `/go` mint records one tap row per attempt (mint +
 * click-id overlay), success or failure, and the recorder never changes the
 * redirect or the click event.
 */
describe('SponsorGoService tracking taps (#2873)', () => {
  const USER = new Types.ObjectId().toHexString();

  function build(opts: {
    mint?: jest.Mock;
    taps?: Record<string, jest.Mock> | TrackingTapService;
    destinationKind?: string;
    network?: 'accesstrade' | 'involve';
    /** #4938: the campaign deeplink and the mission destination, when a test needs them apart. */
    campaignDeeplink?: string;
    missionDestination?: string;
  }) {
    const network = opts.network ?? 'accesstrade';
    const link = {
      _id: new Types.ObjectId(),
      mission_id: new Types.ObjectId(),
      affiliate_network: network,
      destination_kind: opts.destinationKind ?? 'affiliate_mint',
      subid_map_json:
        network === 'involve'
          ? {
              network: 'involve',
              click_id_param: 'aff_sub2',
              protected_params: ['aff_sub', 'aff_sub1'],
              notes: '',
            }
          : {
              network: 'accesstrade',
              click_id_param: 'sub5',
              protected_params: ['sub1'],
              notes: '',
            },
    };
    const mission = {
      _id: new Types.ObjectId(),
      campaign_id: new Types.ObjectId(),
      status: 'live',
      destination_url:
        opts.missionDestination ?? 'https://merchant.example/landing',
    };
    const campaign = {
      _id: new Types.ObjectId(),
      quest_id: 'quest-1',
      source: 'accesstrade',
      offer_id: 520,
      merchant_id: 42,
      deeplink: opts.campaignDeeplink ?? 'https://merchant.example/landing',
    };
    const exec = (value: unknown) => ({ exec: () => Promise.resolve(value) });
    const eventModel = { create: jest.fn().mockResolvedValue({}) };
    const tracking = {
      mintForUser:
        opts.mint ??
        jest
          .fn()
          .mockResolvedValue({ deeplink: 'https://atrk.example/c?sub1=u' }),
    };
    const taps = opts.taps ?? {
      recordSuccess: jest.fn(),
      recordFailure: jest.fn(),
    };
    const service = new SponsorGoService(
      new MongoSponsorGoAdapter(
        { findOne: () => exec(link) } as never,
        { findById: () => exec(mission) } as never,
        { findById: () => exec(campaign) } as never,
        eventModel as never,
      ),
      tracking as never,
      taps as never,
    );
    return { service, taps, eventModel };
  }

  it('records a success with partner, offer and merchant', async () => {
    const { service, taps } = build({});
    const result = await service.redirectAuthenticated('code-1', USER);
    expect(result.location).toContain('sub5=');
    expect(taps.recordSuccess).toHaveBeenCalledWith(
      expect.objectContaining({
        flow: 'sponsor_go',
        partner: 'accesstrade',
        userId: USER,
        offerId: 520,
        merchantId: 42,
      }),
    );
  });

  it('records the app build on success and on failure (#3096)', async () => {
    const client = { platform: 'android' as const, version: '1.0.10' };
    const ok = build({});
    await ok.service.redirectAuthenticated('code-1', USER, client);
    expect(ok.taps.recordSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ flow: 'sponsor_go', client }),
    );

    const failing = build({
      mint: jest.fn().mockRejectedValue(new Error('partner down')),
    });
    await failing.service
      .redirectAuthenticated('code-1', USER, client)
      .catch(() => undefined);
    expect(failing.taps.recordFailure).toHaveBeenCalledWith(
      expect.objectContaining({ flow: 'sponsor_go', client }),
      expect.anything(),
    );
  });

  it('records a mint failure with the code the member received', async () => {
    const { service, taps, eventModel } = build({
      mint: jest.fn().mockRejectedValue(new Error('partner down')),
    });
    const error = await service
      .redirectAuthenticated('code-1', USER)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(taps.recordFailure).toHaveBeenCalledWith(
      expect.objectContaining({ flow: 'sponsor_go', offerId: 520 }),
      error,
    );
    expect(eventModel.create).not.toHaveBeenCalled();
  });

  it('does not record a SaaS redirect (no tracking link is made)', async () => {
    const { service, taps } = build({ destinationKind: 'saas_redirect' });
    await service.redirectAuthenticated('code-1', USER);
    expect(taps.recordSuccess).not.toHaveBeenCalled();
    expect(taps.recordFailure).not.toHaveBeenCalled();
  });

  /*
   * #4938 (founder decision D12): a sponsor mission's destination_url refuses a
   * partner tracking link, so an affiliate mission that needs the offer's own
   * tracking link carries it in the campaign's deeplink, which the mint reads
   * first. This pins that order.
   */
  it('mints from the campaign deeplink before the mission destination (#4938)', async () => {
    const mint = jest
      .fn()
      .mockResolvedValue({ deeplink: 'https://atrk.example/c?sub1=u' });
    const { service } = build({
      mint,
      campaignDeeplink: 'https://atth.me/offer-520',
      missionDestination: 'https://merchant.example/landing',
    });
    await service.redirectAuthenticated('code-1', USER);
    expect(mint).toHaveBeenCalledWith(
      expect.objectContaining({ deeplink: 'https://atth.me/offer-520' }),
      USER,
    );
  });

  describe('tap ID slot (#3109)', () => {
    const SLOT_ENV = 'TRACKING_TAP_ID_SLOT_ENABLED';
    const previous = process.env[SLOT_ENV];
    afterEach(() => {
      if (previous === undefined) delete process.env[SLOT_ENV];
      else process.env[SLOT_ENV] = previous;
    });
    function realTaps() {
      const create = jest.fn().mockResolvedValue({});
      const tapModel = { create } as never;
      const taps = new TrackingTapService(
        new MongoTrackingTapAdapter(tapModel),
        new MongoTrackingTapDropCountAdapter(tapModel),
        {
          findOne: () => ({
            select: () => ({
              maxTimeMS: () => ({ lean: () => Promise.resolve(null) }),
            }),
          }),
        } as never,
      );
      return { taps, create };
    }

    it('switch on, Involve: the redirect carries t_<tap row id> after the click_id overlay', async () => {
      process.env[SLOT_ENV] = '1';
      const { taps, create } = realTaps();
      const { service } = build({
        network: 'involve',
        taps,
        mint: jest.fn().mockResolvedValue({
          deeplink: `https://invl.me/x?aff_sub=user_id%3A${USER}`,
        }),
      });
      const { location } = await service.redirectAuthenticated('code-1', USER);
      await taps.flush();
      const url = new URL(location);
      expect(url.searchParams.get('aff_sub')).toBe(`user_id:${USER}`);
      expect(url.searchParams.get('aff_sub2')).toEqual(expect.any(String));
      expect(url.searchParams.get('aff_sub3')).toBe(
        `t_${String(create.mock.calls[0][0]._id)}`,
      );
    });

    it('switch on, another network: the redirect is unchanged', async () => {
      process.env[SLOT_ENV] = '1';
      const { taps } = realTaps();
      const { service } = build({ taps });
      const { location } = await service.redirectAuthenticated('code-1', USER);
      await taps.flush();
      expect(new URL(location).searchParams.has('aff_sub3')).toBe(false);
    });
  });

  it('a throwing recorder cannot fail the redirect', async () => {
    const boom = jest.fn(() => {
      throw new Error('recorder broke');
    });
    const { service } = build({
      taps: { recordSuccess: boom, recordFailure: boom },
    });
    await expect(
      service.redirectAuthenticated('code-1', USER),
    ).resolves.toMatchObject({ location: expect.any(String) });
  });
});
