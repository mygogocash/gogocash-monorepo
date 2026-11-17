import 'reflect-metadata';
import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Request } from 'express';
import { Types } from 'mongoose';

import { InvolveController } from './involve.controller';
import { MongoTrackingTapDropCountAdapter } from 'src/tracking-tap/tracking-tap-drop-count.mongo.adapter';
import { MongoTrackingTapAdapter } from 'src/tracking-tap/tracking-tap.mongo.adapter';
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
    const tapModel = { create } as never;
    const taps = new TrackingTapService(
      new MongoTrackingTapAdapter(tapModel),
      new MongoTrackingTapDropCountAdapter(tapModel),
      {
        findOne: () => ({
          select: () => ({
            maxTimeMS: () => ({
              lean: () => Promise.resolve({ countries_iso: ['TH'] }),
            }),
          }),
        }),
      } as never,
    );
    const controller = new InvolveController(
      service as never,
      { capture: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      taps,
    );
    return { controller, taps, create };
  }

  it('create-affiliate: records a success row', async () => {
    const { controller, taps, create } = build({
      createAffiliate: jest.fn().mockResolvedValue({ deeplink: 'x' }),
      checkLegacyMintDestination: jest.fn().mockResolvedValue(undefined),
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
      checkLegacyMintDestination: jest.fn().mockResolvedValue(undefined),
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

  it('create-affiliate: a refused destination is recorded as a failure and nothing is minted (#2835)', async () => {
    const refusal = new BadRequestException(
      'deeplink host does not match the selected merchant',
    );
    const createAffiliate = jest.fn().mockResolvedValue({ deeplink: 'x' });
    const { controller, taps, create } = build({
      createAffiliate,
      checkLegacyMintDestination: jest.fn().mockRejectedValue(refusal),
    });
    await expect(
      controller.createAffiliate(
        { offer_id: 4648, merchant_id: 12, deeplink: 'https://evil.example/x' },
        req,
      ),
    ).rejects.toBe(refusal);
    await taps.flush();
    expect(createAffiliate).not.toHaveBeenCalled();
    expect(create.mock.calls[0][0]).toMatchObject({
      flow: 'involve_create_affiliate',
      result: 'failure',
      http_status: 400,
    });
  });

  it('create-affiliate: a failing tap write does not fail the redirect', async () => {
    const { controller, taps } = build(
      {
        createAffiliate: jest.fn().mockResolvedValue({ deeplink: 'x' }),
        checkLegacyMintDestination: jest.fn().mockResolvedValue(undefined),
      },
      jest.fn().mockRejectedValue(new Error('mongo down')),
    );
    await expect(
      controller.createAffiliate(
        { offer_id: 1, merchant_id: 2, deeplink: '' },
        req,
      ),
    ).resolves.toEqual({ deeplink: 'x' });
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
      activateManualOffer: jest
        .fn()
        .mockResolvedValue({ activationEventId: 'a', deeplink: 'd' }),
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
      createAffiliateAi: jest.fn().mockResolvedValue({ deeplink: 'x' }),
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
        createAffiliate: jest.fn().mockResolvedValue({ deeplink: 'x' }),
        checkLegacyMintDestination: jest.fn().mockResolvedValue(undefined),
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
        activateManualOffer: jest
          .fn()
          .mockResolvedValue({ activationEventId: 'a', deeplink: 'd' }),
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
        createAffiliateAi: jest.fn().mockResolvedValue({ deeplink: 'x' }),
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
        createAffiliate: jest.fn().mockResolvedValue({ deeplink: 'x' }),
        checkLegacyMintDestination: jest.fn().mockResolvedValue(undefined),
      });
      await expect(
        controller.createAffiliate(
          { offer_id: 4648, merchant_id: 12, deeplink: '' },
          {
            headers: { 'x-gogocash-client': 'android/1.0.10; rm -rf' },
            user: { sub: USER },
          } as unknown as Request,
        ),
      ).resolves.toEqual({ deeplink: 'x' });
      await taps.flush();
      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0][0]).toMatchObject({ result: 'success' });
      expect(create.mock.calls[0][0]).not.toHaveProperty('client_platform');
      expect(create.mock.calls[0][0]).not.toHaveProperty('client_version');
    });
  });

  describe('tap ID slot (#3109)', () => {
    const SLOT_ENV = 'TRACKING_TAP_ID_SLOT_ENABLED';
    const previous = process.env[SLOT_ENV];
    afterEach(() => {
      if (previous === undefined) delete process.env[SLOT_ENV];
      else process.env[SLOT_ENV] = previous;
    });
    const LINK = `https://invl.me/track?aff_sub=user_id%3A${USER}`;
    const tapIdOf = (row: Record<string, unknown>) => `t_${String(row._id)}`;

    it('switch off: every front door returns the link exactly as minted', async () => {
      delete process.env[SLOT_ENV];
      const { controller, taps } = build({
        createAffiliate: jest.fn().mockResolvedValue({ deeplink: LINK }),
        checkLegacyMintDestination: jest.fn().mockResolvedValue(undefined),
        registerXtraClick: jest.fn().mockResolvedValue({ deeplink: LINK }),
        activateManualOffer: jest
          .fn()
          .mockResolvedValue({ activationEventId: 'a', deeplink: LINK }),
      });
      await expect(
        controller.createAffiliate(
          { offer_id: 1, merchant_id: 2, deeplink: '' },
          req,
        ),
      ).resolves.toEqual({ deeplink: LINK });
      await expect(
        controller.registerXtraClick(
          { offer_id: 1, shop_id: 's' } as never,
          req,
        ),
      ).resolves.toEqual({ deeplink: LINK });
      await expect(
        controller.activateManualOffer({ offer_id: 900001 } as never, req),
      ).resolves.toEqual({ activationEventId: 'a', deeplink: LINK });
      await taps.flush();
    });

    it('switch on: each link carries aff_sub3 = t_<id of its own tap row>', async () => {
      process.env[SLOT_ENV] = '1';
      const { controller, taps, create } = build({
        createAffiliate: jest.fn().mockResolvedValue({ deeplink: LINK }),
        checkLegacyMintDestination: jest.fn().mockResolvedValue(undefined),
        registerXtraClick: jest.fn().mockResolvedValue({
          deeplink: LINK,
          merchantId: 9,
        }),
        activateManualOffer: jest
          .fn()
          .mockResolvedValue({ activationEventId: 'a', deeplink: LINK }),
        createAffiliateAi: jest.fn().mockResolvedValue({ deeplink: LINK }),
      });
      const created = (await controller.createAffiliate(
        { offer_id: 1, merchant_id: 2, deeplink: '' },
        req,
      )) as { deeplink: string };
      const xtra = await controller.registerXtraClick(
        { offer_id: 1, shop_id: 's' } as never,
        req,
      );
      const manual = await controller.activateManualOffer(
        { offer_id: 900001 } as never,
        req,
      );
      const ai = (await controller.createAffiliateAi(
        { offer_id: 1, merchant_id: 2 } as never,
        'member@example.com',
        req,
      )) as { deeplink: string };
      await taps.flush();
      const rows = create.mock.calls.map(([row]) => row);
      expect(rows).toHaveLength(4);
      const links = [
        created.deeplink,
        xtra.deeplink,
        manual.deeplink,
        ai.deeplink,
      ];
      links.forEach((deeplink, index) => {
        expect(deeplink).toBe(`${LINK}&aff_sub3=${tapIdOf(rows[index])}`);
        const url = new URL(deeplink);
        expect(url.searchParams.get('aff_sub')).toBe(`user_id:${USER}`);
        expect(url.searchParams.has('aff_sub2')).toBe(false);
      });
      expect(manual.activationEventId).toBe('a');
      expect(new Set(rows.map((row) => String(row._id))).size).toBe(4);
    });

    it('switch on: a failed mint is rethrown unchanged and its row is recorded once', async () => {
      process.env[SLOT_ENV] = '1';
      const error = new ServiceUnavailableException();
      const { controller, taps, create } = build({
        createAffiliate: jest.fn().mockRejectedValue(error),
        checkLegacyMintDestination: jest.fn().mockResolvedValue(undefined),
      });
      await expect(
        controller.createAffiliate(
          { offer_id: 1, merchant_id: 2, deeplink: '' },
          req,
        ),
      ).rejects.toBe(error);
      await taps.flush();
      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0][0]).toMatchObject({ result: 'failure' });
    });
  });

  it('works unchanged when the recorder is not wired', async () => {
    const controller = new InvolveController(
      {
        createAffiliate: jest.fn().mockResolvedValue({ deeplink: 'x' }),
        checkLegacyMintDestination: jest.fn().mockResolvedValue(undefined),
      } as never,
      { capture: jest.fn() } as never,
      {} as never,
    );
    await expect(
      controller.createAffiliate(
        { offer_id: 1, merchant_id: 2, deeplink: '' },
        req,
      ),
    ).resolves.toEqual({ deeplink: 'x' });
  });
});
