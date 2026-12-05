import { createHash } from 'node:crypto';

import {
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { OfferCashbackAllowedPort } from 'src/offer/offer-cashback-allowed.port';
import type { UserReadPort } from 'src/user/user-read.port';

import { BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD } from './brand-mint-circuit';
import type {
  BrandMintFailureCount,
  DestinationLinkCreated,
  InvolveClickWritePort,
} from './involve-click-write.port';
import type {
  CachedDestinationRow,
  InvolveReadPort,
  MintOfferRow,
} from './involve-read.port';
import type { InvolveStorageIndexPort } from './involve-storage-index.port';
import { InvolveService } from './involve.service';
import { AFFILIATE_MINT_RESERVATION_COLLECTION } from './schemas/affiliate-mint-reservation.schema';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';
import { MongoInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.mongo.adapter';
import {
  type MintIdentity,
  mintReservationRow,
  storedMintReservation,
} from './testing/mint-reservation-rows';

/**
 * #6465 Part 6: what `InvolveService` does around the writes that moved
 * behind `InvolveClickWritePort`, with a stub for every port. CI runs this
 * file.
 *
 * The contract pins what each write does to the rows and the adapter spec
 * what it sends. This file pins what stays in the service: which write
 * follows which, what each is handed, which answer of the port leads where
 * (`'duplicate'`, `null`, `false`), and what happens when one write fails on
 * its own while every other call works.
 *
 * Every model throws on first touch, except the link model's connection,
 * which still holds the mint reservation (Parts 7 and 8). So a write that
 * bypassed the port fails here by name.
 */

const USER = '68bf99fed9667685c1637607';
const OFFER = 7001;
const MERCHANT = 8001;
const TARGET = 'https://shop.example.test/p/1';
const CARD = new Types.ObjectId('0fb100000000000000000001');
const sha256 = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');

const untouchable = (name: string) =>
  new Proxy(
    {},
    {
      get(_target, property) {
        throw new Error(`${name} was touched: ${String(property)}`);
      },
    },
  );

/** The guard's reads: every programme allows cashback. */
class AllowingCashbackReads extends OfferCashbackAllowedPort {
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
    return false;
  }
}

const exactRow = (fields: Partial<CachedDestinationRow> = {}) =>
  ({
    _id: '0fd100000000000000000001',
    offer_id: OFFER,
    merchant_id: MERCHANT,
    user_id: USER,
    deeplink: 'https://invol.co/cached-1',
    click_date: [],
    source: 'involve',
    destination_url: TARGET,
    destination_hash: sha256(TARGET),
    ...fields,
  }) as CachedDestinationRow;

const legacyRow = (): CachedDestinationRow =>
  ({
    _id: '0fd200000000000000000001',
    offer_id: OFFER,
    merchant_id: MERCHANT,
    user_id: USER,
    deeplink: 'https://invol.co/legacy-1',
    click_date: [],
    source: 'involve',
  }) as CachedDestinationRow;

const dto = (target = '') =>
  ({ offer_id: OFFER, merchant_id: MERCHANT, deeplink: target }) as never;

/** The exact identity the service asks both ports with, for `dto(target)`. */
const exactRead = (target = TARGET) => ({
  source: 'involve',
  userId: USER,
  offerId: OFFER,
  merchantId: MERCHANT,
  destinationHash: target
    ? sha256(target)
    : sha256('gogocash:affiliate:general-destination:v1'),
});

type Writes = { [K in keyof InvolveClickWritePort]: jest.Mock };

/** What each method of the stub port answers; a test replaces one to change it. */
type Answers = { [K in keyof InvolveClickWritePort]: () => unknown };

const defaultAnswers = (): Answers => ({
  findMemberIdByEmail: () => USER,
  createDestinationLink: () =>
    ({
      outcome: 'created',
      row: exactRow({ deeplink: 'https://invol.co/minted-1' }),
    }) satisfies DestinationLinkCreated,
  recordXtraClick: () => undefined,
  insertManualActivationReceipt: () => undefined,
  touchExactDestination: () => null,
  appendExactTap: () => undefined,
  appendLegacyTap: () => undefined,
  saveTrackingRelink: () => undefined,
  countBrandMintFailure: () =>
    ({
      consecutive_mint_failures: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
      offer_id: OFFER,
      offer_name_display: 'Shop X',
    }) satisfies BrandMintFailureCount,
  hideLiveBrandAfterMintFailures: () => true,
  hideListedBrandAfterMintFailures: () => true,
  markBrandUnavailableAfterMintFailures: () => undefined,
  closeBrandMintCircuit: () => undefined,
});

/** An answer that refuses the call. */
const refusing = (failure: unknown) => () => {
  throw failure;
};

/**
 * A click write port whose every method remembers its call, in `order`, and
 * then answers what `answers` says, so a method a test makes fail is still
 * in the order of the calls.
 */
function clickWrites(order: string[], answers: Answers): Writes {
  const names = Object.keys(answers) as Array<keyof InvolveClickWritePort>;
  return Object.fromEntries(
    names.map((name) => [
      name,
      jest.fn(async (..._args: unknown[]) => {
        order.push(name);
        return answers[name]();
      }),
    ]),
  ) as Writes;
}

function build(options: { exact?: Array<CachedDestinationRow | null> } = {}) {
  const order: string[] = [];
  const answers = defaultAnswers();
  const writes = clickWrites(order, answers);
  /** The reservation the mint's last step re-reads. */
  const held: { reservation: unknown } = { reservation: null };
  const exactAnswers = [...(options.exact ?? [])];
  const involveRead = {
    offerCashbackAllowedReads: jest.fn(() => new AllowingCashbackReads()),
    findExactDestination: jest.fn(async (..._args: unknown[]) => {
      order.push('read:exact');
      return exactAnswers.length > 0 ? exactAnswers.shift() : null;
    }),
    findLegacyGeneralDestination: jest.fn(async (..._args: unknown[]) => {
      order.push('read:legacy');
      return legacyRow();
    }),
    findXtraOffer: jest.fn(async () => ({
      _id: CARD.toHexString(),
      merchant_id: MERCHANT,
      offer_name_display: 'Shop X',
    })),
    findActiveXtraShop: jest.fn(async () => ({
      trackingLink: 'https://invol.co/xtra-3001',
      shopName: 'Xtra Shop',
    })),
    findManualOffer: jest.fn(async () => ({
      merchant_id: 9101,
      tracking_link: 'https://invol.co/manual-9001',
      provider_offer_id: OFFER,
      provider_merchant_id: MERCHANT,
      tracking_days: 30,
      confirm_days: 60,
      max_cap: 500,
      currency: 'thb',
      updatedAt: new Date('2026-11-01T05:00:00.000Z'),
    })),
    findFeeMaxCap: jest.fn(async () => ({ max_cap: 1000 })),
  };
  const reservations = {
    findOne: jest.fn(async () => held.reservation),
    updateOne: jest.fn(async () => {
      order.push('reservation:update');
      return { matchedCount: 1 };
    }),
  };
  const deeplinkModel = {
    db: {
      collection: jest.fn((name: string) =>
        name === AFFILIATE_MINT_RESERVATION_COLLECTION
          ? reservations
          : untouchable(`the collection ${name}`),
      ),
    },
  };
  const storageIndex = {
    hasDestinationIdentityIndex: jest.fn(async () => true),
    ensureManualActivationRetentionIndex: jest.fn(async () => undefined),
    ensureManualProviderIdentityIndex: jest.fn(async () => undefined),
  };
  const opsAlerts = { dispatch: jest.fn(async () => ({ status: 'sent' })) };
  const adminActivity = {
    append: jest.fn(async () => {
      order.push('audit');
    }),
  };
  const service = new InvolveService(
    { get: jest.fn(async () => 'token'), set: jest.fn() } as never,
    untouchable('the offer model') as never,
    deeplinkModel as never,
    untouchable('the user model') as never,
    untouchable('the category model') as never,
    untouchable('the conversion model') as never,
    untouchable('the fee rate model') as never,
    untouchable('the Xtra shop model') as never,
    untouchable('the category integrity service') as never,
    storageIndex as unknown as InvolveStorageIndexPort,
    involveRead as unknown as InvolveReadPort,
    { existsById: jest.fn(async () => true) } as unknown as UserReadPort,
    writes as unknown as InvolveClickWritePort,
    new MongoAffiliateCatalogueAdapter(
      untouchable('the offer model') as never,
      {} as never,
    ),
    new MongoInvolveMintReservationAdapter(deeplinkModel as never),
    new MongoInvolveCatalogueSyncAdapter(
      untouchable('the offer model') as never,
      untouchable('the fee rate model') as never,
    ),
    opsAlerts as never,
    undefined,
    adminActivity as never,
  );
  return {
    service,
    writes,
    answers,
    held,
    involveRead,
    reservations,
    opsAlerts,
    adminActivity,
    order,
  };
}

/** The service's private methods a test drives or waits on. */
type Internals = {
  recordExactTap(identity: unknown): Promise<void>;
  recordLegacyTap(legacy: CachedDestinationRow): Promise<void>;
  recordBrandMintCircuitFailure(
    id: Types.ObjectId | undefined,
    options?: { hideCatalog?: boolean },
  ): Promise<void>;
  recordBrandMintCircuitSuccess(id: Types.ObjectId | undefined): Promise<void>;
  relinkInvolveTrackingIdentity(offer: MintOfferRow | null): Promise<unknown>;
  destinationIdentity(dto: unknown, userId: string): Record<string, unknown>;
  finalizePersistedProviderResult(
    dto: unknown,
    userId: string,
    identity: unknown,
    reservation: unknown,
  ): Promise<CachedDestinationRow>;
};
const inside = (service: InvolveService) => service as unknown as Internals;

const down = new Error('database unavailable');

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  delete process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED;
});

describe('InvolveService on the click write port (#6465 Part 6)', () => {
  describe('createAffiliateAi', () => {
    it('asks the port for the member by the email as given, then mints for the id it answers', async () => {
      const row = exactRow({
        destination_url: '',
        destination_hash: sha256('gogocash:affiliate:general-destination:v1'),
      });
      const { service, writes, involveRead } = build({ exact: [row] });

      await service.createAffiliateAi(
        {
          email: 'Member@Example.test',
          offer_id: OFFER,
          merchant_id: MERCHANT,
        },
        'Member@Example.test',
      );

      expect(writes.findMemberIdByEmail).toHaveBeenCalledTimes(1);
      expect(writes.findMemberIdByEmail).toHaveBeenCalledWith(
        'Member@Example.test',
      );
      expect(involveRead.findExactDestination).toHaveBeenCalledWith(
        exactRead(''),
      );
    });

    it('answers 404 when the port finds no member, and reads and writes nothing else', async () => {
      const { service, answers, order } = build();
      answers.findMemberIdByEmail = () => null;

      await expect(
        service.createAffiliateAi(
          { email: 'a@example.test', offer_id: OFFER, merchant_id: MERCHANT },
          'a@example.test',
        ),
      ).rejects.toThrow(new NotFoundException('User not found'));

      expect(order).toEqual(['findMemberIdByEmail']);
    });

    it('lets a failed member read through unchanged', async () => {
      const { service, answers } = build();
      answers.findMemberIdByEmail = refusing(down);

      await expect(
        service.createAffiliateAi(
          { email: 'a@example.test', offer_id: OFFER, merchant_id: MERCHANT },
          'a@example.test',
        ),
      ).rejects.toBe(down);
    });
  });

  describe('a cache hit', () => {
    it('touches the link through the port with the identity as text and one tap time, and answers the row the port answers', async () => {
      const touched = exactRow({ click_date: [new Date()] });
      const { service, writes, answers, order } = build({
        exact: [exactRow()],
      });
      answers.touchExactDestination = () => touched;

      await expect(service.createAffiliate(dto(TARGET), USER)).resolves.toBe(
        touched,
      );

      expect(writes.touchExactDestination).toHaveBeenCalledTimes(1);
      const [read, clickedAt] = writes.touchExactDestination.mock.calls[0];
      expect(read).toStrictEqual(exactRead());
      expect(clickedAt).toBeInstanceOf(Date);
      // The reservation is reconciled before the tap, as before the move.
      expect(order).toEqual([
        'read:exact',
        'reservation:update',
        'touchExactDestination',
      ]);
    });

    it('answers the row it read when the port finds the row gone', async () => {
      const cached = exactRow();
      const { service, answers } = build({ exact: [cached] });
      answers.touchExactDestination = () => null;

      await expect(service.createAffiliate(dto(TARGET), USER)).resolves.toBe(
        cached,
      );
    });

    it('refuses a touched row whose destination is another, as it refuses a read one', async () => {
      const { service, answers } = build({ exact: [exactRow()] });
      answers.touchExactDestination = () =>
        exactRow({ destination_url: 'https://shop.example.test/elsewhere' });

      await expect(service.createAffiliate(dto(TARGET), USER)).rejects.toThrow(
        new ServiceUnavailableException(
          'Affiliate destination cache identity collision',
        ),
      );
    });

    it('lets a failed touch through unchanged: a cache hit never hides a store failure', async () => {
      const { service, answers } = build({ exact: [exactRow()] });
      answers.touchExactDestination = refusing(down);

      await expect(service.createAffiliate(dto(TARGET), USER)).rejects.toBe(
        down,
      );
    });
  });

  describe('the tap of a served link', () => {
    const tap = async (
      target: string,
      which: 'recordExactTap' | 'recordLegacyTap',
      built: ReturnType<typeof build>,
    ) => {
      const taps = jest.spyOn(inside(built.service), which);
      const served = await built.service.readCachedDestinationForUser(
        dto(target),
        USER,
      );
      served?.recordTap();
      await Promise.all(taps.mock.results.map((result) => result.value));
    };

    it('appends the tap of an exact link through the port, with the identity as text and one tap time', async () => {
      const built = build({ exact: [exactRow()] });

      await tap(TARGET, 'recordExactTap', built);

      expect(built.writes.appendExactTap).toHaveBeenCalledTimes(1);
      const [read, clickedAt] = built.writes.appendExactTap.mock.calls[0];
      expect(read).toStrictEqual(exactRead());
      expect(clickedAt).toBeInstanceOf(Date);
      expect(built.writes.touchExactDestination).not.toHaveBeenCalled();
      expect(Logger.prototype.warn).not.toHaveBeenCalled();
    });

    it('appends the tap of a legacy link through the port, by the id of the row the read port gave', async () => {
      const built = build();

      await tap('', 'recordLegacyTap', built);

      expect(built.writes.appendLegacyTap).toHaveBeenCalledTimes(1);
      const [linkId, clickedAt] = built.writes.appendLegacyTap.mock.calls[0];
      expect(linkId).toBe('0fd200000000000000000001');
      expect(clickedAt).toBeInstanceOf(Date);
      expect(Logger.prototype.warn).not.toHaveBeenCalled();
    });

    it.each([
      [
        'an exact tap',
        TARGET,
        'recordExactTap',
        'appendExactTap',
        'Tracking link tap time not recorded (database unavailable)',
      ],
      [
        'a legacy tap',
        '',
        'recordLegacyTap',
        'appendLegacyTap',
        'Legacy tracking link 0fd200000000000000000001: tap time not recorded (database unavailable)',
      ],
    ] as const)(
      'warns and does not throw when the port refuses %s',
      async (_label, target, which, method, line) => {
        const built = build({ exact: target ? [exactRow()] : [] });
        built.answers[method] = refusing(down);

        await expect(tap(target, which, built)).resolves.toBeUndefined();

        expect(Logger.prototype.warn).toHaveBeenCalledTimes(1);
        expect(Logger.prototype.warn).toHaveBeenCalledWith(line);
      },
    );

    it.each([
      [
        'an exact tap',
        TARGET,
        'recordExactTap',
        'appendExactTap',
        'Tracking link tap time not recorded (unknown error)',
      ],
      [
        'a legacy tap',
        '',
        'recordLegacyTap',
        'appendLegacyTap',
        'Legacy tracking link 0fd200000000000000000001: tap time not recorded (unknown error)',
      ],
    ] as const)(
      'names an unknown error when %s is refused with something that is not an Error',
      async (_label, target, which, method, line) => {
        const built = build({ exact: target ? [exactRow()] : [] });
        built.answers[method] = refusing('down');

        await tap(target, which, built);

        expect(Logger.prototype.warn).toHaveBeenCalledWith(line);
      },
    );
  });

  describe('registerXtraClick', () => {
    it('records the click through the port: the member as text, the offer, the merchant as the stored number, the shop link without the member tag, and one tap time', async () => {
      const { service, writes } = build();

      const answer = await service.registerXtraClick(USER, OFFER, 3001);

      expect(writes.recordXtraClick).toHaveBeenCalledTimes(1);
      const [click] = writes.recordXtraClick.mock.calls[0];
      expect(click).toStrictEqual({
        userId: USER,
        offerId: OFFER,
        merchantId: MERCHANT,
        deeplink: 'https://invol.co/xtra-3001',
        clickedAt: expect.any(Date),
      });
      expect(answer.deeplink).toBe(
        `https://invol.co/xtra-3001?aff_sub=user_id%3A${USER}`,
      );
    });

    it('lets a refused click through unchanged, and answers no link', async () => {
      const { service, answers } = build();
      answers.recordXtraClick = refusing(down);

      await expect(service.registerXtraClick(USER, OFFER, 3001)).rejects.toBe(
        down,
      );
    });
  });

  describe('activateManualOffer', () => {
    it('stores the receipt through the port under the id the link carries, with the fields the row holds', async () => {
      const { service, writes } = build();

      const answer = await service.activateManualOffer(USER, 9001);

      expect(writes.insertManualActivationReceipt).toHaveBeenCalledTimes(1);
      const [receipt] = writes.insertManualActivationReceipt.mock.calls[0];
      expect(receipt).toStrictEqual({
        id: answer.activationEventId,
        user_id: USER,
        merchant_id: '9001',
        offer_id: 9001,
        network_merchant_id: 9101,
        provider_offer_id: OFFER,
        provider_merchant_id: MERCHANT,
        catalog_offer_id: 9001,
        catalog_offer_source: 'manual',
        catalog_max_cap: 500,
        catalog_currency: 'THB',
        catalog_policy_version: new Date('2026-11-01T05:00:00.000Z').getTime(),
        // The offer's own windows as the tracking-period rules resolve them.
        tracking_days: 30,
        confirm_days: 30,
        retention_days: 60,
        source: 'shop_detail_manual',
        deeplink: 'https://invol.co/manual-9001',
        expires_at: expect.any(Date),
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
      });
      expect(Object.keys(receipt)[0]).toBe('id');
      expect(receipt.id).toMatch(/^[0-9a-f]{24}$/);
      expect(receipt.updatedAt).toBe(receipt.createdAt);
      expect(answer.deeplink).toContain(`aff_sub2=${receipt.id}`);
    });

    it.each([
      ['an Error', down],
      [
        'a duplicate-key error',
        Object.assign(new Error('dup'), { code: 11000 }),
      ],
      ['something that is not an Error', 'down'],
    ])(
      'answers 503 when the port refuses the receipt with %s',
      async (_label, failure) => {
        const { service, answers } = build();
        answers.insertManualActivationReceipt = refusing(failure);

        await expect(service.activateManualOffer(USER, 9001)).rejects.toThrow(
          new ServiceUnavailableException(
            'Manual offer activation is temporarily unavailable',
          ),
        );
      },
    );
  });

  describe('the cache insert that ends a mint', () => {
    const TRACKED = 'https://invol.co/minted-1';
    const finalize = (built: ReturnType<typeof build>) => {
      const identity = inside(built.service).destinationIdentity(
        dto(TARGET),
        USER,
      );
      const reservation = {
        ...mintReservationRow(identity as MintIdentity, 'owner', 'attempt'),
        status: 'provider_succeeded',
        tracked_deeplink: TRACKED,
      };
      // The collection holds the row as the store keeps it: an ObjectId member.
      built.held.reservation = {
        ...storedMintReservation(identity as MintIdentity, 'owner', 'attempt'),
        status: 'provider_succeeded',
        tracked_deeplink: TRACKED,
      };
      return inside(built.service).finalizePersistedProviderResult(
        dto(TARGET),
        USER,
        identity,
        reservation,
      );
    };

    it('inserts through the port with the identity, the tracked link and one tap time, serves the created row and commits the reservation', async () => {
      const built = build();

      const served = await finalize(built);

      expect(built.writes.createDestinationLink).toHaveBeenCalledTimes(1);
      expect(built.writes.createDestinationLink).toHaveBeenCalledWith({
        offerId: OFFER,
        merchantId: MERCHANT,
        userId: USER,
        deeplink: TRACKED,
        source: 'involve',
        destinationUrl: TARGET,
        destinationHash: sha256(TARGET),
        clickedAt: expect.any(Date),
      });
      expect(served.deeplink).toBe(TRACKED);
      expect(built.order).toEqual([
        'read:exact',
        'createDestinationLink',
        'reservation:update',
      ]);
    });

    it('serves the winner the read port finds when the port answers duplicate, and commits the reservation', async () => {
      const winner = exactRow({ deeplink: 'https://invol.co/winner' });
      const built = build({ exact: [null, winner] });
      built.answers.createDestinationLink = () => ({
        outcome: 'duplicate',
      });

      await expect(finalize(built)).resolves.toBe(winner);

      expect(built.involveRead.findExactDestination).toHaveBeenCalledTimes(2);
      expect(built.order).toEqual([
        'read:exact',
        'createDestinationLink',
        'read:exact',
        'reservation:update',
      ]);
    });

    it('answers 503 for a duplicate whose winner is gone, and does not commit the reservation', async () => {
      const built = build({ exact: [null, null] });
      built.answers.createDestinationLink = () => ({
        outcome: 'duplicate',
      });

      await expect(finalize(built)).rejects.toThrow(
        new ServiceUnavailableException(
          'Affiliate destination cache concurrency conflict',
        ),
      );

      expect(built.reservations.updateOne).not.toHaveBeenCalled();
    });

    it.each([
      ['a store failure', down],
      [
        'an error that carries a duplicate-key code, which only the port may read',
        Object.assign(new Error('E11000'), { code: 11000 }),
      ],
      ['something that is not an Error', 'down'],
    ])(
      'answers 503 when the port throws %s, reads no winner and does not commit the reservation',
      async (_label, failure) => {
        const built = build();
        built.answers.createDestinationLink = refusing(failure);

        await expect(finalize(built)).rejects.toThrow(
          new ServiceUnavailableException(
            'Affiliate cache completion is temporarily unavailable',
          ),
        );

        expect(built.involveRead.findExactDestination).toHaveBeenCalledTimes(1);
        expect(built.reservations.updateOne).not.toHaveBeenCalled();
      },
    );
  });

  describe('the brand mint circuit', () => {
    const fail = (
      built: ReturnType<typeof build>,
      options?: { hideCatalog?: boolean },
    ) => inside(built.service).recordBrandMintCircuitFailure(CARD, options);
    const HEX = CARD.toHexString();
    const ACTOR = {
      type: 'system',
      id: 'mint-circuit:involve',
      label: 'Involve mint circuit',
    };

    it('counts on the card as hex, then hides it as live with the circuit as the actor and the same clock, audits it as live and emails ops', async () => {
      process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED = '1';
      const built = build();

      await fail(built);

      const [countedId, now] = built.writes.countBrandMintFailure.mock.calls[0];
      expect(countedId).toBe(HEX);
      expect(now).toBeInstanceOf(Date);
      expect(built.writes.hideLiveBrandAfterMintFailures).toHaveBeenCalledWith(
        HEX,
        { now, actor: ACTOR },
      );
      expect(built.order).toEqual([
        'countBrandMintFailure',
        'hideLiveBrandAfterMintFailures',
        'audit',
      ]);
      expect(built.adminActivity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'catalogue.brand_hidden',
          entity_id: HEX,
          // The service's own summary, with its middle dot written as an escape.
          summary: 'Involve mint circuit hid Shop X \u00b7 Partner sync',
          occurred_at: now,
          metadata: expect.objectContaining({ was_live: true }),
        }),
      );
      expect(built.opsAlerts.dispatch).toHaveBeenCalledTimes(1);
    });

    it('hides a card that is not live through the second write, audits it as not live and emails nobody', async () => {
      process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED = '1';
      const built = build();
      built.answers.hideLiveBrandAfterMintFailures = () => false;

      await fail(built);

      const [, now] = built.writes.countBrandMintFailure.mock.calls[0];
      expect(
        built.writes.hideListedBrandAfterMintFailures,
      ).toHaveBeenCalledWith(HEX, { now, actor: ACTOR });
      expect(built.order).toEqual([
        'countBrandMintFailure',
        'hideLiveBrandAfterMintFailures',
        'hideListedBrandAfterMintFailures',
        'audit',
      ]);
      expect(built.adminActivity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({ was_live: false }),
        }),
      );
      expect(built.opsAlerts.dispatch).not.toHaveBeenCalled();
    });

    it('marks a card hidden already unavailable through the third write, with the same clock, and audits nothing', async () => {
      const built = build();
      built.answers.hideLiveBrandAfterMintFailures = () => false;
      built.answers.hideListedBrandAfterMintFailures = () => false;

      await fail(built);

      const [, now] = built.writes.countBrandMintFailure.mock.calls[0];
      expect(
        built.writes.markBrandUnavailableAfterMintFailures,
      ).toHaveBeenCalledWith(HEX, now);
      expect(built.order).toEqual([
        'countBrandMintFailure',
        'hideLiveBrandAfterMintFailures',
        'hideListedBrandAfterMintFailures',
        'markBrandUnavailableAfterMintFailures',
      ]);
      expect(built.adminActivity.append).not.toHaveBeenCalled();
    });

    it.each([
      [
        'the count is below the threshold',
        { consecutive_mint_failures: 9 },
        undefined,
      ],
      ['the card has no count', { offer_id: OFFER }, undefined],
      [
        'the team pinned the card',
        {
          consecutive_mint_failures: 10,
          tracking_liveness_skip_auto_hide: true,
        },
        undefined,
      ],
      [
        'the caller asks for no hide',
        { consecutive_mint_failures: 10 },
        { hideCatalog: false },
      ],
      ['the card is gone', null, undefined],
    ] as const)(
      'counts and hides nothing when %s',
      async (_label, counted, options) => {
        const built = build();
        built.answers.countBrandMintFailure = () => counted;

        await fail(built, options);

        expect(built.order).toEqual(['countBrandMintFailure']);
        expect(built.adminActivity.append).not.toHaveBeenCalled();
      },
    );

    it('swallows a refused count and writes nothing after it', async () => {
      const built = build();
      built.answers.countBrandMintFailure = refusing(down);

      await expect(fail(built)).resolves.toBeUndefined();

      expect(
        built.writes.hideLiveBrandAfterMintFailures,
      ).not.toHaveBeenCalled();
      expect(built.adminActivity.append).not.toHaveBeenCalled();
    });

    it('reads a refused live hide as not live and goes on to the second write', async () => {
      const built = build();
      built.answers.hideLiveBrandAfterMintFailures = refusing(down);

      await expect(fail(built)).resolves.toBeUndefined();

      expect(
        built.writes.hideListedBrandAfterMintFailures,
      ).toHaveBeenCalledTimes(1);
      expect(built.adminActivity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({ was_live: false }),
        }),
      );
    });

    it('reads a refused second hide as no hide and goes on to the third write', async () => {
      const built = build();
      built.answers.hideLiveBrandAfterMintFailures = () => false;
      built.answers.hideListedBrandAfterMintFailures = refusing(down);

      await expect(fail(built)).resolves.toBeUndefined();

      expect(
        built.writes.markBrandUnavailableAfterMintFailures,
      ).toHaveBeenCalledTimes(1);
      expect(built.adminActivity.append).not.toHaveBeenCalled();
    });

    it('swallows a refused third write', async () => {
      const built = build();
      built.answers.hideLiveBrandAfterMintFailures = () => false;
      built.answers.hideListedBrandAfterMintFailures = () => false;
      built.answers.markBrandUnavailableAfterMintFailures = refusing(down);

      await expect(fail(built)).resolves.toBeUndefined();
    });

    it('writes nothing for a mint that has no stored card', async () => {
      const built = build();

      await inside(built.service).recordBrandMintCircuitFailure(undefined);
      await inside(built.service).recordBrandMintCircuitSuccess(undefined);

      expect(built.order).toEqual([]);
    });

    it('closes the circuit through the port on the card as hex, and swallows a refusal', async () => {
      const built = build();

      await inside(built.service).recordBrandMintCircuitSuccess(CARD);

      const [closedId, now] = built.writes.closeBrandMintCircuit.mock.calls[0];
      expect(closedId).toBe(HEX);
      expect(now).toBeInstanceOf(Date);

      built.answers.closeBrandMintCircuit = refusing(down);
      await expect(
        inside(built.service).recordBrandMintCircuitSuccess(CARD),
      ).resolves.toBeUndefined();
    });
  });

  describe('the relink repair', () => {
    const card: MintOfferRow = {
      _id: CARD.toHexString(),
      offer_id: OFFER,
      merchant_id: MERCHANT,
      offer_name: 'Recorded Shop',
      preview_url: 'https://shop.example.test/',
    };
    const relink = (built: ReturnType<typeof build>) => {
      jest.spyOn(built.service, 'loadOfferIndex').mockResolvedValue(
        new Map([
          [
            7501,
            {
              offer_id: 7501,
              merchant_id: 8501,
              offer_name: 'Recorded Shop',
              preview_url: 'https://shop.example.test/',
              tracking_link: 'https://invol.co/relinked-7501',
            },
          ],
        ]),
      );
      return inside(built.service).relinkInvolveTrackingIdentity(card);
    };

    it('saves the repair through the port on the card as hex, without availability, and answers the new programme', async () => {
      const built = build();

      await expect(relink(built)).resolves.toStrictEqual({
        provider_offer_id: 7501,
        provider_merchant_id: 8501,
      });

      expect(built.writes.saveTrackingRelink).toHaveBeenCalledTimes(1);
      const [offerId, patch] = built.writes.saveTrackingRelink.mock.calls[0];
      expect(offerId).toBe(CARD.toHexString());
      expect(patch).toStrictEqual({
        tracking_link: 'https://invol.co/relinked-7501',
        provider_offer_id: 7501,
        provider_merchant_id: 8501,
        partner_last_sync_state: 'succeeded',
        partner_last_sync_error: null,
        partner_last_synced_at: expect.any(Date),
      });
    });

    it('answers skipped, with its error line, when the port refuses the repair', async () => {
      const built = build();
      built.answers.saveTrackingRelink = refusing(
        Object.assign(new Error('refused'), {
          name: 'MongoServerError',
          code: 121,
        }),
      );

      await expect(relink(built)).resolves.toBe('skipped');

      expect(Logger.prototype.error).toHaveBeenCalledTimes(1);
      expect(Logger.prototype.error).toHaveBeenCalledWith(
        'Involve relink skipped for offer 7001: the repair of replacement programme 7501 could not be saved (name=MongoServerError code=121 codeName=unknown), so the partner refusal stands.',
      );
    });
  });
});
