import { createHash } from 'node:crypto';

import {
  BadGatewayException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { OfferCashbackAllowedPort } from 'src/offer/offer-cashback-allowed.port';
import type { UserReadPort } from 'src/user/user-read.port';

import type {
  CachedDestinationRow,
  InvolveReadPort,
  ManualOfferRow,
  MintOfferRow,
} from './involve-read.port';
import type { InvolveStorageIndexPort } from './involve-storage-index.port';
import { MongoInvolveClickWriteAdapter } from './involve-click-write.mongo.adapter';
import { InvolveService } from './involve.service';
import { AFFILIATE_MINT_RESERVATION_COLLECTION } from './schemas/affiliate-mint-reservation.schema';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { MongoInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.mongo.adapter';
import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';

/**
 * #6465 Part 5b: what `InvolveService` does with the reads that moved behind
 * `InvolveReadPort` in this Part (a member's exact and legacy general links)
 * and with the shared cashback guard, which reads through the reader the port
 * hands out, with a stub for each port.
 *
 * The offer model and every other model throw on first touch; the link
 * model keeps only the writes Part 5b left in the service (the tap times,
 * the reservation collection), and the relink tests give the offer model its
 * one write (the repair). So a read that bypassed the port, or a guard call
 * handed the offer model, fails here by name. Since Part 6 the tap times and
 * the repair are sent by the click write adapter, built here over the same
 * stand-ins, so every expectation on them still reads the model's own call.
 */

const USER = '68bf99fed9667685c1637607';
const OFFER = 7001;
const MERCHANT = 8001;
const TARGET = 'https://shop.example.test/p/1';
const sha256 = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');
const TARGET_HASH = sha256(TARGET);

const REFUSAL = {
  statusCode: 422,
  code: 'CASHBACK_NOT_ALLOWED',
  message:
    'This cashback program is not available right now. Please try another shop.',
};

const untouchable = (name: string) =>
  new Proxy(
    {},
    {
      get(_target, property) {
        throw new Error(`${name} was touched: ${String(property)}`);
      },
    },
  );

/** The guard's three reads, answering from a fixed rule, each call logged in order. */
class StubCashbackReads extends OfferCashbackAllowedPort {
  readonly calls: string[] = [];

  constructor(
    private readonly rule: {
      flagged?: number[];
      wrapped?: Record<number, readonly unknown[]>;
      forbidden?: number[];
      failure?: Error;
    } = {},
  ) {
    super();
  }

  async existsFlaggedInvolveProgramme(offerId: number): Promise<boolean> {
    this.calls.push(`flagged ${offerId}`);
    if (this.rule.failure) throw this.rule.failure;
    return (this.rule.flagged ?? []).includes(offerId);
  }

  async distinctInvolveProviderOfferIds(
    offerId: number,
  ): Promise<readonly unknown[]> {
    this.calls.push(`wrapped ${offerId}`);
    if (this.rule.failure) throw this.rule.failure;
    return this.rule.wrapped?.[offerId] ?? [];
  }

  async existsInvolveProgrammeForbidden(programmeId: number): Promise<boolean> {
    this.calls.push(`forbidden ${programmeId}`);
    if (this.rule.failure) throw this.rule.failure;
    return (this.rule.forbidden ?? []).includes(programmeId);
  }

  async existsProgrammeForbiddenForSource(): Promise<boolean> {
    throw new Error('the Involve guard never reads a programme by network');
  }
}

/** A row as the port hands it out: the stored link whole, ids as hex. */
const exactRow = (fields: Partial<CachedDestinationRow> = {}) =>
  ({
    click_date: [],
    _id: '0fd100000000000000000001',
    offer_id: OFFER,
    merchant_id: MERCHANT,
    user_id: USER,
    deeplink: 'https://invol.co/cached-1',
    source: 'involve',
    destination_url: TARGET,
    destination_hash: TARGET_HASH,
    ...fields,
  }) as CachedDestinationRow;

const legacyRow = (fields: Partial<CachedDestinationRow> = {}) =>
  ({
    source: 'involve',
    click_date: [],
    _id: '0fd200000000000000000001',
    offer_id: OFFER,
    merchant_id: MERCHANT,
    user_id: USER,
    deeplink: 'https://invol.co/legacy-1',
    ...fields,
  }) as CachedDestinationRow;

const dto = (target = '') =>
  ({ offer_id: OFFER, merchant_id: MERCHANT, deeplink: target }) as never;

function build(
  options: {
    exact?: CachedDestinationRow | null;
    legacy?: CachedDestinationRow | null;
    cashback?: StubCashbackReads;
    manual?: ManualOfferRow | null;
    indexReady?: boolean;
    linkFailure?: Error;
    /** The offer model as the relink's repair write needs it, and nothing else. */
    offerWrites?: boolean;
  } = {},
) {
  const calls: string[] = [];
  const cashback = options.cashback ?? new StubCashbackReads();
  const involveRead = {
    findExactDestination: jest.fn(async (..._args: unknown[]) => {
      calls.push('exact');
      if (options.linkFailure) throw options.linkFailure;
      return options.exact ?? null;
    }),
    findLegacyGeneralDestination: jest.fn(async (..._args: unknown[]) => {
      calls.push('legacy');
      if (options.linkFailure) throw options.linkFailure;
      return options.legacy ?? null;
    }),
    offerCashbackAllowedReads: jest.fn(() => cashback),
    findManualOffer: jest.fn(async (..._args: unknown[]) => {
      calls.push('manual');
      return options.manual ?? null;
    }),
    findFeeMaxCap: jest.fn(async () => {
      calls.push('feeMaxCap');
      return { max_cap: 1000 };
    }),
  };
  const userRead = { existsById: jest.fn(async () => true) };
  const receipts = { insertOne: jest.fn().mockResolvedValue({}) };
  const reservations = { findOneAndUpdate: jest.fn(async () => null) };
  // Only the writes Part 5b left in the service: the tap times, and the
  // reservation and receipt collections. The click write adapter sends the
  // tap times and the receipt on this same stand-in since Part 6.
  const deeplinkModel = {
    updateOne: jest.fn().mockResolvedValue({}),
    db: {
      collection: jest.fn((name: string) =>
        name === AFFILIATE_MINT_RESERVATION_COLLECTION
          ? reservations
          : receipts,
      ),
    },
  };
  const storageIndex = {
    hasDestinationIdentityIndex: jest.fn(
      async () => options.indexReady ?? true,
    ),
    ensureManualActivationRetentionIndex: jest.fn(async () => undefined),
    ensureManualProviderIdentityIndex: jest.fn(async () => undefined),
  };
  const offerModel = options.offerWrites
    ? { updateOne: jest.fn().mockResolvedValue({}) }
    : untouchable('the offer model');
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
  const warn = jest
    .spyOn(
      (service as unknown as { logger: { warn: () => void } }).logger,
      'warn',
    )
    .mockImplementation(() => undefined);
  return {
    service,
    involveRead,
    cashback,
    offerModel: offerModel as { updateOne?: jest.Mock },
    deeplinkModel,
    reservations,
    receipts,
    warn,
    calls,
  };
}

/** The exact read the service asks the port for, for `dto(target)` and USER. */
const exactRead = (target = TARGET) => ({
  source: 'involve',
  userId: USER,
  offerId: OFFER,
  merchantId: MERCHANT,
  destinationHash: target
    ? sha256(target)
    : sha256('gogocash:affiliate:general-destination:v1'),
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('InvolveService cached links and the cashback guard through the ports (#6465 Part 5b)', () => {
  describe('readCachedAffiliateForUser', () => {
    it('runs the guard on the reader the port hands out, then asks the port for the exact link with the identity as text, and answers its row as it came', async () => {
      const row = exactRow();
      const { service, involveRead, cashback, calls } = build({ exact: row });

      await expect(
        service.readCachedAffiliateForUser(dto(TARGET), USER),
      ).resolves.toBe(row);

      expect(cashback.calls).toEqual([`flagged ${OFFER}`, `wrapped ${OFFER}`]);
      expect(involveRead.findExactDestination).toHaveBeenCalledTimes(1);
      expect(involveRead.findExactDestination).toHaveBeenCalledWith(
        exactRead(),
      );
      expect(calls).toEqual(['exact']);
    });

    it('refuses a card the guard flags with the 422, and reads no link', async () => {
      const cashback = new StubCashbackReads({ flagged: [OFFER] });
      const { service, calls } = build({ exact: exactRow(), cashback });

      const refusal = await service
        .readCachedAffiliateForUser(dto(TARGET), USER)
        .catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(UnprocessableEntityException);
      expect((refusal as UnprocessableEntityException).getResponse()).toEqual(
        REFUSAL,
      );
      expect(cashback.calls).toEqual([`flagged ${OFFER}`]);
      expect(calls).toEqual([]);
    });

    it('refuses a card whose wrapped programme, stored as text, the guard flags', async () => {
      const cashback = new StubCashbackReads({
        wrapped: { [OFFER]: ['7100'] },
        flagged: [7100],
      });
      const { service, calls } = build({ exact: exactRow(), cashback });

      await expect(
        service.readCachedAffiliateForUser(dto(TARGET), USER),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(cashback.calls).toEqual([
        `flagged ${OFFER}`,
        `wrapped ${OFFER}`,
        'flagged 7100',
      ]);
      expect(calls).toEqual([]);
    });

    it('answers 503 for a row whose stored destination is another', async () => {
      const { service } = build({
        exact: exactRow({ destination_url: 'https://shop.example.test/p/2' }),
      });

      await expect(
        service.readCachedAffiliateForUser(dto(TARGET), USER),
      ).rejects.toThrow(
        new ServiceUnavailableException(
          'Affiliate destination cache identity collision',
        ),
      );
    });

    it('answers 502 for a row whose stored link is not a trusted Involve link', async () => {
      const { service } = build({
        exact: exactRow({ deeplink: 'https://evil.example/track' }),
      });

      const refusal = await service
        .readCachedAffiliateForUser(dto(TARGET), USER)
        .catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(BadGatewayException);
      expect((refusal as Error).message).toBe(
        'Affiliate provider returned an untrusted tracking URL',
      );
    });

    it('rethrows a failed link read unchanged', async () => {
      const failure = new Error('database unavailable');
      const { service } = build({ linkFailure: failure });

      await expect(
        service.readCachedAffiliateForUser(dto(TARGET), USER),
      ).rejects.toBe(failure);
    });

    it('rethrows a failed guard read unchanged, never answers allowed, and reads no link', async () => {
      const failure = new Error('database unavailable');
      const cashback = new StubCashbackReads({ failure });
      const { service, calls } = build({ exact: exactRow(), cashback });

      await expect(
        service.readCachedAffiliateForUser(dto(TARGET), USER),
      ).rejects.toBe(failure);
      expect(calls).toEqual([]);
    });
  });

  describe('readCachedDestinationForUser', () => {
    it('serves the exact link and reads no legacy row; its tap write keeps the filter of the exact identity', async () => {
      const { service, involveRead, deeplinkModel, calls } = build({
        exact: exactRow(),
      });

      const served = await service.readCachedDestinationForUser(
        dto(TARGET),
        USER,
      );

      expect(served?.deeplink).toBe('https://invol.co/cached-1');
      expect(involveRead.findExactDestination).toHaveBeenCalledWith(
        exactRead(),
      );
      expect(calls).toEqual(['exact']);
      served?.recordTap();
      expect(deeplinkModel.updateOne).toHaveBeenCalledWith(
        {
          source: 'involve',
          user_id: new Types.ObjectId(USER),
          offer_id: OFFER,
          merchant_id: MERCHANT,
          destination_hash: TARGET_HASH,
        },
        { $push: { click_date: expect.any(Date) } },
      );
    });

    it('reuses the legacy general row the port finds for the member and the two ids, and its tap write names the row id the port gave', async () => {
      const row = legacyRow();
      const { service, involveRead, deeplinkModel, calls } = build({
        legacy: row,
      });

      const served = await service.readCachedDestinationForUser(dto(''), USER);

      expect(served?.deeplink).toBe('https://invol.co/legacy-1');
      expect(involveRead.findExactDestination).toHaveBeenCalledWith(
        exactRead(''),
      );
      expect(involveRead.findLegacyGeneralDestination).toHaveBeenCalledWith({
        userId: USER,
        offerId: OFFER,
        merchantId: MERCHANT,
      });
      expect(calls).toEqual(['exact', 'legacy']);
      expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
      served?.recordTap();
      expect(deeplinkModel.updateOne).toHaveBeenCalledWith(
        { _id: row._id, destination_hash: { $exists: false } },
        { $push: { click_date: expect.any(Date) } },
      );
    });

    it('ignores an untrusted legacy row with its warning, and answers null', async () => {
      const { service, warn } = build({
        legacy: legacyRow({ deeplink: 'https://evil.example/legacy' }),
      });

      await expect(
        service.readCachedDestinationForUser(dto(''), USER),
      ).resolves.toBeNull();
      expect(warn).toHaveBeenCalledWith(
        `Ignoring untrusted cached deeplink for offer ${OFFER} merchant ${MERCHANT}; minting fresh instead of failing the click-out.`,
      );
    });

    it('never reads the legacy row for a page link', async () => {
      const { service, calls } = build({ legacy: legacyRow() });

      await expect(
        service.readCachedDestinationForUser(dto(TARGET), USER),
      ).resolves.toBeNull();
      expect(calls).toEqual(['exact']);
    });
  });

  describe('createAffiliate', () => {
    it('answers the exact row the port gave, as it came, when the destination index is missing', async () => {
      const row = exactRow();
      const { service, cashback, warn } = build({
        exact: row,
        indexReady: false,
      });

      await expect(service.createAffiliate(dto(TARGET), USER)).resolves.toBe(
        row,
      );
      expect(cashback.calls).toEqual([`flagged ${OFFER}`, `wrapped ${OFFER}`]);
      expect(warn).toHaveBeenCalledWith(
        'Affiliate reservation cache reconciliation skipped because the exact destination index is unavailable.',
      );
    });

    it('answers the legacy row the port gave, as it came, after recording its tap with the row id the port gave', async () => {
      const row = legacyRow();
      const { service, deeplinkModel } = build({ legacy: row });

      await expect(service.createAffiliate(dto(''), USER)).resolves.toBe(row);
      expect(deeplinkModel.updateOne).toHaveBeenCalledWith(
        { _id: row._id, destination_hash: { $exists: false } },
        { $push: { click_date: expect.any(Date) } },
      );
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

    it('asks the reader the port hands out whether the wrapped programme forbids cashback, and refuses with the 422 before any fee read or receipt', async () => {
      const cashback = new StubCashbackReads({ forbidden: [4648] });
      const { service, receipts, calls } = build({ manual: MANUAL, cashback });

      const refusal = await service
        .activateManualOffer(USER, 9001)
        .catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(UnprocessableEntityException);
      expect((refusal as UnprocessableEntityException).getResponse()).toEqual(
        REFUSAL,
      );
      expect(cashback.calls).toEqual(['forbidden 4648']);
      expect(calls).toEqual(['manual']);
      expect(receipts.insertOne).not.toHaveBeenCalled();
    });
  });

  describe('the expired provider_started reclaim', () => {
    const reclaim = (service: InvolveService) => {
      const internals = service as unknown as {
        destinationIdentity(
          dto: unknown,
          userId: string,
        ): Record<string, unknown>;
        reclaimExpiredUncertainProviderStartedReservation(
          identity: unknown,
          ownerToken: string,
          attemptToken: string,
        ): Promise<unknown>;
      };
      return internals.reclaimExpiredUncertainProviderStartedReservation(
        internals.destinationIdentity(dto(TARGET), USER),
        'owner',
        'attempt',
      );
    };

    it('keeps the fence when the port finds the exact link, and writes no reservation', async () => {
      const { service, involveRead, reservations } = build({
        exact: exactRow(),
      });

      await expect(reclaim(service)).resolves.toBeNull();
      expect(involveRead.findExactDestination).toHaveBeenCalledWith(
        exactRead(),
      );
      expect(reservations.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('reclaims only when the port finds no link', async () => {
      const { service, reservations } = build({ exact: null });

      await expect(reclaim(service)).resolves.toBeNull();
      expect(reservations.findOneAndUpdate).toHaveBeenCalledTimes(1);
    });

    it('reads no link when the destination index is missing', async () => {
      const { service, involveRead, reservations } = build({
        indexReady: false,
      });

      await expect(reclaim(service)).resolves.toBeNull();
      expect(involveRead.findExactDestination).not.toHaveBeenCalled();
      expect(reservations.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });

  describe('the in-mint relink', () => {
    const STORED: MintOfferRow = {
      _id: '0fb100000000000000000001',
      offer_id: 349,
      merchant_id: 7349,
      offer_name: 'Shop',
      preview_url: 'https://shop.example/',
    };

    /** A fresh catalogue holding one unique replacement campaign, 777. */
    const withReplacement = (service: InvolveService) => {
      (service as unknown as { offerIndexCache: unknown }).offerIndexCache = {
        at: Date.now(),
        index: new Map([
          [
            777,
            {
              offer_id: 777,
              merchant_id: 888,
              preview_url: 'https://shop.example/',
              offer_name: 'Shop',
              tracking_link: 'https://track.example/relinked',
            },
          ],
        ]),
      };
      return (
        service as unknown as {
          relinkInvolveTrackingIdentity(stored: MintOfferRow): Promise<unknown>;
        }
      ).relinkInvolveTrackingIdentity(STORED);
    };

    it("reads the replacement programme's flag through the reader the port hands out, and relinks nothing when it forbids cashback", async () => {
      const cashback = new StubCashbackReads({ forbidden: [777] });
      const { service, offerModel } = build({ cashback, offerWrites: true });

      await expect(withReplacement(service)).resolves.toBeNull();
      expect(cashback.calls).toEqual(['forbidden 777']);
      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    it('answers skipped, with its warning, when that read fails, and never writes the repair', async () => {
      const cashback = new StubCashbackReads({
        failure: new Error('database unavailable'),
      });
      const { service, offerModel, warn } = build({
        cashback,
        offerWrites: true,
      });

      await expect(withReplacement(service)).resolves.toBe('skipped');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(
          'Involve relink skipped for offer 349: the cashback flag of replacement programme 777 could not be read (',
        ),
      );
      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    it('relinks onto the replacement when the reader finds it allowed, with one repair write', async () => {
      const cashback = new StubCashbackReads();
      const { service, offerModel } = build({ cashback, offerWrites: true });

      await expect(withReplacement(service)).resolves.toEqual({
        provider_offer_id: 777,
        provider_merchant_id: 888,
      });
      expect(cashback.calls).toEqual(['forbidden 777']);
      expect(offerModel.updateOne).toHaveBeenCalledTimes(1);
      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { _id: new Types.ObjectId(STORED._id) },
        { $set: expect.objectContaining({ provider_offer_id: 777 }) },
      );
    });
  });
});
