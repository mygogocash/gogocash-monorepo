import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import type {
  OfferDeletePort,
  OfferHistoryKey,
  StoredOfferRow,
} from './offer-delete.port';
import { OfferService } from './offer.service';

/**
 * #6463 Part 17: `OfferService.removeOffer` on a stub `OfferDeletePort`, so the
 * service's own decisions are pinned apart from any store: which branch runs,
 * the admin's country scope, the provider-bound refusal before any read, the
 * guard reads in order with the saved-link read skipped once a tap is found,
 * the token each call carries (none, `null`, or the run's own, the same one
 * for every call in the run), the media journal, and what happens after the
 * fenced run fails: the authoritative read on the primary decides between a
 * committed delete, the run's own error, and 503 when it cannot tell.
 *
 * Written before the move and run against main's service first: every model
 * is a stand-in that throws when reached, so main's service fails each case
 * that reads or writes a row.
 */
const OFFER = new Types.ObjectId('6463170100000000000000aa');
const offerId = OFFER.toHexString();
const CLEANUP_KEY = `offer-delete:${offerId}:v1`;

const INVOLVE_PROGRAMME = {
  _id: OFFER,
  source: 'involve',
  offer_id: 501,
  countries_iso: ['TH'],
};

const TH_ADMIN: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_ADMIN: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const ACTOR = { id: '65f0c0ffee1234567890abce', label: 'ops' };

function ownedAsset(ownerKey: string) {
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: ownerKey,
    owner_attempt_token: 'offer-delete-attempt',
    url: `https://media.example/${ownerKey}.png`,
    bucket: 'media',
    object_key: `brands/${ownerKey}/offer-delete-attempt/${'a'.repeat(64)}.png`,
    sha256: 'a'.repeat(64),
    original_name: `${ownerKey}.png`,
  };
}

/** A model the service must no longer reach: every property throws. */
function unreachable(model: string): never {
  return new Proxy(
    {},
    {
      get: (_target, property) => {
        if (property === 'then' || typeof property === 'symbol') {
          return undefined;
        }
        throw new Error(
          `removeOffer reached the ${model} model; every call goes through OfferDeletePort`,
        );
      },
    },
  ) as never;
}

type PortCall = { method: string; args: unknown[] };

/**
 * A stub port: each method is a jest.fn that logs its call, then its start
 * and end (one microtask apart), so a test can tell calls sent one after
 * another from calls sent together.
 */
function stubPort() {
  const calls: PortCall[] = [];
  const timeline: string[] = [];
  const settle = async <T>(method: string, args: unknown[], answer: T) => {
    calls.push({ method, args });
    timeline.push(`start ${method}`);
    await Promise.resolve();
    timeline.push(`end ${method}`);
    return answer;
  };
  const answers = {
    offer: INVOLVE_PROGRAMME as StoredOfferRow | null,
    offerOnPrimary: null as StoredOfferRow | null,
    stored: true,
    deleted: true,
    deletedInRun: true,
    orders: false,
    taps: false,
    savedLinks: false,
    claims: false,
  };
  const port = {
    findOffer: jest.fn((id: string, tx?: TransactionToken) =>
      settle('findOffer', tx === undefined ? [id] : [id, tx], answers.offer),
    ),
    findOfferOnPrimary: jest.fn((id: string) =>
      settle('findOfferOnPrimary', [id], answers.offerOnPrimary),
    ),
    offerIsStored: jest.fn((id: string) =>
      settle('offerIsStored', [id], answers.stored),
    ),
    deleteOfferUnlessProviderBound: jest.fn((id: string) =>
      settle('deleteOfferUnlessProviderBound', [id], answers.deleted),
    ),
    deleteOfferUnlessProviderBoundInRun: jest.fn(
      (id: string, tx: TransactionToken) =>
        settle(
          'deleteOfferUnlessProviderBoundInRun',
          [id, tx],
          answers.deletedInRun,
        ),
    ),
    deleteFavorites: jest.fn((id: string, tx: TransactionToken | null) =>
      settle('deleteFavorites', [id, tx], undefined),
    ),
    removeFromTopBrands: jest.fn((id: string, tx: TransactionToken | null) =>
      settle('removeFromTopBrands', [id, tx], undefined),
    ),
    deleteSearchBoosts: jest.fn((id: string, tx: TransactionToken | null) =>
      settle('deleteSearchBoosts', [id, tx], undefined),
    ),
    hasOrders: jest.fn(
      (id: string, programme: OfferHistoryKey, tx: TransactionToken | null) =>
        settle('hasOrders', [id, programme, tx], answers.orders),
    ),
    hasTrackingTaps: jest.fn(
      (id: string, programme: OfferHistoryKey, tx: TransactionToken | null) =>
        settle('hasTrackingTaps', [id, programme, tx], answers.taps),
    ),
    hasSavedLinks: jest.fn(
      (id: string, programme: OfferHistoryKey, tx: TransactionToken | null) =>
        settle('hasSavedLinks', [id, programme, tx], answers.savedLinks),
    ),
    hasClaims: jest.fn((id: string, tx: TransactionToken | null) =>
      settle('hasClaims', [id, tx], answers.claims),
    ),
  };
  return {
    port: port as unknown as OfferDeletePort & typeof port,
    calls,
    timeline,
    answers,
    methods: () => calls.map((call) => call.method),
  };
}

/** The session a stand-in connection hands each run. */
const SESSION = {
  withTransaction: async (work: () => Promise<unknown>) => work(),
  endSession: async () => undefined,
};
const runs = new MongoTransactionAdapter({
  startSession: async () => SESSION,
} as never);

describe('OfferService.removeOffer on OfferDeletePort (#6463 Part 17)', () => {
  let stub: ReturnType<typeof stubPort>;
  let tokens: TransactionToken[];
  let categoryIntegrity: {
    withNormalWrite: jest.Mock;
    withIntegrityMutationWithTx: jest.Mock;
  };
  let policyMediaCleanup: {
    journalCommandOwnedAssets: jest.Mock;
    processRequest: jest.Mock;
  };
  let adminActivity: { append: jest.Mock };
  let service: OfferService;

  /** The enforced branch's run: a real token from a stand-in connection. */
  const runWithToken = (fn: (tx: TransactionToken) => Promise<unknown>) =>
    runs.run(async (tx) => {
      tokens.push(tx);
      return fn(tx);
    });

  const legacy = () =>
    categoryIntegrity.withNormalWrite.mockImplementation(
      ({ legacy: branch }: { legacy: () => Promise<unknown> }) => branch(),
    );

  beforeEach(() => {
    stub = stubPort();
    tokens = [];
    categoryIntegrity = {
      withNormalWrite: jest.fn(
        ({ enforced }: { enforced: () => Promise<unknown> }) => enforced(),
      ),
      withIntegrityMutationWithTx: jest.fn(runWithToken),
    };
    policyMediaCleanup = {
      journalCommandOwnedAssets: jest
        .fn()
        .mockResolvedValue([{ _id: 'cleanup-row' }]),
      processRequest: jest.fn().mockResolvedValue({ deleted: 1, pending: 0 }),
    };
    adminActivity = { append: jest.fn().mockResolvedValue(undefined) };

    const positional: unknown[] = [
      unreachable('Offer'),
      unreachable('Brand'),
      unreachable('Deeplink'),
      unreachable('User'),
      unreachable('Category'),
      unreachable('Coupon'),
      unreachable('FavoriteOffer'),
      unreachable('Banner'),
      unreachable('AllBrandBanner'),
      unreachable('TopBrandConfig'),
      unreachable('LandingRailConfig'),
      unreachable('MissionOrder'),
      unreachable('Quest'),
      unreachable('FeaturedSearchTerm'),
      unreachable('SearchBoostRule'),
      unreachable('SearchBlacklist'),
      {},
      categoryIntegrity,
      {},
      {},
      policyMediaCleanup,
      unreachable('Conversion'),
      {},
    ];
    service = new (
      OfferService as unknown as new (...args: unknown[]) => OfferService
    )(...positional);
    // Property-injected in Nest, so set the same way.
    Object.assign(service, {
      offerDelete: stub.port,
      adminActivity,
    });
  });

  it('refuses an id that is not one with 404, before any read', async () => {
    await expect(service.removeOffer('not-an-id')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(stub.calls).toEqual([]);
    expect(categoryIntegrity.withNormalWrite).not.toHaveBeenCalled();
  });

  describe('before the latch (the legacy delete)', () => {
    beforeEach(legacy);

    it('reads the offer, sends the four guard reads one after another with null, deletes it, then the three cascade writes together with null', async () => {
      await expect(service.removeOffer(offerId)).resolves.toEqual({
        message: 'Offer deleted successfully',
      });

      expect(stub.calls).toEqual([
        { method: 'findOffer', args: [offerId] },
        { method: 'hasOrders', args: [offerId, INVOLVE_PROGRAMME, null] },
        { method: 'hasTrackingTaps', args: [offerId, INVOLVE_PROGRAMME, null] },
        { method: 'hasSavedLinks', args: [offerId, INVOLVE_PROGRAMME, null] },
        { method: 'hasClaims', args: [offerId, null] },
        { method: 'deleteOfferUnlessProviderBound', args: [offerId] },
        { method: 'deleteFavorites', args: [offerId, null] },
        { method: 'removeFromTopBrands', args: [offerId, null] },
        { method: 'deleteSearchBoosts', args: [offerId, null] },
      ]);
      // The guard reads one after another; the cascade writes together.
      expect(stub.timeline.slice(2, 10)).toEqual([
        'start hasOrders',
        'end hasOrders',
        'start hasTrackingTaps',
        'end hasTrackingTaps',
        'start hasSavedLinks',
        'end hasSavedLinks',
        'start hasClaims',
        'end hasClaims',
      ]);
      expect(stub.timeline.slice(-6)).toEqual([
        'start deleteFavorites',
        'start removeFromTopBrands',
        'start deleteSearchBoosts',
        'end deleteFavorites',
        'end removeFromTopBrands',
        'end deleteSearchBoosts',
      ]);
      expect(
        categoryIntegrity.withIntegrityMutationWithTx,
      ).not.toHaveBeenCalled();
      expect(policyMediaCleanup.processRequest).not.toHaveBeenCalled();
    });

    it('sends no guard read for an offer that is gone, and answers 404 once the delete finds nothing stored', async () => {
      stub.answers.offer = null;
      stub.answers.deleted = false;
      stub.answers.stored = false;

      await expect(service.removeOffer(offerId)).rejects.toThrow(
        new NotFoundException('Offer not found'),
      );

      expect(stub.methods()).toEqual([
        'findOffer',
        'deleteOfferUnlessProviderBound',
        'offerIsStored',
      ]);
    });

    it('answers 409 and writes nothing more when the delete refuses an offer that is still stored (bound since the read)', async () => {
      stub.answers.deleted = false;
      stub.answers.stored = true;

      await expect(service.removeOffer(offerId)).rejects.toThrow(
        new ConflictException(
          'Provider-bound manual offers must be disabled, not deleted',
        ),
      );

      expect(stub.methods().slice(-2)).toEqual([
        'deleteOfferUnlessProviderBound',
        'offerIsStored',
      ]);
    });

    it.each<[string, Record<string, unknown>]>([
      [
        'is not manual',
        {
          source: 'involve',
          provider_offer_id: 4648,
          provider_merchant_id: 103494,
        },
      ],
      [
        'stores provider_offer_id as text',
        {
          source: 'manual',
          provider_offer_id: '4648',
          provider_merchant_id: 103494,
        },
      ],
      [
        'stores no provider_merchant_id',
        { source: 'manual', provider_offer_id: 4648 },
      ],
    ])(
      'does not refuse a programme that %s itself: the guard reads and the delete go out',
      async (_case, fields) => {
        stub.answers.offer = { _id: OFFER, ...fields };

        await expect(service.removeOffer(offerId)).resolves.toEqual({
          message: 'Offer deleted successfully',
        });

        expect(stub.methods()).toContain('hasOrders');
        expect(stub.methods()).toContain('deleteOfferUnlessProviderBound');
      },
    );

    it('refuses a provider-bound manual programme with 409 before any guard read or delete', async () => {
      stub.answers.offer = {
        _id: OFFER,
        source: 'manual',
        provider_offer_id: 4648,
        provider_merchant_id: 103494,
      };

      await expect(service.removeOffer(offerId)).rejects.toThrow(
        'Provider-bound manual offers must be disabled, not deleted',
      );

      expect(stub.methods()).toEqual(['findOffer']);
    });

    it('refuses a programme with an order with 409 OFFER_DELETE_BLOCKED and deletes nothing', async () => {
      stub.answers.orders = true;

      await expect(service.removeOffer(offerId)).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'OFFER_DELETE_BLOCKED',
          message: expect.stringContaining('orders'),
        }),
      });

      expect(stub.methods()).toEqual([
        'findOffer',
        'hasOrders',
        'hasTrackingTaps',
        'hasSavedLinks',
        'hasClaims',
      ]);
    });
  });

  describe('after the latch (the fenced delete)', () => {
    it("sends every read and write in one run, each with that run's token, in order, one after another, then cleans up", async () => {
      await expect(service.removeOffer(offerId)).resolves.toEqual({
        message: 'Offer deleted successfully',
      });

      expect(
        categoryIntegrity.withIntegrityMutationWithTx,
      ).toHaveBeenCalledTimes(1);
      expect(tokens).toHaveLength(1);
      const [tx] = tokens;
      expect(stub.methods()).toEqual([
        'findOffer',
        'hasOrders',
        'hasTrackingTaps',
        'hasSavedLinks',
        'hasClaims',
        'deleteFavorites',
        'removeFromTopBrands',
        'deleteSearchBoosts',
        'deleteOfferUnlessProviderBoundInRun',
      ]);
      for (const call of stub.calls) {
        expect(call.args[0]).toBe(offerId);
        expect(call.args[call.args.length - 1]).toBe(tx);
      }
      // MongoDB forbids parallel operations on one transaction session.
      expect(stub.timeline).toEqual(
        stub
          .methods()
          .flatMap((method) => [`start ${method}`, `end ${method}`]),
      );
      expect(
        policyMediaCleanup.journalCommandOwnedAssets,
      ).not.toHaveBeenCalled();
      expect(policyMediaCleanup.processRequest).toHaveBeenCalledWith(
        CLEANUP_KEY,
      );
    });

    it("journals the offer's tracked media with the run's token, after the guard and before the cascade", async () => {
      const logo = ownedAsset('offer-delete-logo');
      const banner = ownedAsset('offer-delete-banner');
      stub.answers.offer = {
        ...INVOLVE_PROGRAMME,
        logo_asset: logo,
        banner_asset: banner,
      };
      policyMediaCleanup.journalCommandOwnedAssets.mockImplementation(
        async () => {
          stub.calls.push({ method: 'journalCommandOwnedAssets', args: [] });
          return [];
        },
      );

      await service.removeOffer(offerId);

      expect(
        policyMediaCleanup.journalCommandOwnedAssets,
      ).toHaveBeenCalledTimes(1);
      const [input, tx] =
        policyMediaCleanup.journalCommandOwnedAssets.mock.calls[0];
      expect(tx).toBe(tokens[0]);
      expect(input).toEqual(
        expect.objectContaining({
          owner_type: 'offer',
          owner_id: OFFER,
          request_key: CLEANUP_KEY,
          attempt_token: CLEANUP_KEY,
          reason: 'content-delete',
          assets: [logo, banner],
          payload_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
      );
      expect(stub.methods().slice(4, 6)).toEqual([
        'hasClaims',
        'journalCommandOwnedAssets',
      ]);
      expect(stub.methods()[6]).toBe('deleteFavorites');
    });

    it('ends the run quietly for an offer that is gone, and still runs the cleanup and answers success', async () => {
      stub.answers.offer = null;

      await expect(service.removeOffer(offerId)).resolves.toEqual({
        message: 'Offer deleted successfully',
      });

      expect(stub.methods()).toEqual(['findOffer']);
      expect(policyMediaCleanup.processRequest).toHaveBeenCalledWith(
        CLEANUP_KEY,
      );
    });

    it('refuses a provider-bound manual programme with 409 before any guard read, and rethrows it once the primary still has the offer', async () => {
      const bound = {
        _id: OFFER,
        source: 'manual',
        provider_offer_id: 4648,
        provider_merchant_id: 103494,
      };
      stub.answers.offer = bound;
      stub.answers.offerOnPrimary = bound;

      await expect(service.removeOffer(offerId)).rejects.toThrow(
        'Provider-bound manual offers must be disabled, not deleted',
      );

      expect(stub.methods()).toEqual(['findOffer', 'findOfferOnPrimary']);
      expect(policyMediaCleanup.processRequest).not.toHaveBeenCalled();
    });

    it.each([
      ['before the latch', true],
      ['after the latch', false],
    ])(
      '%s, answers the provider-bound 409, not the history 409, for a provider-bound programme that also has history, and sends no history read',
      async (_branch, beforeLatch) => {
        if (beforeLatch) legacy();
        const bound = {
          ...INVOLVE_PROGRAMME,
          source: 'manual',
          provider_offer_id: 4648,
          provider_merchant_id: 103494,
        };
        stub.answers.offer = bound;
        stub.answers.offerOnPrimary = bound;
        stub.answers.orders = true;
        stub.answers.claims = true;

        await expect(service.removeOffer(offerId)).rejects.toThrow(
          new ConflictException(
            'Provider-bound manual offers must be disabled, not deleted',
          ),
        );

        expect(stub.methods()).toEqual(
          beforeLatch ? ['findOffer'] : ['findOffer', 'findOfferOnPrimary'],
        );
      },
    );

    it('answers 409 "Offer changed" when the delete in the run takes no row, the primary still having the offer', async () => {
      stub.answers.deletedInRun = false;
      stub.answers.offerOnPrimary = INVOLVE_PROGRAMME;

      await expect(service.removeOffer(offerId)).rejects.toThrow(
        new ConflictException('Offer changed; refresh and retry'),
      );
      expect(policyMediaCleanup.processRequest).not.toHaveBeenCalled();
    });

    describe('the history guard', () => {
      const blocked = (what: string) => ({
        status: 409,
        response: expect.objectContaining({
          code: 'OFFER_DELETE_BLOCKED',
          message: expect.stringContaining(what),
        }),
      });

      beforeEach(() => {
        stub.answers.offerOnPrimary = INVOLVE_PROGRAMME;
      });

      it.each<[string, 'orders' | 'taps' | 'savedLinks' | 'claims', string]>([
        ['an order', 'orders', 'has orders.'],
        ['a Shop now tap', 'taps', 'has Shop now taps.'],
        ['a saved link', 'savedLinks', 'has Shop now taps.'],
        ['a missing-order claim', 'claims', 'has missing-order claims.'],
      ])(
        'refuses a programme with %s alone, writes nothing, and names it',
        async (_case, kind, named) => {
          stub.answers[kind] = true;

          await expect(service.removeOffer(offerId)).rejects.toMatchObject(
            blocked(named),
          );

          expect(stub.methods()).not.toContain('deleteFavorites');
          expect(stub.methods()).not.toContain(
            'deleteOfferUnlessProviderBoundInRun',
          );
          expect(
            policyMediaCleanup.journalCommandOwnedAssets,
          ).not.toHaveBeenCalled();
          expect(policyMediaCleanup.processRequest).not.toHaveBeenCalled();
        },
      );

      it('sends no saved-link read once a tap is found', async () => {
        stub.answers.taps = true;

        await expect(service.removeOffer(offerId)).rejects.toMatchObject(
          blocked('Shop now taps'),
        );

        expect(stub.methods()).toEqual([
          'findOffer',
          'hasOrders',
          'hasTrackingTaps',
          'hasClaims',
          'findOfferOnPrimary',
        ]);
      });

      it('names all three kinds when the programme has orders, taps and claims', async () => {
        stub.answers.orders = true;
        stub.answers.savedLinks = true;
        stub.answers.claims = true;

        await expect(service.removeOffer(offerId)).rejects.toMatchObject({
          status: 409,
          response: {
            statusCode: 409,
            code: 'OFFER_DELETE_BLOCKED',
            message:
              'This programme cannot be deleted because it has orders, Shop now taps and missing-order claims. Deleting it would break those records. Switch it Off instead: members stop seeing it and its history stays.',
          },
        });
      });
    });

    describe('when the run fails, the authoritative read on the primary decides', () => {
      const commitLost = new Error('commit response lost');

      beforeEach(() => {
        categoryIntegrity.withIntegrityMutationWithTx.mockImplementationOnce(
          async (fn: (tx: TransactionToken) => Promise<unknown>) => {
            await runWithToken(fn);
            throw commitLost;
          },
        );
      });

      it('the offer is gone: the run committed, so the cleanup runs and the answer is a success', async () => {
        stub.answers.offerOnPrimary = null;

        await expect(service.removeOffer(offerId)).resolves.toEqual({
          message: 'Offer deleted successfully',
        });

        expect(stub.methods().slice(-1)).toEqual(['findOfferOnPrimary']);
        expect(stub.port.findOfferOnPrimary).toHaveBeenCalledWith(offerId);
        expect(policyMediaCleanup.processRequest).toHaveBeenCalledWith(
          CLEANUP_KEY,
        );
      });

      it("the offer is still there: the run's own error is rethrown and no cleanup runs", async () => {
        stub.answers.offerOnPrimary = INVOLVE_PROGRAMME;

        await expect(service.removeOffer(offerId)).rejects.toBe(commitLost);

        expect(policyMediaCleanup.processRequest).not.toHaveBeenCalled();
      });

      it("a store duplicate that ends the run reaches the caller as the store's own error, as through the session bridge before the move", async () => {
        const storeDuplicate = Object.assign(
          new Error('E11000 duplicate key'),
          {
            code: 11000,
          },
        );
        categoryIntegrity.withIntegrityMutationWithTx.mockReset();
        categoryIntegrity.withIntegrityMutationWithTx.mockRejectedValueOnce(
          new DuplicateKeyError(undefined, { cause: storeDuplicate }),
        );
        stub.answers.offerOnPrimary = INVOLVE_PROGRAMME;

        await expect(service.removeOffer(offerId)).rejects.toBe(storeDuplicate);

        expect(policyMediaCleanup.processRequest).not.toHaveBeenCalled();
      });

      it('the primary read fails: 503 OFFER_DELETE_OUTCOME_UNCERTAIN with the key, and no cleanup runs', async () => {
        stub.port.findOfferOnPrimary.mockRejectedValueOnce(
          new Error('primary offline'),
        );

        await expect(service.removeOffer(offerId)).rejects.toMatchObject({
          status: 503,
          response: {
            statusCode: 503,
            code: 'OFFER_DELETE_OUTCOME_UNCERTAIN',
            message:
              'Offer deletion outcome is uncertain; media cleanup was refused.',
            request_key: CLEANUP_KEY,
          },
        });
        // The run itself went through, and its failure sent the primary read.
        expect(stub.methods()).toContain('deleteOfferUnlessProviderBoundInRun');
        expect(stub.port.findOfferOnPrimary).toHaveBeenCalledWith(offerId);
        expect(policyMediaCleanup.processRequest).not.toHaveBeenCalled();
      });
    });

    it('answers 503 OFFER_MEDIA_CLEANUP_PENDING when the cleanup fails after the delete', async () => {
      policyMediaCleanup.processRequest.mockRejectedValueOnce(
        new Error('bucket offline'),
      );

      await expect(service.removeOffer(offerId)).rejects.toMatchObject({
        status: 503,
        response: expect.objectContaining({
          code: 'OFFER_MEDIA_CLEANUP_PENDING',
          request_key: CLEANUP_KEY,
        }),
      });
    });

    it('answers the cleanup key when media is still pending', async () => {
      policyMediaCleanup.processRequest.mockResolvedValueOnce({
        deleted: 0,
        pending: 1,
      });

      await expect(service.removeOffer(offerId)).resolves.toEqual({
        message: 'Offer deleted successfully',
        media_cleanup_pending: true,
        media_cleanup_request_key: CLEANUP_KEY,
      });
    });
  });

  describe("the admin's country scope and the activity row", () => {
    it('reads the offer first, outside any run, for a country admin and refuses one out of scope with 403 before any write', async () => {
      await expect(
        service.removeOffer(offerId, VN_ADMIN),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(stub.calls).toEqual([{ method: 'findOffer', args: [offerId] }]);
      expect(categoryIntegrity.withNormalWrite).not.toHaveBeenCalled();
    });

    it("answers 403 for a country admin out of scope before any of the delete's own refusals: a provider-bound programme with history", async () => {
      stub.answers.offer = {
        ...INVOLVE_PROGRAMME,
        source: 'manual',
        provider_offer_id: 4648,
        provider_merchant_id: 103494,
      };
      stub.answers.orders = true;

      await expect(
        service.removeOffer(offerId, VN_ADMIN, ACTOR),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(stub.methods()).toEqual(['findOffer']);
      expect(categoryIntegrity.withNormalWrite).not.toHaveBeenCalled();
    });

    it('answers 404 for a country admin when the offer is gone, before any write', async () => {
      stub.answers.offer = null;

      await expect(service.removeOffer(offerId, TH_ADMIN)).rejects.toThrow(
        new NotFoundException('Offer not found'),
      );
      expect(categoryIntegrity.withNormalWrite).not.toHaveBeenCalled();
    });

    it('appends the activity row with the geo metadata after an in-scope delete by an actor', async () => {
      await service.removeOffer(offerId, TH_ADMIN, ACTOR);

      expect(stub.calls[0]).toEqual({ method: 'findOffer', args: [offerId] });
      expect(adminActivity.append).toHaveBeenCalledTimes(1);
      expect(adminActivity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_id: ACTOR.id,
          actor_label: ACTOR.label,
          action: 'offer.deleted',
          entity_type: 'offer',
          entity_id: offerId,
          summary: 'Deleted offer',
        }),
      );
    });

    it('sends no read before the branch for head office without an actor, and appends no activity', async () => {
      await service.removeOffer(offerId);

      expect(stub.calls[0]).toEqual({
        method: 'findOffer',
        args: [offerId, tokens[0]],
      });
      expect(stub.calls.map((call) => call.method)).not.toContain(
        'findOfferOnPrimary',
      );
      expect(adminActivity.append).not.toHaveBeenCalled();
    });

    it('reads the offer first for head office with an actor, and appends the activity row', async () => {
      await service.removeOffer(offerId, undefined, ACTOR);

      expect(stub.calls[0]).toEqual({ method: 'findOffer', args: [offerId] });
      expect(adminActivity.append).toHaveBeenCalledTimes(1);
    });

    it('appends no activity row when the first read found no offer, though the fenced delete answers success', async () => {
      stub.answers.offer = null;

      await expect(
        service.removeOffer(offerId, undefined, ACTOR),
      ).resolves.toEqual({ message: 'Offer deleted successfully' });

      expect(adminActivity.append).not.toHaveBeenCalled();
    });

    it('appends no activity row for a country admin in scope with no actor, though the first read found the offer', async () => {
      await expect(service.removeOffer(offerId, TH_ADMIN)).resolves.toEqual({
        message: 'Offer deleted successfully',
      });

      expect(stub.calls[0]).toEqual({ method: 'findOffer', args: [offerId] });
      expect(adminActivity.append).not.toHaveBeenCalled();
    });

    it('appends nothing, and still deletes, when no activity writer is injected', async () => {
      Object.assign(service, { adminActivity: undefined });

      await expect(
        service.removeOffer(offerId, TH_ADMIN, ACTOR),
      ).resolves.toEqual({ message: 'Offer deleted successfully' });

      expect(adminActivity.append).not.toHaveBeenCalled();
      expect(stub.methods()).toContain('deleteOfferUnlessProviderBoundInRun');
    });
  });
});
