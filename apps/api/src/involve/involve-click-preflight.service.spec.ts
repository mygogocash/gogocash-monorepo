import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { OfferCashbackAllowedPort } from 'src/offer/offer-cashback-allowed.port';
import type { UserReadPort } from 'src/user/user-read.port';

import type {
  InvolveReadPort,
  ManualOfferRow,
  MintOfferRow,
  XtraOfferRow,
  XtraShopRow,
} from './involve-read.port';
import type { InvolveStorageIndexPort } from './involve-storage-index.port';
import { MongoInvolveClickWriteAdapter } from './involve-click-write.mongo.adapter';
import { InvolveService } from './involve.service';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { MongoInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.mongo.adapter';
import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';

/**
 * #6465 Part 5a: what `InvolveService` does with the reads that moved behind
 * `InvolveReadPort` (the legacy mint offer, the Xtra offer and shop, the manual
 * offer and the fee Max cap, the two reads of a mint attempt) and behind
 * `UserReadPort` (the member check of `createAffiliate`), with a stub for each
 * port.
 *
 * Every model the service holds throws on first touch, except the click row's
 * write. So a method that bypassed a port would fail here by name. Since
 * #6465 Part 5b the #3118 guard of `activateManualOffer` reads through the
 * reader the read port hands out, which finds no flagged programme here, so
 * the offer model is never touched either.
 */

const USER = '68bf99fed9667685c1637607';
const OFFER_ID = '68bf99fed9667685c1637608';

const untouchable = (name: string) =>
  new Proxy(
    {},
    {
      get(_target, property) {
        throw new Error(`${name} was touched: ${String(property)}`);
      },
    },
  );

type Calls = string[];

/** The cashback guard's reads, answering that no programme forbids cashback. */
class NothingFlagged extends OfferCashbackAllowedPort {
  async existsFlaggedInvolveProgramme(): Promise<boolean> {
    return false;
  }

  async distinctInvolveProviderOfferIds(): Promise<readonly unknown[]> {
    return [];
  }

  async existsInvolveProgrammeForbidden(): Promise<boolean> {
    return false;
  }

  async existsProgrammeForbiddenForSource(): Promise<boolean> {
    throw new Error('the Involve guard never reads a programme by network');
  }
}

function build(
  options: {
    exists?: boolean;
    legacy?: unknown;
    xtraOffer?: XtraOfferRow | null;
    xtraShop?: XtraShopRow | null;
    manual?: ManualOfferRow | null;
    feeMaxCap?: { max_cap?: number } | null;
    mintOffer?: MintOfferRow | null;
    rowExists?: boolean;
  } = {},
) {
  const calls: Calls = [];
  const involveRead = {
    findLegacyMintOffer: jest.fn(async (..._args: unknown[]) => {
      calls.push('legacy');
      return options.legacy ?? null;
    }),
    findXtraOffer: jest.fn(async (..._args: unknown[]) => {
      calls.push('xtraOffer');
      return options.xtraOffer ?? null;
    }),
    findActiveXtraShop: jest.fn(async (..._args: unknown[]) => {
      calls.push('xtraShop');
      return options.xtraShop ?? null;
    }),
    findManualOffer: jest.fn(async (..._args: unknown[]) => {
      calls.push('manual');
      return options.manual ?? null;
    }),
    findFeeMaxCap: jest.fn(async (..._args: unknown[]) => {
      calls.push('feeMaxCap');
      return options.feeMaxCap === undefined ? null : options.feeMaxCap;
    }),
    findMintOffer: jest.fn(async (..._args: unknown[]) => {
      calls.push('mintOffer');
      return options.mintOffer ?? null;
    }),
    involveOfferRowExists: jest.fn(async (..._args: unknown[]) => {
      calls.push('rowExists');
      return options.rowExists ?? false;
    }),
    offerCashbackAllowedReads: jest.fn(() => new NothingFlagged()),
  };
  const userRead = {
    existsById: jest.fn(async (..._args: unknown[]) => {
      calls.push('user');
      return options.exists ?? true;
    }),
  };
  const receipts = { insertOne: jest.fn().mockResolvedValue({}) };
  const deeplinkModel = {
    updateOne: jest.fn().mockResolvedValue({}),
    db: { collection: jest.fn(() => receipts) },
  };
  // Since #6465 Part 5b the #3118 guard of `activateManualOffer` reads
  // through the read port's reader, so the offer model is never touched.
  const offerModel = untouchable('the offer model');
  const storageIndex = {
    ensureManualActivationRetentionIndex: jest.fn(async () => undefined),
    ensureManualProviderIdentityIndex: jest.fn(async () => undefined),
  };
  const service = new InvolveService(
    { get: jest.fn(async () => 'token'), set: jest.fn() } as never,
    offerModel as never,
    deeplinkModel as never,
    untouchable('the user model') as never,
    untouchable('the category model') as never,
    untouchable('the conversion model') as never,
    untouchable('the fee rate model') as never,
    untouchable('the Xtra shop model') as never,
    untouchable('the category integrity service') as never,
    storageIndex as unknown as InvolveStorageIndexPort,
    involveRead as unknown as InvolveReadPort,
    userRead as unknown as UserReadPort,
    new MongoInvolveClickWriteAdapter(
      offerModel as never,
      deeplinkModel as never,
      untouchable('the user model') as never,
    ),
    new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
    new MongoInvolveMintReservationAdapter(deeplinkModel as never),
    new MongoInvolveCatalogueSyncAdapter(
      offerModel as never,
      untouchable('the fee rate model') as never,
    ),
  );
  return {
    service,
    involveRead,
    userRead,
    deeplinkModel,
    receipts,
    calls,
  };
}

/** A private method of the service, replaced for one test. */
const replace = (
  service: InvolveService,
  name: string,
  impl: (...args: never[]) => unknown,
): jest.Mock =>
  jest
    .spyOn(service as never, name as never)
    .mockImplementation(impl as never) as unknown as jest.Mock;

describe('InvolveService click preflight reads through the ports (#6465 Part 5a)', () => {
  describe('createAffiliate: the member check', () => {
    const dto = { offer_id: 1, merchant_id: 2, deeplink: '' } as never;

    it('answers 400 for an id that is not an ObjectId before it reads anything', async () => {
      const { service, userRead, calls } = build();

      await expect(
        service.createAffiliate(dto, 'not-a-valid-object-id'),
      ).rejects.toThrow(BadRequestException);
      expect(userRead.existsById).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
    });

    it('answers 404 User not found when the member does not exist, and mints nothing', async () => {
      const { service, userRead } = build({ exists: false });
      const mint = replace(service, 'createAffiliateForUser', async () => ({}));

      await expect(service.createAffiliate(dto, USER)).rejects.toThrow(
        new NotFoundException('User not found'),
      );
      expect(userRead.existsById).toHaveBeenCalledTimes(1);
      expect(mint).not.toHaveBeenCalled();
    });

    it('checks the member by the id it was given, and mints for that id in the form a stored _id prints as', async () => {
      const { service, userRead } = build();
      const mint = replace(service, 'createAffiliateForUser', async () => ({
        minted: true,
      }));
      const upper = USER.toUpperCase();

      await expect(
        service.createAffiliate(dto, upper, { shopNowPage: true }),
      ).resolves.toEqual({ minted: true });

      expect(userRead.existsById).toHaveBeenCalledWith(upper);
      expect(mint).toHaveBeenCalledWith(dto, USER, { shopNowPage: true });
    });

    it('rethrows a store failure of the check unchanged, and does not answer 404', async () => {
      const { service, userRead } = build();
      const down = new Error('database unavailable');
      userRead.existsById.mockRejectedValueOnce(down);
      const mint = replace(service, 'createAffiliateForUser', async () => ({}));

      await expect(service.createAffiliate(dto, USER)).rejects.toBe(down);
      expect(mint).not.toHaveBeenCalled();
    });
  });

  describe('checkLegacyMintDestination', () => {
    const dto = (over: Record<string, unknown> = {}) =>
      ({
        offer_id: '5031',
        merchant_id: '103877',
        deeplink: '',
        ...over,
      }) as never;

    it('asks the port for the offer by the two ids as numbers, and lets a general mint through', async () => {
      const { service, involveRead } = build({
        legacy: { offer_id: 5031, merchant_id: 103877 },
      });

      await expect(
        service.checkLegacyMintDestination(dto()),
      ).resolves.toBeUndefined();

      expect(involveRead.findLegacyMintOffer).toHaveBeenCalledTimes(1);
      expect(involveRead.findLegacyMintOffer).toHaveBeenCalledWith(
        5031,
        103877,
      );
    });

    it('answers OFFER_NOT_AVAILABLE when the port finds no offer', async () => {
      const { service } = build({ legacy: null });

      await expect(
        service.checkLegacyMintDestination(dto()),
      ).rejects.toMatchObject({
        response: { code: 'OFFER_NOT_AVAILABLE' },
      });
    });

    it.each([
      ['an offer_id that is zero', { offer_id: 0 }],
      ['a merchant_id that is not a number', { merchant_id: 'x' }],
    ])('refuses %s before the port is asked', async (_label, over) => {
      const { service, involveRead } = build();

      await expect(
        service.checkLegacyMintDestination(dto(over)),
      ).rejects.toMatchObject({ response: { code: 'MINT_IDENTITY_INVALID' } });
      expect(involveRead.findLegacyMintOffer).not.toHaveBeenCalled();
    });

    it('rethrows a store failure unchanged', async () => {
      const { service, involveRead } = build();
      const down = new Error('database unavailable');
      involveRead.findLegacyMintOffer.mockRejectedValueOnce(down);

      await expect(service.checkLegacyMintDestination(dto())).rejects.toBe(
        down,
      );
    });
  });

  describe('registerXtraClick', () => {
    const OFFER: XtraOfferRow = {
      _id: OFFER_ID,
      merchant_id: 77,
      offer_name: 'Shopee Thailand',
      offer_name_display: ' Shopee TH ',
    };
    const SHOP: XtraShopRow = {
      trackingLink: 'https://invol.co/xtra/shop-909?offer_id=4242',
      shopName: ' Mall Shop ',
    };

    afterEach(() => {
      jest.useRealTimers();
    });

    it.each([
      ['an offer id that is not a positive safe integer', [USER, 0, 909]],
      ['a shop id that is not a positive safe integer', [USER, 4242, -1]],
    ])('refuses %s before any read', async (_label, args) => {
      const { service, calls } = build();

      await expect(
        service.registerXtraClick(...(args as [string, number, number])),
      ).rejects.toThrow(BadRequestException);
      expect(calls).toEqual([]);
    });

    it('answers 404 Offer not found when the port finds no offer, and never reads the shop', async () => {
      const { service, involveRead, calls, deeplinkModel } = build({
        xtraOffer: null,
      });

      await expect(service.registerXtraClick(USER, 4242, 909)).rejects.toThrow(
        new NotFoundException('Offer not found'),
      );
      expect(involveRead.findXtraOffer).toHaveBeenCalledWith(4242);
      expect(calls).toEqual(['xtraOffer']);
      expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
    });

    it.each([
      ['no merchant id', { ...OFFER, merchant_id: undefined }],
      ['a merchant id of zero', { ...OFFER, merchant_id: 0 }],
    ])(
      'answers 503 for an offer with %s, and never reads the shop',
      async (_label, offer) => {
        const { service, calls } = build({ xtraOffer: offer });

        await expect(
          service.registerXtraClick(USER, 4242, 909),
        ).rejects.toThrow(ServiceUnavailableException);
        expect(calls).toEqual(['xtraOffer']);
      },
    );

    it('reads the shop of the offer it found, by that offer id as hex, the shop id, and the clock now', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-11-18T05:00:00.000Z'));
      const { service, involveRead, calls, deeplinkModel } = build({
        xtraOffer: OFFER,
        xtraShop: null,
      });

      await expect(service.registerXtraClick(USER, 4242, 909)).rejects.toThrow(
        new NotFoundException('Xtra shop not found'),
      );

      expect(involveRead.findActiveXtraShop).toHaveBeenCalledTimes(1);
      expect(involveRead.findActiveXtraShop).toHaveBeenCalledWith({
        offerId: OFFER_ID,
        shopId: 909,
        now: new Date('2026-11-18T05:00:00.000Z'),
      });
      expect(calls).toEqual(['xtraOffer', 'xtraShop']);
      expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
    });

    it('records the click with the offer merchant id and answers the decorated link and the trimmed names', async () => {
      const { service, deeplinkModel } = build({
        xtraOffer: OFFER,
        xtraShop: SHOP,
      });

      const answer = await service.registerXtraClick(USER, 4242, 909);

      expect(answer).toMatchObject({
        merchantId: 77,
        brandName: 'Shopee TH',
        shopName: 'Mall Shop',
      });
      expect(new URL(answer.deeplink).searchParams.get('aff_sub')).toBe(
        `user_id:${USER}`,
      );
      expect(deeplinkModel.updateOne).toHaveBeenCalledTimes(1);
      expect(deeplinkModel.updateOne.mock.calls[0][0]).toMatchObject({
        offer_id: 4242,
        merchant_id: 77,
      });
    });

    it('rethrows a store failure of either read unchanged, and records no click', async () => {
      const down = new Error('database unavailable');
      const first = build();
      first.involveRead.findXtraOffer.mockRejectedValueOnce(down);
      await expect(
        first.service.registerXtraClick(USER, 4242, 909),
      ).rejects.toBe(down);
      expect(first.calls).toEqual([]);

      const second = build({ xtraOffer: OFFER });
      second.involveRead.findActiveXtraShop.mockRejectedValueOnce(down);
      await expect(
        second.service.registerXtraClick(USER, 4242, 909),
      ).rejects.toBe(down);
      expect(second.deeplinkModel.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('activateManualOffer', () => {
    const MANUAL: ManualOfferRow = {
      merchant_id: 4648,
      tracking_link: 'https://invl.me/manual-link',
      provider_offer_id: 4648,
      provider_merchant_id: 103494,
      max_cap: 250,
      currency: 'THB',
      updatedAt: new Date('2026-07-30T12:00:00.000Z'),
    };

    it('asks the port for the manual offer by its id, answers 404 when there is none, and reads no fee', async () => {
      const { service, involveRead, calls } = build({ manual: null });

      await expect(service.activateManualOffer(USER, 99)).rejects.toThrow(
        new NotFoundException('Manual offer not found'),
      );
      expect(involveRead.findManualOffer).toHaveBeenCalledWith(99);
      expect(calls).toEqual(['manual']);
    });

    it('reads the offer, then the fee Max cap, and writes the receipt with the offer own Max cap when it has one', async () => {
      const { service, calls, receipts } = build({
        manual: MANUAL,
        feeMaxCap: { max_cap: 999 },
      });

      const answer = await service.activateManualOffer(USER, 99);

      expect(calls).toEqual(['manual', 'feeMaxCap']);
      expect(answer.activationEventId).toMatch(/^[0-9a-f]{24}$/);
      expect(receipts.insertOne).toHaveBeenCalledTimes(1);
      expect(receipts.insertOne.mock.calls[0][0]).toMatchObject({
        catalog_max_cap: 250,
        catalog_currency: 'THB',
        catalog_policy_version: MANUAL.updatedAt!.getTime(),
      });
    });

    it('falls back to the fee Max cap when the offer has none, and answers 503 when neither is a number', async () => {
      const withFee = build({
        manual: { ...MANUAL, max_cap: undefined },
        feeMaxCap: { max_cap: 999 },
      });
      await withFee.service.activateManualOffer(USER, 99);
      expect(withFee.receipts.insertOne.mock.calls[0][0]).toMatchObject({
        catalog_max_cap: 999,
      });

      const neither = build({
        manual: { ...MANUAL, max_cap: undefined },
        feeMaxCap: null,
      });
      await expect(
        neither.service.activateManualOffer(USER, 99),
      ).rejects.toThrow(
        new ServiceUnavailableException(
          'Manual offer financial policy is incomplete',
        ),
      );
      expect(neither.receipts.insertOne).not.toHaveBeenCalled();
    });

    it('rethrows a store failure of either read unchanged, and writes no receipt', async () => {
      const down = new Error('database unavailable');
      const first = build();
      first.involveRead.findManualOffer.mockRejectedValueOnce(down);
      await expect(first.service.activateManualOffer(USER, 99)).rejects.toBe(
        down,
      );

      const second = build({ manual: MANUAL });
      second.involveRead.findFeeMaxCap.mockRejectedValueOnce(down);
      await expect(second.service.activateManualOffer(USER, 99)).rejects.toBe(
        down,
      );
      expect(second.receipts.insertOne).not.toHaveBeenCalled();
    });
  });

  describe('runOwnedMintAttempt: the two offer reads', () => {
    const IDENTITY = {
      source: 'involve',
      user_id: new Types.ObjectId(USER),
      offer_id: 7001,
      merchant_id: 8001,
      destination_hash: 'hash',
      destination_url: '',
    };
    const STORED: MintOfferRow = {
      _id: OFFER_ID,
      offer_id: 7001,
      merchant_id: 8001,
      offer_name: 'Shop',
      provider_offer_id: 9001,
      provider_merchant_id: 9101,
    };
    const DTO = { offer_id: 7001, merchant_id: 8001, deeplink: '' } as never;
    const run = (service: InvolveService) =>
      (
        service as unknown as {
          runOwnedMintAttempt: (...args: unknown[]) => Promise<unknown>;
        }
      ).runOwnedMintAttempt(DTO, USER, IDENTITY, 'owner', 'attempt');

    /** Everything after the two reads is replaced: the reads are what is tested. */
    function arranged(options: Parameters<typeof build>[0]) {
      const built = build(options);
      replace(built.service, 'prepareInvolveAccessToken', async () => 'token');
      replace(built.service, 'markProviderStarted', async () => true);
      const generate = replace(
        built.service,
        'generateInvolveDeeplinkWithTrackingRelink',
        async () => ({
          data: { tracking_link: 'https://invol.co/aff_m?offer_id=7001' },
        }),
      );
      replace(built.service, 'persistProviderResult', async () => ({}));
      replace(built.service, 'finalizePersistedProviderResult', async () => ({
        finalized: true,
      }));
      const success = replace(
        built.service,
        'recordBrandMintCircuitSuccess',
        async () => undefined,
      );
      const failure = replace(
        built.service,
        'recordBrandMintCircuitFailure',
        async () => undefined,
      );
      return { ...built, generate, success, failure };
    }

    it('reads the live offer through the port by the identity offer id, and never reads the dead-row check when it finds one', async () => {
      const { service, involveRead, calls, generate } = arranged({
        mintOffer: STORED,
      });

      await run(service);

      expect(involveRead.findMintOffer).toHaveBeenCalledWith(7001);
      expect(involveRead.involveOfferRowExists).not.toHaveBeenCalled();
      expect(calls).toEqual(['mintOffer']);
      // The mint goes out on the programme the card was relinked to.
      expect(generate.mock.calls[0][0]).toMatchObject({
        offer_id: 9001,
        merchant_id: 9101,
      });
      expect(generate.mock.calls[0][2]).toBe(STORED);
    });

    it('answers 422 PROVIDER_PROGRAM_UNAVAILABLE when no live offer is found but a row of that offer id exists', async () => {
      const { service, involveRead, calls, generate } = arranged({
        mintOffer: null,
        rowExists: true,
      });

      await expect(run(service)).rejects.toThrow(UnprocessableEntityException);
      await expect(run(service)).rejects.toMatchObject({
        response: { code: 'PROVIDER_PROGRAM_UNAVAILABLE' },
      });

      expect(involveRead.involveOfferRowExists).toHaveBeenCalledWith(7001);
      expect(calls.slice(0, 2)).toEqual(['mintOffer', 'rowExists']);
      expect(generate).not.toHaveBeenCalled();
    });

    it('falls through to the identity ids when no row exists at all', async () => {
      const { service, calls, generate, success } = arranged({
        mintOffer: null,
        rowExists: false,
      });

      await run(service);

      expect(calls).toEqual(['mintOffer', 'rowExists']);
      expect(generate.mock.calls[0][0]).toMatchObject({
        offer_id: 7001,
        merchant_id: 8001,
      });
      expect(generate.mock.calls[0][2]).toBeNull();
      expect(success).toHaveBeenCalledWith(undefined);
    });

    it('hands the circuit the offer id as an ObjectId, on a success and on an uncertain failure, as it did before the read moved', async () => {
      const ok = arranged({ mintOffer: STORED });
      await run(ok.service);
      const given = ok.success.mock.calls[0][0] as unknown;
      expect(given).toBeInstanceOf(Types.ObjectId);
      expect((given as Types.ObjectId).toHexString()).toBe(OFFER_ID);

      const failed = arranged({ mintOffer: STORED });
      failed.generate.mockRejectedValueOnce(new Error('network dropped'));
      await expect(run(failed.service)).rejects.toThrow();
      const failedWith = failed.failure.mock.calls[0][0] as unknown;
      expect(failedWith).toBeInstanceOf(Types.ObjectId);
      expect((failedWith as Types.ObjectId).toHexString()).toBe(OFFER_ID);
    });

    it('rethrows a store failure of either read unchanged, before any provider step', async () => {
      const down = new Error('database unavailable');
      const first = arranged({});
      first.involveRead.findMintOffer.mockRejectedValueOnce(down);
      await expect(run(first.service)).rejects.toBe(down);
      expect(first.generate).not.toHaveBeenCalled();

      const second = arranged({ mintOffer: null });
      second.involveRead.involveOfferRowExists.mockRejectedValueOnce(down);
      await expect(run(second.service)).rejects.toBe(down);
      expect(second.generate).not.toHaveBeenCalled();
    });
  });
});
