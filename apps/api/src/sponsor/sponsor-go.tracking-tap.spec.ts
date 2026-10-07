import { ServiceUnavailableException } from '@nestjs/common';
import { Types } from 'mongoose';

import { SponsorGoService } from './sponsor-go.service';

/**
 * #2873 — the Sponsor `/go` mint records one tap row per attempt (mint +
 * click-id overlay), success or failure, and the recorder never changes the
 * redirect or the click event.
 */
describe('SponsorGoService tracking taps (#2873)', () => {
  const USER = new Types.ObjectId().toHexString();

  function build(opts: {
    mint?: jest.Mock;
    taps?: Record<string, jest.Mock>;
    destinationKind?: string;
  }) {
    const link = {
      _id: new Types.ObjectId(),
      mission_id: new Types.ObjectId(),
      affiliate_network: 'accesstrade',
      destination_kind: opts.destinationKind ?? 'affiliate_mint',
      subid_map_json: {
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
      destination_url: 'https://merchant.example/landing',
    };
    const campaign = {
      _id: new Types.ObjectId(),
      quest_id: 'quest-1',
      source: 'accesstrade',
      offer_id: 520,
      merchant_id: 42,
      deeplink: 'https://merchant.example/landing',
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
    const taps =
      opts.taps ??
      (() => {
        const recordSuccess = jest.fn();
        const recordFailure = jest.fn();
        return {
          recordSuccess,
          recordFailure,
          deliverDeeplink: jest.fn((ctx: unknown, location: string) => {
            recordSuccess(ctx);
            return location;
          }),
        };
      })();
    const service = new SponsorGoService(
      { findOne: () => exec(link) } as never,
      { findById: () => exec(mission) } as never,
      { findById: () => exec(campaign) } as never,
      eventModel as never,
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

  it('a throwing recorder cannot fail the redirect', async () => {
    const boom = jest.fn(() => {
      throw new Error('recorder broke');
    });
    const { service } = build({
      taps: {
        recordSuccess: boom,
        recordFailure: boom,
        deliverDeeplink: boom,
      },
    });
    await expect(
      service.redirectAuthenticated('code-1', USER),
    ).resolves.toMatchObject({ location: expect.any(String) });
  });
});
