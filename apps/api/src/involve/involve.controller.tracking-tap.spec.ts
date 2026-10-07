import 'reflect-metadata';
import { ServiceUnavailableException } from '@nestjs/common';
import { Request } from 'express';
import { Types } from 'mongoose';

import { InvolveController } from './involve.controller';
import { TrackingTapService } from 'src/tracking-tap/tracking-tap.service';

/**
 * #2873 — every Involve front door records one tap row, success or failure,
 * and the recorder can never change what the customer receives.
 */
describe('InvolveController tracking taps (#2873)', () => {
  const USER = new Types.ObjectId().toHexString();
  const req = { headers: {}, user: { sub: USER } } as unknown as Request;

  function build(
    service: Record<string, jest.Mock>,
    create: jest.Mock = jest.fn().mockResolvedValue({}),
  ) {
    const taps = new TrackingTapService(
      { create } as never,
      {
        findOne: () => ({
          select: () => ({
            maxTimeMS: () => ({
              lean: () => Promise.resolve({ countries_iso: ['TH'] }),
            }),
          }),
        }),
      } as never,
      { updateOne: jest.fn().mockResolvedValue({}) } as never,
    );
    const controller = new InvolveController(
      service as never,
      { capture: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      {} as never,
      taps,
    );
    return { controller, taps, create };
  }

  it('create-affiliate: records a success row', async () => {
    const { controller, taps, create } = build({
      createAffiliate: jest
        .fn()
        .mockResolvedValue({ deeplink: 'https://invl.me/track' }),
    });
    await controller.createAffiliate(
      { offer_id: 4648, merchant_id: 12, deeplink: '' },
      req,
    );
    await taps.flush();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toMatchObject({
      flow: 'involve_create_affiliate',
      partner: 'involve',
      offer_id: 4648,
      merchant_id: 12,
      result: 'success',
      countries: ['TH'],
    });
    expect(String(create.mock.calls[0][0].user_id)).toBe(USER);
  });

  it('create-affiliate: records the failure and rethrows the same error', async () => {
    const error = new ServiceUnavailableException({
      code: 'AFFILIATE_MINT_PENDING',
    });
    const { controller, taps, create } = build({
      createAffiliate: jest.fn().mockRejectedValue(error),
    });
    await expect(
      controller.createAffiliate(
        { offer_id: 4648, merchant_id: 12, deeplink: '' },
        req,
      ),
    ).rejects.toBe(error);
    await taps.flush();
    expect(create.mock.calls[0][0]).toMatchObject({
      flow: 'involve_create_affiliate',
      result: 'failure',
      failure_code: 'AFFILIATE_MINT_PENDING',
      http_status: 503,
    });
  });

  it('create-affiliate: a failing tap write does not fail the redirect', async () => {
    const { controller, taps } = build(
      {
        createAffiliate: jest
          .fn()
          .mockResolvedValue({ deeplink: 'https://invl.me/track' }),
      },
      jest.fn().mockRejectedValue(new Error('mongo down')),
    );
    await expect(
      controller.createAffiliate(
        { offer_id: 1, merchant_id: 2, deeplink: '' },
        req,
      ),
    ).resolves.toEqual({
      deeplink: expect.stringMatching(
        /^https:\/\/invl\.me\/track\?aff_sub3=t_[0-9a-f]{24}$/,
      ),
    });
    await taps.flush();
  });

  it('xtra-click: records shop id on success and on failure', async () => {
    const registerXtraClick = jest
      .fn()
      .mockResolvedValueOnce({
        deeplink: 'https://invl.me/x',
        merchantId: 9,
        brandName: 'b',
        shopName: 's',
      })
      .mockRejectedValueOnce(new ServiceUnavailableException());
    const { controller, taps, create } = build({ registerXtraClick });
    await controller.registerXtraClick(
      { offer_id: 77, shop_id: 'shop-a' } as never,
      req,
    );
    await expect(
      controller.registerXtraClick(
        { offer_id: 77, shop_id: 'shop-a' } as never,
        req,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    await taps.flush();
    expect(create.mock.calls.map((c) => c[0].result)).toEqual([
      'success',
      'failure',
    ]);
    for (const [row] of create.mock.calls) {
      expect(row).toMatchObject({
        flow: 'involve_xtra_click',
        partner: 'involve',
        offer_id: 77,
        shop_id: 'shop-a',
      });
    }
  });

  it('manual-click: records partner manual', async () => {
    const { controller, taps, create } = build({
      activateManualOffer: jest.fn().mockResolvedValue({
        activationEventId: 'a',
        deeplink: 'https://invl.me/manual',
      }),
    });
    await controller.activateManualOffer({ offer_id: 900001 } as never, req);
    await taps.flush();
    expect(create.mock.calls[0][0]).toMatchObject({
      flow: 'involve_manual_click',
      partner: 'manual',
      offer_id: 900001,
      result: 'success',
    });
  });

  it('create-affiliate-ai: records the tap without a member id or email', async () => {
    const { controller, taps, create } = build({
      createAffiliateAi: jest
        .fn()
        .mockResolvedValue({ deeplink: 'https://invl.me/track' }),
    });
    await controller.createAffiliateAi(
      { offer_id: 5031, merchant_id: 3 } as never,
      'someone@example.com',
    );
    await taps.flush();
    const row = create.mock.calls[0][0];
    expect(row).toMatchObject({
      flow: 'involve_create_affiliate_ai',
      partner: 'involve',
      offer_id: 5031,
      result: 'success',
    });
    expect(row.user_id).toBeUndefined();
    expect(JSON.stringify(row)).not.toContain('example.com');
  });

  describe('client build header (#3096)', () => {
    const appReq = {
      headers: { 'x-gogocash-client': 'android/1.0.10' },
      user: { sub: USER },
    } as unknown as Request;
    const BUILD = { client_platform: 'android', client_version: '1.0.10' };

    it('create-affiliate: stores the build from X-GoGoCash-Client', async () => {
      const { controller, taps, create } = build({
        createAffiliate: jest
          .fn()
          .mockResolvedValue({ deeplink: 'https://invl.me/track' }),
      });
      await controller.createAffiliate(
        { offer_id: 4648, merchant_id: 12, deeplink: '' },
        appReq,
      );
      await taps.flush();
      expect(create.mock.calls[0][0]).toMatchObject(BUILD);
    });

    it('xtra-click: stores the build on success and on failure', async () => {
      const registerXtraClick = jest
        .fn()
        .mockResolvedValueOnce({
          deeplink: 'https://invl.me/x',
          merchantId: 9,
          brandName: 'b',
          shopName: 's',
        })
        .mockRejectedValueOnce(new ServiceUnavailableException());
      const { controller, taps, create } = build({ registerXtraClick });
      await controller.registerXtraClick(
        { offer_id: 77, shop_id: 'shop-a' } as never,
        appReq,
      );
      await expect(
        controller.registerXtraClick(
          { offer_id: 77, shop_id: 'shop-a' } as never,
          appReq,
        ),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      await taps.flush();
      expect(create).toHaveBeenCalledTimes(2);
      for (const [row] of create.mock.calls) {
        expect(row).toMatchObject(BUILD);
      }
    });

    it('manual-click: stores the build', async () => {
      const { controller, taps, create } = build({
        activateManualOffer: jest.fn().mockResolvedValue({
          activationEventId: 'a',
          deeplink: 'https://invl.me/manual',
        }),
      });
      await controller.activateManualOffer(
        { offer_id: 900001 } as never,
        appReq,
      );
      await taps.flush();
      expect(create.mock.calls[0][0]).toMatchObject(BUILD);
    });

    it('create-affiliate-ai: stores the build when the caller sends one', async () => {
      const { controller, taps, create } = build({
        createAffiliateAi: jest
          .fn()
          .mockResolvedValue({ deeplink: 'https://invl.me/track' }),
      });
      await controller.createAffiliateAi(
        { offer_id: 5031, merchant_id: 3 } as never,
        'someone@example.com',
        { headers: { 'x-gogocash-client': 'web/3.1' } } as unknown as Request,
      );
      await taps.flush();
      expect(create.mock.calls[0][0]).toMatchObject({
        client_platform: 'web',
        client_version: '3.1',
      });
    });

    it('a malformed header is dropped and the tap is still written', async () => {
      const { controller, taps, create } = build({
        createAffiliate: jest
          .fn()
          .mockResolvedValue({ deeplink: 'https://invl.me/track' }),
      });
      await expect(
        controller.createAffiliate(
          { offer_id: 4648, merchant_id: 12, deeplink: '' },
          {
            headers: { 'x-gogocash-client': 'android/1.0.10; rm -rf' },
            user: { sub: USER },
          } as unknown as Request,
        ),
      ).resolves.toEqual({
        deeplink: expect.stringMatching(
          /^https:\/\/invl\.me\/track\?aff_sub3=t_[0-9a-f]{24}$/,
        ),
      });
      await taps.flush();
      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0][0]).toMatchObject({ result: 'success' });
      expect(create.mock.calls[0][0]).not.toHaveProperty('client_platform');
      expect(create.mock.calls[0][0]).not.toHaveProperty('client_version');
    });
  });

  it('works unchanged when the recorder is not wired', async () => {
    const controller = new InvolveController(
      {
        createAffiliate: jest
          .fn()
          .mockResolvedValue({ deeplink: 'https://invl.me/track' }),
      } as never,
      { capture: jest.fn() } as never,
      {} as never,
      {} as never,
    );
    await expect(
      controller.createAffiliate(
        { offer_id: 1, merchant_id: 2, deeplink: '' },
        req,
      ),
    ).resolves.toEqual({ deeplink: 'https://invl.me/track' });
  });
});
