import {
  BadRequestException,
  BadGatewayException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Types } from 'mongoose';
import axios from 'axios';
import {
  InvolveConversionSyncError,
  InvolveService,
  PROVIDER_TIMEOUT_MS,
} from './involve.service';
import {
  INVOLVE_STORAGE_INDEX_PORT_PROVIDER,
  MongoInvolveStorageIndexAdapter,
} from './involve-storage-index.mongo.adapter';
import {
  INVOLVE_CLICK_WRITE_PORT_PROVIDER,
  MongoInvolveClickWriteAdapter,
} from './involve-click-write.mongo.adapter';
import {
  INVOLVE_READ_PORT_PROVIDER,
  MongoInvolveReadAdapter,
} from './involve-read.mongo.adapter';
import {
  MongoUserReadAdapter,
  USER_READ_PORT_PROVIDER,
} from 'src/user/user-read.mongo.adapter';
import { buildUserConversionScopeFilter } from 'src/withdraw/conversion-user-id.util';
import { SYNTHETIC_PAYOUT_OFFER_NAMES } from 'src/withdraw/synthetic-payout-conversion';
import { buildConversionPayoutStages } from 'src/withdraw/conversion-payout-stages';
import {
  PAYOUT_PARITY_CASES,
  PAYOUT_PARITY_FEE,
  payoutNewOf,
} from 'src/test-support/payout-new-evaluator';
import { resolveMaxCapEnforceFrom } from 'src/withdraw/withdraw-conversion-cap';
import { Offer } from '../offer/schemas/offer.schema';
import { Deeplink, XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';
import { matchesMongoFilter } from 'src/test-support/matches-mongo-filter';
import {
  programmeDistinct,
  programmeRows,
} from 'src/test-support/offer-programme-rows';
import { User } from '../user/schemas/user.schema';
import { Category } from '../offer/schemas/category.schema';
import { Conversion } from '../withdraw/schemas/conversion.schema';
import { FeeRate } from '../withdraw/schemas/feeRate.schema';
import {
  AFFILIATE_MINT_RESERVATION_RETENTION_MS,
  AFFILIATE_MINT_RESERVATION_LEGACY_TTL_INDEX,
  AFFILIATE_MINT_RESERVATION_PREVIOUS_TTL_INDEX,
  AFFILIATE_MINT_RESERVATION_STUCK_SWEEP_INDEX,
  AFFILIATE_MINT_RESERVATION_TTL_INDEX,
} from './schemas/affiliate-mint-reservation.schema';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { buildManagedAffiliateSyncUpdate } from 'src/affiliate/affiliate-commercial-sync';
import { InvolveShop } from 'src/involve-xtra/schemas/involve-shop.schema';
import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import { STUCK_RESERVATION_GRACE_MS } from 'src/ops-alert/stuck-mint-reservation-alert.service';

// axios is the involve.asia HTTP seam — never let a test hit the network.
jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

// convertToUSD / convertToTHB hit a live exchange-rate API via global fetch.
// Mock the wrapper module so currency math is deterministic and offline.
jest.mock('src/utils/helper', () => ({
  convertToUSD: jest.fn(),
  convertToTHB: jest.fn(),
}));
import { convertToUSD, convertToTHB } from 'src/utils/helper';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { AFFILIATE_CATALOGUE_PORT_PROVIDER } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import {
  INVOLVE_MINT_RESERVATION_PORT_PROVIDER,
  MongoInvolveMintReservationAdapter,
} from './involve-mint-reservation.mongo.adapter';
import {
  INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER,
  MongoInvolveCatalogueSyncAdapter,
} from './involve-catalogue-sync.mongo.adapter';
import { runOnSession } from './testing/run-on-session';
import {
  mintReservationRow,
  storedMintReservation,
} from './testing/mint-reservation-rows';
const mockConvertToUSD = convertToUSD as jest.Mock;
const mockConvertToTHB = convertToTHB as jest.Mock;

type AnyMockMap = Record<string, jest.Mock>;
type DeeplinkModelMock = {
  aggregate: jest.Mock;
  collection: { createIndex: jest.Mock; indexes: jest.Mock };
  db: { collection: jest.Mock };
  create: jest.Mock;
  findOne: jest.Mock;
  findOneAndUpdate: jest.Mock;
  /** registerXtraClick's idempotent click-row upsert. */
  updateOne: jest.Mock;
};

function query<T>(value: T) {
  // Supports both `await q.lean()` and `await q.select().lean().exec()`
  // (#3982 commercial before-read on catalogue sync).
  const leanResult = {
    exec: () => Promise.resolve(value),
    then: (
      onFulfilled: (value: T) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => Promise.resolve(value).then(onFulfilled, onRejected),
  };
  const result = {
    session: jest.fn(),
    select: jest.fn(),
    lean: jest.fn(() => leanResult),
  };
  result.session.mockReturnValue(result);
  result.select.mockReturnValue(result);
  return result;
}

/**
 * #3118 follow-up: an in-place relinked card. Its catalogue id 120045 stays;
 * the live programme 4635 sits in provider_offer_id, and only 4635's own row
 * says "Partner allows cashback: No".
 */
const RELINKED_CARD_ROWS: Record<string, unknown>[] = [
  {
    source: 'involve',
    offer_id: 120045,
    merchant_id: 920045,
    provider_offer_id: 4635,
    provider_merchant_id: 94635,
  },
  { source: 'involve', offer_id: 4635, cashback_allowed: false },
];

/**
 * Live Involve mint lookup vs the #2156 dead-row follow-up.
 *
 * Wave A stopped spreading `ACTIVE_OFFER_FILTER` (top-level
 * `partner_availability`) and uses `mintOfferLookupAvailabilityFilter()` (`$or`)
 * so circuit-hidden rows can still load for half-open recovery. The dead follow-up
 * stays identity-only (`offer_id` + `source`). Discriminate on `disabled` / `$or`,
 * not `partner_availability`.
 */
function isLiveInvolveMintLookup(filter: Record<string, unknown>): boolean {
  return (
    Object.prototype.hasOwnProperty.call(filter, 'disabled') ||
    Object.prototype.hasOwnProperty.call(filter, '$or')
  );
}

function reservationValueMatches(actual: unknown, expected: unknown): boolean {
  if (expected instanceof Types.ObjectId) {
    return actual instanceof Types.ObjectId && actual.equals(expected);
  }
  if (expected && typeof expected === 'object' && !(expected instanceof Date)) {
    const operators = expected as Record<string, unknown>;
    if ('$exists' in operators) {
      return operators.$exists ? actual !== undefined : actual === undefined;
    }
    if ('$gt' in operators) {
      return Number(actual) > Number(operators.$gt);
    }
    if ('$lte' in operators) {
      return Number(actual) <= Number(operators.$lte);
    }
    if ('$in' in operators) {
      return (operators.$in as unknown[]).includes(actual);
    }
  }
  return actual === expected;
}

function makeReservationCollection(store: Map<string, any>) {
  const matches = (
    doc: Record<string, unknown>,
    filter: Record<string, unknown>,
  ) =>
    Object.entries(filter).every(([key, expected]) =>
      reservationValueMatches(doc[key], expected),
    );
  return {
    createIndex: jest.fn().mockResolvedValue('retention-index'),
    dropIndex: jest.fn().mockResolvedValue(undefined),
    insertOne: jest.fn(async (doc: Record<string, any>) => {
      if (store.has(doc._id)) {
        throw Object.assign(new Error('duplicate reservation'), {
          code: 11000,
        });
      }
      store.set(doc._id, doc);
      return { insertedId: doc._id };
    }),
    findOne: jest.fn(async (filter: Record<string, unknown>) => {
      const doc = store.get(String(filter._id));
      return doc && matches(doc, filter) ? doc : null;
    }),
    findOneAndUpdate: jest.fn(
      async (
        filter: Record<string, unknown>,
        update: {
          $set?: Record<string, unknown>;
          $unset?: Record<string, unknown>;
        },
      ) => {
        const doc = store.get(String(filter._id));
        if (!doc || !matches(doc, filter)) return null;
        Object.assign(doc, update.$set ?? {});
        for (const key of Object.keys(update.$unset ?? {})) delete doc[key];
        return doc;
      },
    ),
    updateOne: jest.fn(
      async (
        filter: Record<string, unknown>,
        update: {
          $set?: Record<string, unknown>;
          $unset?: Record<string, unknown>;
        },
      ) => {
        const doc = store.get(String(filter._id));
        if (!doc || !matches(doc, filter)) return { matchedCount: 0 };
        Object.assign(doc, update.$set ?? {});
        for (const key of Object.keys(update.$unset ?? {})) delete doc[key];
        return { matchedCount: 1 };
      },
    ),
  };
}

const destinationIndex = (overrides: Record<string, unknown> = {}) => ({
  name: 'affiliate_destination_identity_unique_v1',
  unique: true,
  key: {
    source: 1,
    user_id: 1,
    offer_id: 1,
    merchant_id: 1,
    destination_hash: 1,
  },
  partialFilterExpression: {
    source: { $type: 'string' },
    destination_hash: { $type: 'string' },
  },
  ...overrides,
});

describe('InvolveService', () => {
  let service: InvolveService;
  let cache: AnyMockMap;
  let offerModel: Record<string, any>;
  let deeplinkModel: DeeplinkModelMock;
  let userModel: AnyMockMap;
  let categoryModel: AnyMockMap;
  let conversionModel: AnyMockMap;
  let feeRateModel: AnyMockMap;
  let involveShopModel: AnyMockMap;
  let reservationStore: Map<string, any>;
  let reservationCollection: ReturnType<typeof makeReservationCollection>;
  let categoryIntegrity: {
    withNormalWrite: jest.Mock;
    withInvolveCategoryAssignment: jest.Mock;
    withIntegrityMutationWithTx: jest.Mock;
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    process.env.INVOLVE_SECRET = 'secret-new';
    process.env.INVOLVE_TRACKING_HOSTS = [
      'existing.example',
      'existing-ai.example',
      'involve.example',
      'retry.example',
      'track.example',
      'tracked.example',
    ].join(',');

    cache = { get: jest.fn(), set: jest.fn().mockResolvedValue(undefined) };
    offerModel = {
      collection: {
        createIndex: jest
          .fn()
          .mockResolvedValue('manual_offer_provider_identity_unique_v1'),
      },
      updateOne: jest.fn().mockResolvedValue({}),
      findOne: jest.fn().mockReturnValue(query(null)),
      find: jest.fn(),
      aggregate: jest.fn(),
      exists: jest.fn().mockResolvedValue(null),
      distinct: jest.fn().mockResolvedValue([]),
    };
    reservationStore = new Map();
    reservationCollection = makeReservationCollection(reservationStore);
    deeplinkModel = {
      aggregate: jest.fn().mockResolvedValue([]),
      collection: {
        createIndex: jest.fn().mockResolvedValue('index-name'),
        indexes: jest.fn().mockResolvedValue([]),
      },
      db: { collection: jest.fn().mockReturnValue(reservationCollection) },
      create: jest.fn(),
      findOne: jest.fn(),
      findOneAndUpdate: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    userModel = { findOne: jest.fn(), exists: jest.fn() };
    categoryModel = { updateOne: jest.fn().mockResolvedValue({}) };
    conversionModel = { aggregate: jest.fn() };
    feeRateModel = { findOne: jest.fn() };
    involveShopModel = { findOne: jest.fn().mockReturnValue(query(null)) };
    categoryIntegrity = {
      withNormalWrite: jest.fn(({ enforced }) => enforced()),
      withInvolveCategoryAssignment: jest.fn((_category, writer) =>
        writer({ categories_normalized: 'test' }, { id: 'session' }),
      ),
      withIntegrityMutationWithTx: jest.fn((run) =>
        runOnSession({ id: 'integrity-session' }, run),
      ),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        InvolveService,
        // #6398 Part 7a: InvolveService takes the catalogue port.
        AFFILIATE_CATALOGUE_PORT_PROVIDER,
        // #6465 Part 8: and the mint reservation port.
        INVOLVE_MINT_RESERVATION_PORT_PROVIDER,
        INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER,
        INVOLVE_STORAGE_INDEX_PORT_PROVIDER,
        INVOLVE_READ_PORT_PROVIDER,
        INVOLVE_CLICK_WRITE_PORT_PROVIDER,
        USER_READ_PORT_PROVIDER,
        { provide: CACHE_MANAGER, useValue: cache },
        { provide: getModelToken(Offer.name), useValue: offerModel },
        { provide: getModelToken(Deeplink.name), useValue: deeplinkModel },
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(Category.name), useValue: categoryModel },
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        { provide: getModelToken(FeeRate.name), useValue: feeRateModel },
        {
          provide: getModelToken(InvolveShop.name),
          useValue: involveShopModel,
        },
        {
          provide: CategoryIntegrityService,
          useValue: categoryIntegrity,
        },
        // #3112 S1: no good run on record yet, so the short-list guard lets
        // the sweep run exactly as before (involve.catalogue-sweep.spec.ts
        // covers the guard itself).
        { provide: getModelToken(Brand.name), useValue: {} },
        {
          provide: getModelToken(PartnerFeedBaseline.name),
          useValue: {
            findOne: jest.fn(() => ({
              lean: () => ({ exec: () => Promise.resolve(null) }),
            })),
            updateOne: jest.fn(() => ({ exec: () => Promise.resolve({}) })),
          },
        },
      ],
    }).compile();

    service = moduleRef.get<InvolveService>(InvolveService);
  });

  const constructIndependentService = () =>
    new InvolveService(
      cache as never,
      offerModel as never,
      deeplinkModel as never,
      userModel as never,
      categoryModel as never,
      conversionModel as never,
      feeRateModel as never,
      involveShopModel as never,
      {} as never,
      new MongoInvolveStorageIndexAdapter(
        offerModel as never,
        deeplinkModel as never,
      ),
      new MongoInvolveReadAdapter(
        offerModel as never,
        conversionModel as never,
        feeRateModel as never,
        involveShopModel as never,
        deeplinkModel as never,
      ),
      new MongoUserReadAdapter(userModel as never),
      new MongoInvolveClickWriteAdapter(
        offerModel as never,
        deeplinkModel as never,
        userModel as never,
      ),
      new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
      new MongoInvolveMintReservationAdapter(deeplinkModel as never),
      new MongoInvolveCatalogueSyncAdapter(
        offerModel as never,
        feeRateModel as never,
      ),
    );

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('signIn', () => {
    // The bearer token returned by /authenticate must be cached under the
    // exact key the rest of the service reads, or every downstream call re-auths.
    it('signIn > given valid credentials > then caches the token under access_token_involve', async () => {
      mockedAxios.post.mockResolvedValue({
        data: { data: { token: 'tok-new' } },
      });

      const result = await service.signIn();

      expect(mockedAxios.post).toHaveBeenCalledWith(
        'https://api.involve.asia/api/authenticate',
        { secret: 'secret-new', key: 'general' },
        { timeout: 20_000 },
      );
      // #1331 — cached with a bounded ttl (ms) so a stale token cannot linger
      // in the per-instance cache indefinitely; pre-warm keeps it fresh.
      // Involve Publisher API v2 tokens live 2h; cached for 110 minutes.
      expect(cache.set).toHaveBeenCalledWith(
        'access_token_involve',
        'tok-new',
        110 * 60 * 1000,
      );
      expect(result).toEqual({ data: { token: 'tok-new' } });
    });

    // Staging incident 2026-07-10: a rejected INVOLVE_SECRET surfaced as a bare
    // 500 from /gototrack/activate. Auth failures against Involve must map to a
    // 502 with a stable code — and the thrown payload must never carry the
    // secret (the raw axios error embeds the request body).
    it('signIn > given Involve rejects the secret > then throws 502 GOGOSENSE_UPSTREAM_AUTH_FAILED without leaking the secret', async () => {
      const upstreamError = new Error(
        'Request failed with status code 401',
      ) as Error & {
        response?: unknown;
        config?: unknown;
      };
      upstreamError.response = { status: 401, data: { status_code: 401 } };
      upstreamError.config = {
        data: JSON.stringify({ secret: 'secret-new', key: 'general' }),
      };
      mockedAxios.post.mockRejectedValue(upstreamError);

      let caught: unknown;
      try {
        await service.signIn();
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(502);
      const body = (caught as HttpException).getResponse();
      expect(body).toMatchObject({
        code: 'GOGOSENSE_UPSTREAM_AUTH_FAILED',
        upstreamStatusCode: 401,
      });
      expect(JSON.stringify(body)).not.toContain('secret-new');
    });
  });

  describe('prewarmInvolveAccessToken (#1331)', () => {
    it('given Involve is configured > then it authenticates and caches a fresh token out-of-band', async () => {
      mockedAxios.post.mockResolvedValue({ data: { data: { token: 'warm' } } });

      await service.prewarmInvolveAccessToken();

      expect(mockedAxios.post).toHaveBeenCalledWith(
        'https://api.involve.asia/api/authenticate',
        { secret: 'secret-new', key: 'general' },
        { timeout: 20_000 },
      );
      expect(cache.set).toHaveBeenCalledWith(
        'access_token_involve',
        'warm',
        110 * 60 * 1000,
      );
    });

    it('given Involve is not configured > then it skips /authenticate entirely', async () => {
      const secret = process.env.INVOLVE_SECRET;
      delete process.env.INVOLVE_SECRET;
      try {
        await service.prewarmInvolveAccessToken();
      } finally {
        process.env.INVOLVE_SECRET = secret;
      }

      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('given /authenticate fails > then it swallows the error (a scheduled warm must never reject)', async () => {
      mockedAxios.post.mockRejectedValue(new Error('involve down'));

      await expect(
        service.prewarmInvolveAccessToken(),
      ).resolves.toBeUndefined();
    });

    it('given the CRON stack is disabled > then the scheduled refresh STILL authenticates (per-replica cache, deliberately ungated)', async () => {
      // Under the web/worker split the CRON_ENABLED=false web service is the
      // only click-serving instance; its in-process token cache must keep
      // refreshing or the first member click of every TTL window pays the
      // vendor /authenticate inline. Exempted in legacy-cron-gate.sweep.
      const prev = process.env.CRON_ENABLED;
      process.env.CRON_ENABLED = 'false';
      try {
        await service.prewarmInvolveAccessToken();
      } finally {
        if (prev === undefined) delete process.env.CRON_ENABLED;
        else process.env.CRON_ENABLED = prev;
      }

      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    });

    it('onModuleInit > when configured > then it boot-warms the token (ungated) without blocking boot', () => {
      // Boot warm is per-replica and NOT behind the CRON gate, so it authenticates
      // even on a stack the scheduled refresh would skip.
      const signIn = jest
        .spyOn(service, 'signIn')
        .mockResolvedValue({ data: { token: 'warm' } } as never);

      expect(() => service.onModuleInit()).not.toThrow();
      expect(signIn).toHaveBeenCalledTimes(1);
    });
  });

  describe('getConversionAll', () => {
    it('uses the provider timeout and retries authentication only once while preserving the exact filter', async () => {
      cache.get.mockResolvedValue('token-involve');
      const unauthorized = {
        response: { status: 401, data: { status_code: 401 } },
      };
      mockedAxios.post
        .mockRejectedValueOnce(unauthorized)
        .mockRejectedValueOnce(unauthorized);
      jest.spyOn(service, 'signIn').mockResolvedValue(undefined);
      const warn = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);

      await expect(
        service.getConversionAll(
          { page: 1, limit: 10 },
          { conversion_id: '12345' },
        ),
      ).rejects.toMatchObject({
        code: 'INVOLVE_CONVERSION_SYNC_AUTH_FAILED',
        statusCode: 401,
      });

      expect(service.signIn).toHaveBeenCalledTimes(1);
      expect(mockedAxios.post).toHaveBeenCalledTimes(2);
      for (const call of mockedAxios.post.mock.calls) {
        expect(call[1]).toEqual({
          page: 1,
          limit: 10,
          filters: { conversion_id: '12345' },
        });
        expect(call[2]).toMatchObject({ timeout: 20_000 });
      }
      expect(warn).toHaveBeenCalledWith(
        'involve_conversion_sync_failed code=INVOLVE_CONVERSION_SYNC_AUTH_FAILED status=401',
      );
    });

    it('preserves a sanitized 429 and Retry-After without leaking the provider payload', async () => {
      cache.get.mockResolvedValue('token-involve');
      const upstream = new Error('raw-provider-message') as Error & {
        response?: unknown;
        config?: unknown;
      };
      upstream.response = {
        status: 429,
        headers: { 'retry-after': '120' },
        data: {
          status_code: 429,
          email: 'private@example.com',
          token: 'provider-secret',
        },
      };
      upstream.config = { headers: { Authorization: 'Bearer secret' } };
      mockedAxios.post.mockRejectedValue(upstream);
      const warn = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);

      let caught: unknown;
      try {
        await service.getConversionAll({ page: 1, limit: 1 });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(InvolveConversionSyncError);
      expect(caught).toMatchObject({
        code: 'INVOLVE_CONVERSION_SYNC_RATE_LIMITED',
        statusCode: 429,
        retryAfterMs: 120_000,
      });
      expect(JSON.stringify(caught)).not.toContain('private@example.com');
      expect(JSON.stringify(caught)).not.toContain('provider-secret');
      expect(warn).toHaveBeenCalledWith(
        'involve_conversion_sync_failed code=INVOLVE_CONVERSION_SYNC_RATE_LIMITED status=429',
      );
    });
  });

  describe('createDeeplinkMongo', () => {
    it('createDeeplinkMongo > given an invalid user_id > then returns an actionable 400 before any write', () => {
      expect(() =>
        service.createDeeplinkMongo({
          offer_id: 10,
          merchant_id: 20,
          deeplink: 'https://track.example/x',
          user_id: 'not-an-object-id',
        } as never),
      ).toThrow(BadRequestException);
      expect(deeplinkModel.create).not.toHaveBeenCalled();
    });

    // user_id arrives as a string from the request; it must be persisted as an
    // ObjectId so later equality lookups by user actually match.
    it('createDeeplinkMongo > given a string user_id > then persists it as an ObjectId with seeded click_date', async () => {
      const created = { _id: 'dl-1' };
      deeplinkModel.create.mockReturnValue(created);
      const userId = new Types.ObjectId().toString();

      const result = await service.createDeeplinkMongo({
        offer_id: 10,
        merchant_id: 20,
        deeplink: 'https://track.example/x',
        user_id: userId,
      } as never);

      // #6465 Part 6: the insert goes through InvolveClickWritePort, which
      // answers a named result holding a plain copy of the stored row.
      expect(result).toStrictEqual({ outcome: 'created', row: created });
      const persisted = deeplinkModel.create.mock.calls[0][0];
      expect(persisted.user_id).toBeInstanceOf(Types.ObjectId);
      expect(persisted.user_id.toString()).toBe(userId);
      expect(persisted.click_date).toHaveLength(1);
      expect(persisted.click_date[0]).toBeInstanceOf(Date);
      expect(persisted).toMatchObject({
        destination_url: '',
        source: 'involve',
      });
      expect(persisted.destination_hash).toMatch(/^[a-f0-9]{64}$/);
    });
  });

  describe('createAffiliate', () => {
    // A missing user is a client-state problem, not a server fault: it must be
    // a 404 NotFoundException, not a plain Error that Nest renders as a 500.
    it('createAffiliate > given an unknown user id > then throws NotFoundException (404), not a 500', async () => {
      userModel.exists.mockResolvedValue(null);

      await expect(
        service.createAffiliate(
          { offer_id: 1, merchant_id: 2, deeplink: '' } as never,
          new Types.ObjectId().toString(),
        ),
      ).rejects.toThrow(NotFoundException);
    });

    // A malformed (non-24-hex) id is a validation error, while a well-formed
    // missing id remains a 404. Reject before any Mongo or affiliate call.
    it('createAffiliate > given a malformed (non-24-hex) id > then throws an actionable 400 before any lookup', async () => {
      await expect(
        service.createAffiliate(
          {
            offer_id: 1,
            merchant_id: 2,
            deeplink: 'QA #34 inert deeplink validation-only',
          } as never,
          'not-a-valid-object-id',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(userModel.exists).not.toHaveBeenCalled();
      expect(deeplinkModel.findOne).not.toHaveBeenCalled();
      expect(deeplinkModel.create).not.toHaveBeenCalled();
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('createAffiliateAi > given an unknown email > then throws NotFoundException (404)', async () => {
      userModel.findOne.mockResolvedValue(null);

      await expect(
        service.createAffiliateAi(
          { offer_id: 1, merchant_id: 2 } as never,
          'nobody@example.com',
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('createAffiliate > given the same canonical destination > then reuses only that source-scoped cache entry', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.collection.indexes.mockResolvedValue([destinationIndex()]);
      const cached = {
        _id: 'dl-existing',
        deeplink: 'https://existing.example/tracked',
        destination_url: 'https://merchant.example/deal?coupon=1',
        source: 'involve',
      };
      deeplinkModel.findOne.mockResolvedValue(cached);
      deeplinkModel.findOneAndUpdate.mockResolvedValue(cached);

      const result = await service.createAffiliate(
        {
          offer_id: 7,
          merchant_id: 8,
          deeplink: ' HTTPS://MERCHANT.EXAMPLE:443/deal?coupon=1 ',
        } as never,
        user._id.toString(),
      );

      expect(result).toEqual(cached);
      expect(deeplinkModel.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          destination_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
          merchant_id: 8,
          offer_id: 7,
          source: 'involve',
        }),
      );
      expect(deeplinkModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [, update, opts] = deeplinkModel.findOneAndUpdate.mock.calls[0];
      expect(update.$push.click_date).toBeInstanceOf(Date);
      expect(opts).toEqual({ returnDocument: 'after' });
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('createAffiliate > given a cached link for a programme the partner forbids cashback on (#3118) > then refuses it without a click record or a provider call', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.collection.indexes.mockResolvedValue([destinationIndex()]);
      const cached = {
        _id: 'dl-existing',
        deeplink: 'https://existing.example/tracked',
        destination_url: 'https://merchant.example/deal?coupon=1',
        source: 'involve',
      };
      deeplinkModel.findOne.mockResolvedValue(cached);
      deeplinkModel.findOneAndUpdate.mockResolvedValue(cached);
      offerModel.exists.mockImplementation(
        programmeRows([
          { source: 'involve', offer_id: 7, cashback_allowed: false },
        ]),
      );

      await expect(
        service.createAffiliate(
          {
            offer_id: 7,
            merchant_id: 8,
            deeplink: ' HTTPS://MERCHANT.EXAMPLE:443/deal?coupon=1 ',
          } as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({ code: 'CASHBACK_NOT_ALLOWED' }),
      });
      expect(deeplinkModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it.each<[string, Record<string, unknown>[]]>([
      [
        'cashback_allowed null',
        [{ source: 'involve', offer_id: 7, cashback_allowed: null }],
      ],
      [
        'only another network saying No',
        [{ source: 'optimise', offer_id: 7, cashback_allowed: false }],
      ],
    ])(
      'createAffiliate > given a cached link and %s (#3118) > then reuses the cached row',
      async (_label, rows) => {
        const user = { _id: new Types.ObjectId() };
        userModel.exists.mockResolvedValue(user);
        deeplinkModel.collection.indexes.mockResolvedValue([
          destinationIndex(),
        ]);
        const cached = {
          _id: 'dl-existing',
          deeplink: 'https://existing.example/tracked',
          destination_url: 'https://merchant.example/deal?coupon=1',
          source: 'involve',
        };
        deeplinkModel.findOne.mockResolvedValue(cached);
        deeplinkModel.findOneAndUpdate.mockResolvedValue(cached);
        offerModel.exists.mockImplementation(programmeRows(rows));

        const result = await service.createAffiliate(
          {
            offer_id: 7,
            merchant_id: 8,
            deeplink: ' HTTPS://MERCHANT.EXAMPLE:443/deal?coupon=1 ',
          } as never,
          user._id.toString(),
        );

        expect(result).toEqual(cached);
        expect(mockedAxios.post).not.toHaveBeenCalled();
      },
    );

    it('createAffiliate > given a hash lookup collision with a different full destination > then fails closed without provider use', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValueOnce({
        deeplink: 'https://existing.example/wrong',
        destination_url: 'https://merchant.example/a',
        source: 'involve',
      });
      await expect(
        service.createAffiliate(
          {
            offer_id: 7,
            merchant_id: 8,
            deeplink: 'https://merchant.example/b',
          } as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({ status: 503 });

      expect(mockedAxios.post).not.toHaveBeenCalled();
      expect(deeplinkModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(deeplinkModel.create).not.toHaveBeenCalled();
    });

    it('createAffiliate > given a catalogue row that is no longer live > then refuses without a provider call (#2156)', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      const liveMiss = query(null);
      const deadHit = query({ _id: new Types.ObjectId(), offer_id: 4896 });
      offerModel.findOne.mockImplementation(
        (filter: Record<string, unknown>) =>
          filter && isLiveInvolveMintLookup(filter) ? liveMiss : deadHit,
      );

      await expect(
        service.createAffiliate(
          {
            offer_id: 4896,
            merchant_id: 103742,
            deeplink: 'https://merchant.example/gone',
          } as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({ status: 422 });
      expect(mockedAxios.post).not.toHaveBeenCalled();
      expect(deeplinkModel.create).not.toHaveBeenCalled();
    });

    it('createAffiliate > given a programme the partner forbids cashback on (#2874) > then refuses like a delisted row, without a provider call', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      const stored = {
        _id: new Types.ObjectId(),
        source: 'involve',
        offer_id: 4896,
        merchant_id: 103742,
        offer_name: 'Shopee TH (KOL) - CPS',
        cashback_allowed: false,
      };
      offerModel.findOne.mockImplementation(
        (filter: Record<string, unknown>) => {
          if (!filter || !isLiveInvolveMintLookup(filter)) {
            return query({ _id: stored._id, offer_id: stored.offer_id });
          }
          // Only the cashback clause is evaluated: the rest of this lookup is
          // pinned by the tests above.
          const admits =
            !('cashback_allowed' in filter) ||
            matchesMongoFilter(
              { cashback_allowed: filter.cashback_allowed },
              stored,
            );
          return query(admits ? stored : null);
        },
      );

      await expect(
        service.createAffiliate(
          {
            offer_id: 4896,
            merchant_id: 103742,
            deeplink: 'https://merchant.example/kol',
          } as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({ status: 422 });
      expect(mockedAxios.post).not.toHaveBeenCalled();
      expect(deeplinkModel.create).not.toHaveBeenCalled();

      // Absent or true is unchanged: the same live lookup admits both.
      const liveFilter = offerModel.findOne.mock.calls
        .map((call: unknown[]) => call[0] as Record<string, unknown>)
        .find((filter: Record<string, unknown>) =>
          isLiveInvolveMintLookup(filter),
        );
      expect(liveFilter).toMatchObject({ cashback_allowed: { $ne: false } });
      for (const row of [{}, { cashback_allowed: true }]) {
        expect(
          matchesMongoFilter(
            { cashback_allowed: liveFilter!.cashback_allowed },
            row,
          ),
        ).toBe(true);
      }
    });

    it('createAffiliate > given a new mint for a programme the partner forbids cashback on (#3118) > then refuses it before any reservation is written', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      const stored = {
        _id: new Types.ObjectId(),
        source: 'involve',
        offer_id: 4896,
        merchant_id: 103742,
        offer_name: 'Shopee TH (KOL) - CPS',
        cashback_allowed: false,
      };
      offerModel.findOne.mockImplementation(
        (filter: Record<string, unknown>) => {
          if (!filter || !isLiveInvolveMintLookup(filter)) {
            return query({ _id: stored._id, offer_id: stored.offer_id });
          }
          // Only the cashback clause is evaluated: the rest of this lookup is
          // pinned by the tests above.
          const admits =
            !('cashback_allowed' in filter) ||
            matchesMongoFilter(
              { cashback_allowed: filter.cashback_allowed },
              stored,
            );
          return query(admits ? stored : null);
        },
      );
      // The partner's answer is read before the reservation is written.
      offerModel.exists.mockImplementation(programmeRows([stored]));
      // The quota is spent only after the partner's answer, so a refused
      // programme never reaches it.
      const mintQuota = { assertAllows: jest.fn() };
      const guarded = new InvolveService(
        cache as never,
        offerModel as never,
        deeplinkModel as never,
        userModel as never,
        categoryModel as never,
        conversionModel as never,
        feeRateModel as never,
        involveShopModel as never,
        categoryIntegrity as never,
        new MongoInvolveStorageIndexAdapter(
          offerModel as never,
          deeplinkModel as never,
        ),
        new MongoInvolveReadAdapter(
          offerModel as never,
          conversionModel as never,
          feeRateModel as never,
          involveShopModel as never,
          deeplinkModel as never,
        ),
        new MongoUserReadAdapter(userModel as never),
        new MongoInvolveClickWriteAdapter(
          offerModel as never,
          deeplinkModel as never,
          userModel as never,
        ),
        new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
        new MongoInvolveMintReservationAdapter(deeplinkModel as never),
        new MongoInvolveCatalogueSyncAdapter(
          offerModel as never,
          feeRateModel as never,
        ),
        undefined,
        mintQuota as never,
      );

      await expect(
        guarded.createAffiliate(
          {
            offer_id: 4896,
            merchant_id: 103742,
            deeplink: 'https://merchant.example/kol',
          } as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({ code: 'CASHBACK_NOT_ALLOWED' }),
      });
      expect(mintQuota.assertAllows).not.toHaveBeenCalled();
      expect(reservationCollection.insertOne).not.toHaveBeenCalled();
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('createAffiliate > given a new mint for a relinked card whose wrapped programme the partner forbids cashback on (#3118) > then refuses it before any quota, reservation or partner call', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      offerModel.exists.mockImplementation(programmeRows(RELINKED_CARD_ROWS));
      offerModel.distinct.mockImplementation(
        programmeDistinct(RELINKED_CARD_ROWS),
      );
      // The quota is spent only after the partner's answer, so a refused
      // programme never reaches it.
      const mintQuota = { assertAllows: jest.fn() };
      const guarded = new InvolveService(
        cache as never,
        offerModel as never,
        deeplinkModel as never,
        userModel as never,
        categoryModel as never,
        conversionModel as never,
        feeRateModel as never,
        involveShopModel as never,
        categoryIntegrity as never,
        new MongoInvolveStorageIndexAdapter(
          offerModel as never,
          deeplinkModel as never,
        ),
        new MongoInvolveReadAdapter(
          offerModel as never,
          conversionModel as never,
          feeRateModel as never,
          involveShopModel as never,
          deeplinkModel as never,
        ),
        new MongoUserReadAdapter(userModel as never),
        new MongoInvolveClickWriteAdapter(
          offerModel as never,
          deeplinkModel as never,
          userModel as never,
        ),
        new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
        new MongoInvolveMintReservationAdapter(deeplinkModel as never),
        new MongoInvolveCatalogueSyncAdapter(
          offerModel as never,
          feeRateModel as never,
        ),
        undefined,
        mintQuota as never,
      );

      await expect(
        guarded.createAffiliate(
          { offer_id: 120045, merchant_id: 920045, deeplink: '' } as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({ code: 'CASHBACK_NOT_ALLOWED' }),
      });
      expect(mintQuota.assertAllows).not.toHaveBeenCalled();
      expect(reservationCollection.insertOne).not.toHaveBeenCalled();
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('createAffiliate > given a cached link for a relinked card whose wrapped programme the partner forbids cashback on (#3118) > then refuses it without a click record or a partner call', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.collection.indexes.mockResolvedValue([destinationIndex()]);
      const cached = {
        _id: 'dl-existing',
        deeplink: 'https://existing.example/tracked',
        destination_url: 'https://merchant.example/deal?coupon=1',
        source: 'involve',
      };
      deeplinkModel.findOne.mockResolvedValue(cached);
      deeplinkModel.findOneAndUpdate.mockResolvedValue(cached);
      offerModel.exists.mockImplementation(programmeRows(RELINKED_CARD_ROWS));
      offerModel.distinct.mockImplementation(
        programmeDistinct(RELINKED_CARD_ROWS),
      );

      await expect(
        service.createAffiliate(
          {
            offer_id: 120045,
            merchant_id: 920045,
            deeplink: ' HTTPS://MERCHANT.EXAMPLE:443/deal?coupon=1 ',
          } as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({ code: 'CASHBACK_NOT_ALLOWED' }),
      });
      expect(deeplinkModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('createAffiliate > given a different destination hash > then mints and persists a separate exact target', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      cache.get.mockResolvedValue('tok');
      mockedAxios.post.mockResolvedValue({
        data: { data: { tracking_link: 'https://tracked.example/b' } },
      });
      deeplinkModel.create.mockResolvedValue({ _id: 'dl-b' });

      await service.createAffiliate(
        {
          offer_id: 7,
          merchant_id: 8,
          deeplink: 'https://merchant.example/b',
        } as never,
        user._id.toString(),
      );

      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
      expect(deeplinkModel.create.mock.calls[0][0]).toMatchObject({
        destination_url: 'https://merchant.example/b',
      });
    });

    it('createAffiliate > given a nonempty target and only a hashless legacy shop cache > then mints instead of reusing legacy', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      cache.get.mockResolvedValue('tok');
      mockedAxios.post.mockResolvedValue({
        data: { data: { tracking_link: 'https://tracked.example/coupon' } },
      });
      deeplinkModel.create.mockResolvedValue({ _id: 'dl-coupon' });

      await service.createAffiliate(
        {
          offer_id: 7,
          merchant_id: 8,
          deeplink: 'https://merchant.example/coupon',
        } as never,
        user._id.toString(),
      );

      expect(deeplinkModel.findOne).toHaveBeenCalledTimes(2);
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    });

    it('createAffiliate > given an empty general target and a hashless legacy Involve cache > then reuses it without re-minting and records the tap time', async () => {
      const user = { _id: new Types.ObjectId() };
      const legacyId = new Types.ObjectId();
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({
        _id: legacyId,
        deeplink: 'https://existing.example/general',
        source: 'involve',
      });
      deeplinkModel.findOneAndUpdate.mockResolvedValue({ _id: 'legacy' });

      const result = await service.createAffiliate(
        { offer_id: 7, merchant_id: 8, deeplink: '' } as never,
        user._id.toString(),
      );

      expect(result).toMatchObject({
        deeplink: 'https://existing.example/general',
      });
      expect(deeplinkModel.findOne).toHaveBeenCalledTimes(2);
      // Only the tap time is appended; the row keeps its legacy identity.
      // #6465 Part 5b: the row comes through InvolveReadPort, so its id is
      // hex; Mongoose casts it to the same ObjectId on the real store.
      expect(deeplinkModel.updateOne).toHaveBeenCalledWith(
        { _id: legacyId.toHexString(), destination_hash: { $exists: false } },
        { $push: { click_date: expect.any(Date) } },
      );
      expect(deeplinkModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(reservationCollection.insertOne).not.toHaveBeenCalled();
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('createAffiliate > given a hashless legacy Involve cache for a programme the partner forbids cashback on (#3118) > then refuses it without recording the tap time', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        deeplink: 'https://existing.example/general',
        source: 'involve',
      });
      offerModel.exists.mockImplementation(
        programmeRows([
          { source: 'involve', offer_id: 7, cashback_allowed: false },
        ]),
      );

      await expect(
        service.createAffiliate(
          { offer_id: 7, merchant_id: 8, deeplink: '' } as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({ code: 'CASHBACK_NOT_ALLOWED' }),
      });
      expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('createAffiliate > given a hashless legacy cache and the tap time cannot be saved > then still hands the customer the link', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        deeplink: 'https://existing.example/general',
        source: 'involve',
      });
      deeplinkModel.updateOne.mockRejectedValueOnce(new Error('write failed'));

      const result = await service.createAffiliate(
        { offer_id: 7, merchant_id: 8, deeplink: '' } as never,
        user._id.toString(),
      );

      expect(result).toMatchObject({
        deeplink: 'https://existing.example/general',
      });
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('createAffiliate > given an empty target > then only considers hashless rows that are also general destinations', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({
        deeplink: 'https://existing.example/general',
        source: 'involve',
      });
      deeplinkModel.findOneAndUpdate.mockResolvedValue({ _id: 'legacy' });

      await service.createAffiliate(
        { offer_id: 7, merchant_id: 8, deeplink: '' } as never,
        user._id.toString(),
      );

      expect(deeplinkModel.findOne.mock.calls[1][0]).toEqual(
        expect.objectContaining({
          destination_hash: { $exists: false },
          $and: expect.arrayContaining([
            {
              $or: [
                { destination_url: '' },
                { destination_url: { $exists: false } },
              ],
            },
          ]),
        }),
      );
    });

    it('createAffiliate > given a cache row from another provider source > then never reuses it', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      cache.get.mockResolvedValue('tok');
      mockedAxios.post.mockResolvedValue({
        data: { data: { tracking_link: 'https://involve.example/tracked' } },
      });
      deeplinkModel.create.mockResolvedValue({ _id: 'involve-row' });

      await service.createAffiliate(
        {
          offer_id: 7,
          merchant_id: 8,
          deeplink: 'https://merchant.example/coupon',
        } as never,
        user._id.toString(),
      );

      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
      expect(deeplinkModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(deeplinkModel.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'involve' }),
      );
    });

    // First-time affiliate: must create the deeplink on Involve, then persist
    // the returned tracking_link locally.
    it('createAffiliate > given no existing deeplink > then generates on Involve and stores the tracking_link', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      cache.get.mockResolvedValue('tok'); // token already cached
      mockedAxios.post.mockResolvedValue({
        data: { data: { tracking_link: 'https://track.example/new' } },
      });
      deeplinkModel.create.mockReturnValue({ _id: 'dl-new' });

      const result = await service.createAffiliate(
        { offer_id: 11, merchant_id: 22, deeplink: '' } as never,
        user._id.toString(),
      );

      expect(result).toEqual({ _id: 'dl-new' });
      const persisted = deeplinkModel.create.mock.calls[0][0];
      expect(persisted.deeplink).toBe('https://track.example/new');
      expect(persisted).toMatchObject({
        destination_url: '',
        source: 'involve',
      });
      expect(persisted.destination_hash).toMatch(/^[a-f0-9]{64}$/);
    });

    it('createAffiliate > given two concurrent identical requests > then one provider mint wins and both calls resolve safely', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      cache.get.mockResolvedValue('tok');
      let releaseProvider!: () => void;
      const providerGate = new Promise<void>((resolve) => {
        releaseProvider = resolve;
      });
      mockedAxios.post.mockImplementation(async () => {
        await providerGate;
        return {
          data: { data: { tracking_link: 'https://track.example/concurrent' } },
        };
      });
      deeplinkModel.create.mockResolvedValue({ _id: 'winner' });
      deeplinkModel.findOneAndUpdate.mockResolvedValue({ _id: 'winner' });
      const input = {
        offer_id: 11,
        merchant_id: 22,
        deeplink: 'https://merchant.example/exact',
      } as never;

      const first = service.createAffiliate(input, user._id.toString());
      const second = service.createAffiliate(input, user._id.toString());
      await Promise.resolve();
      releaseProvider();

      await expect(Promise.all([first, second])).resolves.toHaveLength(2);
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
      expect(deeplinkModel.create).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['credentialed', 'https://user:secret@track.example/x'],
      ['untrusted', 'https://attacker.example/x'],
      ['private', 'http://127.0.0.1/internal'],
    ])(
      'createAffiliate > given the provider returns a %s tracked URL > then rejects it and never persists',
      async (_label, trackingLink) => {
        const user = { _id: new Types.ObjectId() };
        userModel.exists.mockResolvedValue(user);
        deeplinkModel.findOne.mockResolvedValue(null);
        cache.get.mockResolvedValue('tok');
        mockedAxios.post.mockResolvedValue({
          data: { data: { tracking_link: trackingLink } },
        });

        await expect(
          service.createAffiliate(
            {
              offer_id: 11,
              merchant_id: 22,
              deeplink: 'https://merchant.example/exact',
            } as never,
            user._id.toString(),
          ),
        ).rejects.toBeInstanceOf(BadGatewayException);
        expect(deeplinkModel.create).not.toHaveBeenCalled();
      },
    );

    it('createAffiliate > rejects an untrusted cached link before touching or returning it', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue({
        deeplink: 'https://attacker.example/cached',
        destination_url: '',
        source: 'involve',
      });

      await expect(
        service.createAffiliate(
          { offer_id: 11, merchant_id: 22, deeplink: '' } as never,
          user._id.toString(),
        ),
      ).rejects.toBeInstanceOf(BadGatewayException);
      expect(deeplinkModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(deeplinkModel.create).not.toHaveBeenCalled();
    });
  });

  describe('checkLegacyMintDestination (#2835)', () => {
    const REVIEWED_SHOPEE = {
      source: 'involve',
      offer_id: 5031,
      merchant_id: 103877,
      tracking_link: 'https://invol.co/aff_m?offer_id=5031&aff_id=1',
      merchant_domains: ['shopee.co.th'],
    };
    const catalogue = (row: Record<string, unknown> | null) =>
      offerModel.findOne.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(row),
        }),
      });

    it('checkLegacyMintDestination > given a deeplink host outside the reviewed merchant domains > then it refuses before any mint', async () => {
      catalogue(REVIEWED_SHOPEE);

      await expect(
        service.checkLegacyMintDestination({
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: 'https://evil.example/landing',
        }),
      ).rejects.toThrow('deeplink host does not match the selected merchant');
      expect(offerModel.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ offer_id: 5031, merchant_id: 103877 }),
      );
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('checkLegacyMintDestination > given a shop page on the reviewed domain > then it lets the mint through', async () => {
      catalogue(REVIEWED_SHOPEE);

      await expect(
        service.checkLegacyMintDestination({
          offer_id: 5031,
          merchant_id: 103877,
          deeplink: 'https://shopee.co.th/xiaomi.thailand',
        }),
      ).resolves.toBeUndefined();
    });
  });

  describe('rationed page destination (#3054)', () => {
    it('createAffiliate > given a new destination refused by the quota on a cache miss > then nothing is written and no partner call is made', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.collection.indexes.mockResolvedValue([destinationIndex()]);
      deeplinkModel.findOne.mockResolvedValue(null);
      // The quota refuses the new destination before any reservation or partner
      // call, so a rationed page attempt spends no quota and leaves nothing behind.
      const mintQuota = {
        assertAllows: jest.fn().mockRejectedValue(
          new UnprocessableEntityException({
            message:
              "This month's cashback-link budget for new shops is used up.",
            code: 'INVOLVE_MINT_QUOTA_RATIONED',
          }),
        ),
      };
      const guarded = new InvolveService(
        cache as never,
        offerModel as never,
        deeplinkModel as never,
        userModel as never,
        categoryModel as never,
        conversionModel as never,
        feeRateModel as never,
        involveShopModel as never,
        categoryIntegrity as never,
        new MongoInvolveStorageIndexAdapter(
          offerModel as never,
          deeplinkModel as never,
        ),
        new MongoInvolveReadAdapter(
          offerModel as never,
          conversionModel as never,
          feeRateModel as never,
          involveShopModel as never,
          deeplinkModel as never,
        ),
        new MongoUserReadAdapter(userModel as never),
        new MongoInvolveClickWriteAdapter(
          offerModel as never,
          deeplinkModel as never,
          userModel as never,
        ),
        new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
        new MongoInvolveMintReservationAdapter(deeplinkModel as never),
        new MongoInvolveCatalogueSyncAdapter(
          offerModel as never,
          feeRateModel as never,
        ),
        undefined,
        mintQuota as never,
      );

      await expect(
        guarded.createAffiliate(
          {
            offer_id: 7,
            merchant_id: 8,
            deeplink: 'https://merchant.example/shop/now',
          } as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({
          code: 'INVOLVE_MINT_QUOTA_RATIONED',
        }),
      });

      expect(mintQuota.assertAllows).toHaveBeenCalledTimes(1);
      expect(deeplinkModel.create).not.toHaveBeenCalled();
      expect(deeplinkModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
      expect(reservationCollection.insertOne).not.toHaveBeenCalled();
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });
  });

  // Shared by the Shop now page refusals (#3054 review) and the product mint
  // tracking relink (#4414, #6103) suites below.
  // The real shape of the permanent refusal on /deeplink/generate (see the
  // test above): an HTTP 500 "Something went wrong", which becomes a 502
  // PROVIDER_REJECTED.
  const permanentRefusal = () =>
    Object.assign(new Error('Request failed with status code 500'), {
      response: {
        status: 500,
        data: { status: 'error', message: 'Something went wrong', data: [] },
      },
    });

  function arrangeProgrammeMint(overrides: Record<string, unknown> = {}) {
    const user = { _id: new Types.ObjectId() };
    const stored = {
      _id: new Types.ObjectId(),
      offer_id: 349,
      merchant_id: 7349,
      offer_name: 'Shop',
      consecutive_mint_failures: 0,
      ...overrides,
    };
    userModel.exists.mockResolvedValue(user);
    deeplinkModel.findOne.mockResolvedValue(null);
    cache.get.mockResolvedValue('tok');
    offerModel.findOne.mockImplementation((filter: Record<string, unknown>) =>
      query(isLiveInvolveMintLookup(filter) ? stored : null),
    );
    offerModel.findOneAndUpdate = jest.fn().mockReturnValue(query(null));
    // An empty offer index: the relink finds no replacement, so it never rewrites the row.
    (service as unknown as { offerIndexCache: unknown }).offerIndexCache = {
      at: Date.now(),
      index: new Map(),
    };
    return { user, stored };
  }

  // A unique replacement campaign on the same preview host, so the relink would
  // rewrite the offer row if it were allowed to run.
  function arrangeReplacement() {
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
  }

  // The other partner answer that starts a relink: the programme is not
  // available (#1232).
  const programmeUnavailable = () =>
    Object.assign(new Error('Request failed with status code 422'), {
      response: {
        status: 422,
        data: {
          status: 'error',
          message: 'Program is not available in Involve Asia',
        },
      },
    });

  // #4414: a read error on the replacement campaign's "Partner allows
  // cashback" flag, in the Mongo driver's shape (no partner `response`).
  const flagReadFailure = () =>
    Object.assign(new Error('operation exceeded time limit'), {
      name: 'MongoServerError',
      code: 50,
      codeName: 'MaxTimeMSExpired',
    });

  // The brand circuit hides a card by setting its partner_availability to
  // unavailable, which takes it off browse (#6103 review). Every hide write
  // carries it; the counter write and the relink's own write do not.
  const hideWritesOf = () =>
    offerModel.updateOne.mock.calls.filter(
      ([, update]: [unknown, { $set?: Record<string, unknown> }]) =>
        update?.$set?.partner_availability === 'unavailable',
    );

  describe('shop now page refusals (#3054 review)', () => {
    // A relink test queues a second partner answer for a mint that a refused
    // relink never makes. Drop it after every test, pass or fail, so it can
    // never answer the next test's partner call (#4414).
    afterEach(() => {
      mockedAxios.post.mockReset();
    });

    it('createAffiliate > given a page destination the partner refuses > then the brand circuit and the offer row are left unchanged', async () => {
      const { user } = arrangeProgrammeMint();
      mockedAxios.post.mockRejectedValueOnce(permanentRefusal());

      await expect(
        service.createAffiliate(
          {
            offer_id: 349,
            merchant_id: 7349,
            deeplink: 'https://merchant.example/shop/now',
          } as never,
          user._id.toString(),
          { shopNowPage: true },
        ),
      ).rejects.toMatchObject({
        status: 502,
        response: { code: 'PROVIDER_REJECTED' },
      });

      expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    it('createAffiliate > given the same refusal for a product link > then the brand circuit still counts it, as before', async () => {
      const { user, stored } = arrangeProgrammeMint();
      mockedAxios.post.mockRejectedValueOnce(permanentRefusal());

      await expect(
        service.createAffiliate(
          {
            offer_id: 349,
            merchant_id: 7349,
            deeplink: 'https://merchant.example/product/1',
          } as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({
        status: 502,
        response: { code: 'PROVIDER_REJECTED' },
      });

      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: stored._id },
        expect.objectContaining({
          $inc: { consecutive_mint_failures: 1 },
        }),
        expect.anything(),
      );
    });

    it('createAffiliate > given nine product failures and a Shop now page success, then one more product failure leaves the count at 1', async () => {
      const { user } = arrangeProgrammeMint();
      // A small model of the offer row: the failure $inc and the success reset are applied to it.
      const row = { consecutive_mint_failures: 0 };
      offerModel.findOneAndUpdate = jest.fn(
        (
          _filter: unknown,
          update: { $inc?: { consecutive_mint_failures?: number } },
        ) => {
          row.consecutive_mint_failures +=
            update.$inc?.consecutive_mint_failures ?? 0;
          return query({ ...row });
        },
      );
      offerModel.updateOne = jest.fn(
        (_filter: unknown, update: { $set?: Record<string, unknown> }) => {
          if (typeof update.$set?.consecutive_mint_failures === 'number') {
            row.consecutive_mint_failures =
              update.$set.consecutive_mint_failures;
          }
          return Promise.resolve({});
        },
      );
      const productDestination = (n: number) =>
        ({
          offer_id: 349,
          merchant_id: 7349,
          deeplink: `https://merchant.example/product/${n}`,
        }) as never;
      for (let n = 1; n <= 9; n += 1) {
        mockedAxios.post.mockRejectedValueOnce(permanentRefusal());
        await expect(
          service.createAffiliate(productDestination(n), user._id.toString()),
        ).rejects.toMatchObject({ status: 502 });
      }
      expect(row.consecutive_mint_failures).toBe(9);

      mockedAxios.post.mockResolvedValueOnce({
        data: { data: { tracking_link: 'https://track.example/page' } },
      });
      deeplinkModel.create.mockReturnValueOnce({ _id: 'dl-page' });
      await expect(
        service.createAffiliate(
          {
            offer_id: 349,
            merchant_id: 7349,
            deeplink: 'https://merchant.example/shop/now',
          } as never,
          user._id.toString(),
          { shopNowPage: true },
        ),
      ).resolves.toEqual({ _id: 'dl-page' });

      mockedAxios.post.mockRejectedValueOnce(permanentRefusal());
      await expect(
        service.createAffiliate(productDestination(10), user._id.toString()),
      ).rejects.toMatchObject({ status: 502 });
      expect(row.consecutive_mint_failures).toBe(1);
    });

    it('createAffiliate > given a page destination refused on a programme with a unique replacement campaign, then the relink is not run and the offer row is not rewritten', async () => {
      const { user } = arrangeProgrammeMint({
        preview_url: 'https://shop.example/',
        offer_name: 'Shop',
      });
      arrangeReplacement();
      mockedAxios.post.mockRejectedValueOnce(permanentRefusal());

      await expect(
        service.createAffiliate(
          {
            offer_id: 349,
            merchant_id: 7349,
            deeplink: 'https://merchant.example/shop/now',
          } as never,
          user._id.toString(),
          { shopNowPage: true },
        ),
      ).rejects.toMatchObject({
        status: 502,
        response: { code: 'PROVIDER_REJECTED' },
      });

      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    it('createAffiliate > given a product destination refused on a programme with a unique replacement campaign, then the relink rewrites the offer row to the replacement', async () => {
      const { user, stored } = arrangeProgrammeMint({
        preview_url: 'https://shop.example/',
        offer_name: 'Shop',
      });
      arrangeReplacement();
      mockedAxios.post
        .mockRejectedValueOnce(permanentRefusal())
        .mockResolvedValueOnce({
          data: { data: { tracking_link: 'https://track.example/relinked' } },
        });
      deeplinkModel.create.mockReturnValueOnce({ _id: 'dl-relinked' });

      await expect(
        service.createAffiliate(
          {
            offer_id: 349,
            merchant_id: 7349,
            deeplink: 'https://merchant.example/product/1',
          } as never,
          user._id.toString(),
        ),
      ).resolves.toEqual({ _id: 'dl-relinked' });

      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { _id: stored._id },
        {
          $set: expect.objectContaining({
            provider_offer_id: 777,
            provider_merchant_id: 888,
          }),
        },
      );
    });

    it('createAffiliate > given a refused product link whose unique replacement campaign the partner forbids cashback on (#3118) > then the card is not relinked onto it and no second mint is made', async () => {
      const { user, stored } = arrangeProgrammeMint({
        preview_url: 'https://shop.example/',
        offer_name: 'Shop',
      });
      arrangeReplacement();
      offerModel.exists.mockImplementation(
        programmeRows([
          { source: 'involve', offer_id: 777, cashback_allowed: false },
        ]),
      );
      mockedAxios.post
        .mockRejectedValueOnce(permanentRefusal())
        .mockResolvedValueOnce({
          data: { data: { tracking_link: 'https://track.example/relinked' } },
        });
      deeplinkModel.create.mockReturnValueOnce({ _id: 'dl-relinked' });

      await expect(
        service.createAffiliate(
          {
            offer_id: 349,
            merchant_id: 7349,
            deeplink: 'https://merchant.example/product/1',
          } as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({
        status: 502,
        response: { code: 'PROVIDER_REJECTED' },
      });
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
      expect(offerModel.updateOne).not.toHaveBeenCalledWith(
        { _id: stored._id },
        { $set: expect.objectContaining({ provider_offer_id: 777 }) },
      );
    });

    it.each<[string, () => Error, number, number, string, string]>([
      [
        'a 422 programme-unavailable refusal',
        programmeUnavailable,
        422,
        422,
        'PROVIDER_PROGRAM_UNAVAILABLE',
        'provider_program_unavailable',
      ],
      [
        'the permanent 500 refusal',
        permanentRefusal,
        500,
        502,
        'PROVIDER_REJECTED',
        'provider_rejected',
      ],
    ])(
      "createAffiliate > given %s and a failed read of the replacement campaign's cashback flag at the brand circuit's 10th failure (#4414) > then the refusal stays definite: no relink, no second mint, the reservation is fenced as rejected, the circuit counts it without hiding the row (#6103 review), and the warn names the error code and both ids",
      async (_label, refusal, providerStatus, status, code, failureCode) => {
        // Nine failures in a row already, so this refusal is the brand
        // circuit's 10th (#4414 review L4).
        const { user, stored } = arrangeProgrammeMint({
          preview_url: 'https://shop.example/',
          offer_name: 'Shop',
          consecutive_mint_failures: 9,
        });
        arrangeReplacement();
        offerModel.findOneAndUpdate.mockReturnValue(
          query({ ...stored, consecutive_mint_failures: 10 }),
        );
        const leak = 'operation exceeded time limit';
        const logger = (service as any).logger;
        const loggerSpies = (
          ['warn', 'error', 'log', 'debug', 'verbose'] as const
        ).map((method) =>
          jest.spyOn(logger, method).mockImplementation(() => undefined),
        );
        const warn = loggerSpies[0];
        // Only the relink's read fails. The card check before the mint sends
        // no $or, so it still reads "not flagged".
        offerModel.exists.mockImplementation(
          async (filter: { $or?: unknown }) => {
            if (Array.isArray(filter.$or)) throw flagReadFailure();
            return null;
          },
        );
        // The second answer lets a fail-open relink mint, so the test can see it.
        mockedAxios.post
          .mockRejectedValueOnce(refusal())
          .mockResolvedValueOnce({
            data: { data: { tracking_link: 'https://track.example/relinked' } },
          });
        deeplinkModel.create.mockReturnValueOnce({ _id: 'dl-relinked' });

        await expect(
          service.createAffiliate(
            {
              offer_id: 349,
              merchant_id: 7349,
              deeplink: 'https://merchant.example/product/1',
            } as never,
            user._id.toString(),
          ),
        ).rejects.toMatchObject({ status, response: { code } });
        // The relink reached the read, so this test is not vacuous.
        expect(offerModel.exists).toHaveBeenCalledWith({
          source: { $in: ['involve', null] },
          cashback_allowed: false,
          $or: [{ offer_id: 777 }, { provider_offer_id: 777 }],
        });
        // A flag that was not read never relinks or mints.
        expect(mockedAxios.post).toHaveBeenCalledTimes(1);
        expect(offerModel.updateOne).not.toHaveBeenCalledWith(
          { _id: stored._id },
          { $set: expect.objectContaining({ provider_offer_id: 777 }) },
        );
        // The partner's refusal is fenced as definite, never left uncertain.
        expect(Array.from(reservationStore.values())[0]).toMatchObject({
          status: 'provider_rejected',
          provider_status_code: providerStatus,
          failure_code: failureCode,
        });
        // #4414 review L4: the circuit counts the refusal once. #6103 review:
        // a flag that was not read may have been the last check before a repair
        // of the card, so even at the threshold the card is not hidden.
        expect(offerModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
        expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
          { _id: stored._id },
          expect.objectContaining({ $inc: { consecutive_mint_failures: 1 } }),
          expect.anything(),
        );
        expect(hideWritesOf()).toEqual([]);
        // #4414 review L3 / N2: the warn names the read error by its name
        // and code, and the card and programme ids. No logger method carries
        // the error's message (watching warn alone would miss a leak on error;
        // JSON.stringify of an Error is "{}", so dump message too).
        for (const spy of loggerSpies) {
          const dumped = spy.mock.calls
            .flat()
            .map((arg) =>
              arg instanceof Error
                ? `${arg.name}: ${arg.message}`
                : typeof arg === 'string'
                  ? arg
                  : JSON.stringify(arg),
            )
            .join('\n');
          expect(dumped).not.toContain(leak);
        }
        const warned = warn.mock.calls.map(([line]) => String(line));
        expect(
          warned.filter((line) => line.startsWith('Involve relink skipped')),
        ).toEqual([
          'Involve relink skipped for offer 349: the cashback flag of replacement programme 777 could not be read (name=MongoServerError code=50 codeName=MaxTimeMSExpired), so the partner refusal stands.',
        ]);
      },
    );
  });

  describe('product mint tracking relink (#4414, #6103)', () => {
    // A relink test queues a second partner answer for a mint that a refused
    // relink never makes. Drop it after every test, pass or fail, so it can
    // never answer the next test's partner call (#4414).
    afterEach(() => {
      mockedAxios.post.mockReset();
    });

    // #6103: the relink awaits two more things that can reject, the partner
    // catalogue read and its own write to the offer row. The partner has already
    // refused this mint for certain when the relink starts, so, as for the
    // cashback flag read (#4414), a rejection from either must leave that
    // refusal definite. An error that escaped would take the uncertain branch:
    // the reservation stays provider_started, which locks the member out until
    // the stuck-reservation grace, and the member gets 502 PROVIDER_UNAVAILABLE.
    //
    // #6103 review: a relink that our own infrastructure skipped is not a
    // verdict on the card. The refusal is still fenced as definite and the
    // circuit still counts it, but it never hides the catalogue card, because
    // the relink that did not run might have repaired it. A refusal that nothing
    // on our side got in the way of keeps the circuit's hide at its 10th failure.
    type DefiniteRefusal = [
      label: string,
      refusal: () => Error,
      providerStatus: number,
      status: number,
      code: string,
      failureCode: string,
    ];
    const definiteRefusals: DefiniteRefusal[] = [
      [
        'a 422 programme-unavailable refusal',
        programmeUnavailable,
        422,
        422,
        'PROVIDER_PROGRAM_UNAVAILABLE',
        'provider_program_unavailable',
      ],
      [
        'the permanent 500 refusal',
        permanentRefusal,
        500,
        502,
        'PROVIDER_REJECTED',
        'provider_rejected',
      ],
    ];

    // What loadOfferIndex rejects with: a plain Error (getOfferAll rethrows
    // only a message, and the waiter's own budget is OFFER_INDEX_TIMEOUT).
    const catalogueReadFailure = () => new Error('OFFER_INDEX_TIMEOUT');

    // A Mongo write that fails in transit, in the driver's shape. The server may
    // or may not have applied it.
    const relinkWriteFailure = () =>
      Object.assign(
        new Error('connection 7 to db-0.example.internal:27017 closed'),
        { name: 'MongoNetworkError' },
      );

    const refusedProductMint = (user: { _id: Types.ObjectId }) =>
      service.createAffiliate(
        {
          offer_id: 349,
          merchant_id: 7349,
          deeplink: 'https://merchant.example/product/1',
        } as never,
        user._id.toString(),
      );

    const relinkedTrackingAnswer = () => ({
      data: { data: { tracking_link: 'https://track.example/relinked' } },
    });

    // The relink's own write, told apart from the brand circuit's writes to the
    // same row by the programme id it claims.
    const relinkWritesOf = () =>
      offerModel.updateOne.mock.calls.filter(
        ([, update]: [unknown, { $set?: Record<string, unknown> }]) =>
          update?.$set?.provider_offer_id === 777,
      );

    // Silences the service logger and reports what it was given. The relink's
    // lines are the ones that start with "Involve relink skipped", at warn or at
    // error level.
    function captureLogger() {
      const logger = (service as any).logger;
      const spies = (['warn', 'error', 'log', 'debug', 'verbose'] as const).map(
        (method) =>
          jest.spyOn(logger, method).mockImplementation(() => undefined),
      );
      const skipLines = (spy: jest.SpyInstance) =>
        spy.mock.calls
          .map(([line]) => String(line))
          .filter((line) => line.startsWith('Involve relink skipped'));
      return {
        relinkWarns: () => skipLines(spies[0]),
        relinkErrors: () => skipLines(spies[1]),
        relinkSkips: () => [...skipLines(spies[0]), ...skipLines(spies[1])],
        // Every argument any logger method received, as text. JSON.stringify of
        // an Error is "{}", so an Error is dumped with its message.
        everything: () =>
          spies
            .flatMap((spy) => spy.mock.calls.flat())
            .map((arg) =>
              arg instanceof Error
                ? `${arg.name}: ${arg.message}`
                : typeof arg === 'string'
                  ? arg
                  : JSON.stringify(arg),
            )
            .join('\n'),
      };
    }

    it.each(definiteRefusals)(
      'createAffiliate > given %s and a failed read of the partner catalogue inside the relink (#6103) > then the refusal stays definite: the reservation is fenced as rejected with the partner failure code, there is one provider call and no relink write, the circuit counts it once without hiding the card, and the warn says reason=timeout',
      async (_label, refusal, providerStatus, status, code, failureCode) => {
        // Nine failures in a row already, so this refusal is the brand
        // circuit's 10th. An infrastructure skip must not hide the card.
        const { user, stored } = arrangeProgrammeMint({
          preview_url: 'https://shop.example/',
          offer_name: 'Shop',
          consecutive_mint_failures: 9,
        });
        arrangeReplacement();
        offerModel.findOneAndUpdate.mockReturnValue(
          query({ ...stored, consecutive_mint_failures: 10 }),
        );
        const { relinkWarns, everything } = captureLogger();
        const readCatalogue = jest
          .spyOn(service, 'loadOfferIndex')
          .mockRejectedValue(catalogueReadFailure());
        // The second answer lets a fail-open relink mint, so the test can see it.
        mockedAxios.post
          .mockRejectedValueOnce(refusal())
          .mockResolvedValueOnce(relinkedTrackingAnswer());
        deeplinkModel.create.mockReturnValueOnce({ _id: 'dl-relinked' });

        const outcome = await refusedProductMint(user).then(
          () => 'minted',
          (error: unknown) => error,
        );

        // The relink reached the read, so this test is not vacuous.
        expect(readCatalogue).toHaveBeenCalledTimes(1);
        // The partner's refusal is fenced as definite, never left uncertain.
        expect(Array.from(reservationStore.values())[0]).toMatchObject({
          status: 'provider_rejected',
          provider_status_code: providerStatus,
          failure_code: failureCode,
        });
        // The member gets the partner's own answer, not PROVIDER_UNAVAILABLE.
        expect(outcome).toMatchObject({ status, response: { code } });
        // A catalogue that was not read never relinks or mints.
        expect(mockedAxios.post).toHaveBeenCalledTimes(1);
        expect(relinkWritesOf()).toEqual([]);
        expect(deeplinkModel.create).not.toHaveBeenCalled();
        // The circuit counts the refusal once. The skip is ours, so the card
        // stays listed even at the hide threshold.
        expect(offerModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
        expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
          { _id: stored._id },
          expect.objectContaining({ $inc: { consecutive_mint_failures: 1 } }),
          expect.anything(),
        );
        expect(hideWritesOf()).toEqual([]);
        // One warn. The timeout is a fixed reason, never the error message
        // and never name=Error code=unknown.
        expect(relinkWarns()).toEqual([
          'Involve relink skipped for offer 349: the partner catalogue could not be read (reason=timeout), so the partner refusal stands.',
        ]);
        expect(everything()).not.toContain('OFFER_INDEX_TIMEOUT');
        expect(everything()).not.toContain('name=Error');
      },
    );

    it.each(definiteRefusals)(
      'createAffiliate > given %s and an upstream error reading the partner catalogue inside the relink (#6103) > then the refusal stays definite without hiding the card, and the warn says reason=error',
      async (_label, refusal, providerStatus, status, code, failureCode) => {
        const { user, stored } = arrangeProgrammeMint({
          preview_url: 'https://shop.example/',
          offer_name: 'Shop',
          consecutive_mint_failures: 9,
        });
        arrangeReplacement();
        offerModel.findOneAndUpdate.mockReturnValue(
          query({ ...stored, consecutive_mint_failures: 10 }),
        );
        const { relinkWarns, everything } = captureLogger();
        const upstream = 'connect ECONNREFUSED 10.1.2.3:443';
        jest
          .spyOn(service, 'loadOfferIndex')
          .mockRejectedValue(new Error(upstream));
        mockedAxios.post
          .mockRejectedValueOnce(refusal())
          .mockResolvedValueOnce(relinkedTrackingAnswer());
        deeplinkModel.create.mockReturnValueOnce({ _id: 'dl-relinked' });

        await expect(refusedProductMint(user)).rejects.toMatchObject({
          status,
          response: { code },
        });

        expect(Array.from(reservationStore.values())[0]).toMatchObject({
          status: 'provider_rejected',
          provider_status_code: providerStatus,
          failure_code: failureCode,
        });
        expect(mockedAxios.post).toHaveBeenCalledTimes(1);
        expect(relinkWritesOf()).toEqual([]);
        expect(hideWritesOf()).toEqual([]);
        expect(relinkWarns()).toEqual([
          'Involve relink skipped for offer 349: the partner catalogue could not be read (reason=error), so the partner refusal stands.',
        ]);
        expect(everything()).not.toContain(upstream);
        expect(everything()).not.toContain('10.1.2.3');
      },
    );

    it.each(definiteRefusals)(
      'createAffiliate > given %s and a failed write of the relink to the offer row (#6103) > then the refusal stays definite: the reservation is fenced as rejected with the partner failure code, there is one provider call and one relink write, the circuit counts it once without hiding the card, and the error log names the error class only',
      async (_label, refusal, providerStatus, status, code, failureCode) => {
        const { user, stored } = arrangeProgrammeMint({
          preview_url: 'https://shop.example/',
          offer_name: 'Shop',
          consecutive_mint_failures: 9,
        });
        arrangeReplacement();
        offerModel.findOneAndUpdate.mockReturnValue(
          query({ ...stored, consecutive_mint_failures: 10 }),
        );
        const { relinkWarns, relinkErrors, everything } = captureLogger();
        // Only the relink's own write fails. The circuit's writes still land.
        offerModel.updateOne.mockImplementation(
          async (
            _filter: unknown,
            update: { $set?: Record<string, unknown> },
          ) => {
            if (update?.$set?.provider_offer_id === 777) {
              throw relinkWriteFailure();
            }
            return {};
          },
        );
        // The second answer lets a fail-open relink mint, so the test can see it.
        mockedAxios.post
          .mockRejectedValueOnce(refusal())
          .mockResolvedValueOnce(relinkedTrackingAnswer());
        deeplinkModel.create.mockReturnValueOnce({ _id: 'dl-relinked' });

        const outcome = await refusedProductMint(user).then(
          () => 'minted',
          (error: unknown) => error,
        );

        // The fence first: the partner's refusal is definite, never uncertain.
        expect(Array.from(reservationStore.values())[0]).toMatchObject({
          status: 'provider_rejected',
          provider_status_code: providerStatus,
          failure_code: failureCode,
        });
        expect(outcome).toMatchObject({ status, response: { code } });
        // The relink wrote once, to this card, and nothing minted on the
        // programme that write was meant to claim.
        expect(relinkWritesOf()).toEqual([
          [
            { _id: stored._id },
            {
              $set: expect.objectContaining({
                provider_offer_id: 777,
                provider_merchant_id: 888,
              }),
            },
          ],
        ]);
        expect(mockedAxios.post).toHaveBeenCalledTimes(1);
        expect(deeplinkModel.create).not.toHaveBeenCalled();
        expect(offerModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
        expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
          { _id: stored._id },
          expect.objectContaining({ $inc: { consecutive_mint_failures: 1 } }),
          expect.anything(),
        );
        expect(hideWritesOf()).toEqual([]);
        expect(relinkWarns()).toEqual([]);
        expect(relinkErrors()).toEqual([
          'Involve relink skipped for offer 349: the repair of replacement programme 777 could not be saved (name=MongoNetworkError code=unknown codeName=unknown), so the partner refusal stands.',
        ]);
        expect(everything()).not.toContain('db-0.example.internal');
      },
    );

    it.each(definiteRefusals)(
      'createAffiliate > given %s and no replacement campaign (#6103) > then the refusal stays definite and the 10th failure still hides the card',
      async (_label, refusal, providerStatus, status, code, failureCode) => {
        const { user, stored } = arrangeProgrammeMint({
          consecutive_mint_failures: 9,
        });
        offerModel.findOneAndUpdate.mockReturnValue(
          query({ ...stored, consecutive_mint_failures: 10 }),
        );
        const { relinkSkips } = captureLogger();
        mockedAxios.post.mockRejectedValueOnce(refusal());

        await expect(refusedProductMint(user)).rejects.toMatchObject({
          status,
          response: { code },
        });

        expect(Array.from(reservationStore.values())[0]).toMatchObject({
          status: 'provider_rejected',
          provider_status_code: providerStatus,
          failure_code: failureCode,
        });
        expect(mockedAxios.post).toHaveBeenCalledTimes(1);
        expect(relinkWritesOf()).toEqual([]);
        expect(relinkSkips()).toEqual([]);
        expect(offerModel.updateOne).toHaveBeenCalledWith(
          expect.objectContaining({ _id: stored._id }),
          {
            $set: expect.objectContaining({
              partner_availability: 'unavailable',
              partner_hidden_reason: 'mint_failures',
            }),
          },
        );
      },
    );

    it.each(definiteRefusals)(
      'createAffiliate > given %s whose replacement the partner forbids cashback on, at the circuit threshold (#3118, #6103) > then the card is not relinked and the 10th failure still hides it',
      async (_label, refusal, providerStatus, status, code, failureCode) => {
        const { user, stored } = arrangeProgrammeMint({
          preview_url: 'https://shop.example/',
          offer_name: 'Shop',
          consecutive_mint_failures: 9,
        });
        arrangeReplacement();
        offerModel.findOneAndUpdate.mockReturnValue(
          query({ ...stored, consecutive_mint_failures: 10 }),
        );
        offerModel.exists.mockImplementation(
          programmeRows([
            { source: 'involve', offer_id: 777, cashback_allowed: false },
          ]),
        );
        const { relinkSkips } = captureLogger();
        mockedAxios.post
          .mockRejectedValueOnce(refusal())
          .mockResolvedValueOnce(relinkedTrackingAnswer());

        await expect(refusedProductMint(user)).rejects.toMatchObject({
          status,
          response: { code },
        });

        expect(Array.from(reservationStore.values())[0]).toMatchObject({
          status: 'provider_rejected',
          provider_status_code: providerStatus,
          failure_code: failureCode,
        });
        expect(mockedAxios.post).toHaveBeenCalledTimes(1);
        expect(relinkWritesOf()).toEqual([]);
        expect(relinkSkips()).toEqual([]);
        expect(hideWritesOf().length).toBeGreaterThan(0);
      },
    );

    it('createAffiliate > given ten product refusals whose catalogue read the relink skips (#6103) > then each fences the partner refusal, the circuit counts all ten, and the card stays listed', async () => {
      const { user, stored } = arrangeProgrammeMint({
        preview_url: 'https://shop.example/',
        offer_name: 'Shop',
      });
      arrangeReplacement();
      const { everything } = captureLogger();
      offerModel.findOneAndUpdate = jest.fn(() => {
        stored.consecutive_mint_failures += 1;
        return query({ ...stored });
      });
      jest
        .spyOn(service, 'loadOfferIndex')
        .mockRejectedValue(catalogueReadFailure());

      for (let n = 1; n <= 10; n += 1) {
        mockedAxios.post.mockRejectedValueOnce(permanentRefusal());
        await expect(refusedProductMint(user)).rejects.toMatchObject({
          status: 502,
          response: { code: 'PROVIDER_REJECTED' },
        });
        const reservation = Array.from(reservationStore.values())[0];
        expect(reservation).toMatchObject({
          status: 'provider_rejected',
          provider_status_code: 500,
          failure_code: 'provider_rejected',
        });
        reservation.lease_expires_at = new Date(Date.now() - 1);
      }

      expect(stored.consecutive_mint_failures).toBe(10);
      expect(mockedAxios.post).toHaveBeenCalledTimes(10);
      expect(hideWritesOf()).toEqual([]);
      expect(everything()).not.toContain('OFFER_INDEX_TIMEOUT');
    });

    it.each<[string, boolean]>([
      ['the write landed and only its acknowledgement was lost', true],
      ['the write never landed', false],
    ])(
      'createAffiliate > given a refusal and a relink write that fails because %s (#6103) > then the member retries after the cooldown and the card ends on the replacement with one successful mint',
      async (_label, landed) => {
        const { user, stored } = arrangeProgrammeMint({
          preview_url: 'https://shop.example/',
          offer_name: 'Shop',
        });
        arrangeReplacement();
        captureLogger();
        // The first relink write fails. Whether it took effect first is the
        // case under test: a single-document update lands whole or not at all.
        let writes = 0;
        offerModel.updateOne.mockImplementation(
          async (
            _filter: unknown,
            update: { $set?: Record<string, unknown> },
          ) => {
            if (update?.$set?.provider_offer_id !== 777) return {};
            writes += 1;
            if (writes === 1) {
              if (landed) Object.assign(stored, update.$set);
              throw relinkWriteFailure();
            }
            Object.assign(stored, update.$set);
            return {};
          },
        );
        mockedAxios.post.mockRejectedValueOnce(permanentRefusal());

        await expect(refusedProductMint(user)).rejects.toMatchObject({
          status: 502,
          response: { code: 'PROVIDER_REJECTED' },
        });
        const reservation = Array.from(reservationStore.values())[0];
        expect(reservation).toMatchObject({ status: 'provider_rejected' });

        // The rejection cooldown passes, and the member taps Shop now again.
        reservation.lease_expires_at = new Date(Date.now() - 1);
        if (!landed) mockedAxios.post.mockRejectedValueOnce(permanentRefusal());
        mockedAxios.post.mockResolvedValueOnce(relinkedTrackingAnswer());
        deeplinkModel.create.mockReturnValueOnce({ _id: 'dl-relinked' });

        await expect(refusedProductMint(user)).resolves.toEqual({
          _id: 'dl-relinked',
        });

        // The card ends on the replacement either way, and the only link the
        // partner minted went out on the replacement programme.
        expect(stored).toMatchObject({
          provider_offer_id: 777,
          provider_merchant_id: 888,
          tracking_link: 'https://track.example/relinked',
        });
        const calls = mockedAxios.post.mock.calls;
        expect(calls).toHaveLength(landed ? 2 : 3);
        expect(calls[calls.length - 1][1]).toMatchObject({
          offer_id: 777,
          merchant_id: 888,
        });
        // The write that never landed is simply made again, with the same
        // identity and link: it is idempotent. One that landed is not repeated.
        const relinkWrites = relinkWritesOf();
        expect(relinkWrites).toHaveLength(landed ? 1 : 2);
        const identities = relinkWrites.map(
          ([, update]: [unknown, { $set: Record<string, unknown> }]) => {
            const { partner_last_synced_at: _syncedAt, ...identity } =
              update.$set;
            return identity;
          },
        );
        for (const identity of identities) {
          expect(identity).toEqual(identities[0]);
        }
      },
    );

    it.each(definiteRefusals)(
      'createAffiliate > given %s on a programme with a unique replacement campaign > then the relink is unchanged by #6103: it saves the row once, mints again on the replacement and warns of nothing',
      async (_label, refusal) => {
        const { user, stored } = arrangeProgrammeMint({
          preview_url: 'https://shop.example/',
          offer_name: 'Shop',
        });
        arrangeReplacement();
        const { relinkWarns } = captureLogger();
        mockedAxios.post
          .mockRejectedValueOnce(refusal())
          .mockResolvedValueOnce(relinkedTrackingAnswer());
        deeplinkModel.create.mockReturnValueOnce({ _id: 'dl-relinked' });

        await expect(refusedProductMint(user)).resolves.toEqual({
          _id: 'dl-relinked',
        });

        expect(mockedAxios.post).toHaveBeenCalledTimes(2);
        expect(mockedAxios.post.mock.calls[0][1]).toMatchObject({
          offer_id: 349,
          merchant_id: 7349,
        });
        expect(mockedAxios.post.mock.calls[1][1]).toMatchObject({
          offer_id: 777,
          merchant_id: 888,
        });
        // One write, to this card. The mint never revives the row, so the
        // shared builder's availability is not part of it.
        const writes = relinkWritesOf();
        expect(writes).toEqual([
          [
            { _id: stored._id },
            {
              $set: expect.objectContaining({
                tracking_link: 'https://track.example/relinked',
                provider_offer_id: 777,
                provider_merchant_id: 888,
                partner_last_sync_state: 'succeeded',
                partner_last_sync_error: null,
              }),
            },
          ],
        ]);
        expect(writes[0][1].$set).not.toHaveProperty('partner_availability');
        expect(relinkWarns()).toEqual([]);
      },
    );

    // #6126: the first mint already went out on the live replacement, so the
    // "already relinked" answer names the programme that just refused. One tap
    // makes one partner call per refusal.
    it.each(definiteRefusals)(
      'createAffiliate > given %s on a card that already holds a live replacement in the catalogue (#6126) > then the refused programme is not called again: one provider call, the partner answer is fenced, no relink write, and the circuit counts it once',
      async (_label, refusal, providerStatus, status, code, failureCode) => {
        const { user, stored } = arrangeProgrammeMint({
          preview_url: 'https://shop.example/',
          offer_name: 'Shop',
          provider_offer_id: 777,
          provider_merchant_id: 888,
        });
        arrangeReplacement();
        const { relinkWarns } = captureLogger();
        // The second answer lets a repeat call mint, so the test can see it.
        mockedAxios.post
          .mockRejectedValueOnce(refusal())
          .mockResolvedValueOnce(relinkedTrackingAnswer());
        deeplinkModel.create.mockReturnValueOnce({ _id: 'dl-relinked' });

        await expect(refusedProductMint(user)).rejects.toMatchObject({
          status,
          response: { code },
        });

        expect(mockedAxios.post).toHaveBeenCalledTimes(1);
        expect(mockedAxios.post.mock.calls[0][1]).toMatchObject({
          offer_id: 777,
          merchant_id: 888,
        });
        expect(Array.from(reservationStore.values())[0]).toMatchObject({
          status: 'provider_rejected',
          provider_status_code: providerStatus,
          failure_code: failureCode,
        });
        expect(deeplinkModel.create).not.toHaveBeenCalled();
        expect(relinkWritesOf()).toEqual([]);
        expect(relinkWarns()).toEqual([]);
        expect(offerModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
        expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
          { _id: stored._id },
          expect.objectContaining({ $inc: { consecutive_mint_failures: 1 } }),
          expect.anything(),
        );
      },
    );
  });

  describe('readCachedDestinationForUser (#3054 review round 2)', () => {
    const POLL = { offer_id: 7, merchant_id: 8, deeplink: '' };
    const legacyRow = {
      _id: 'dl-legacy',
      deeplink: 'https://go.invol.co/legacy-member-link',
      source: 'involve',
      offer_id: 7,
      merchant_id: 8,
    };

    it('readCachedDestinationForUser > given only a legacy general row > then returns it, writes nothing, and records the tap only when asked', async () => {
      const user = { _id: new Types.ObjectId() };
      deeplinkModel.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(legacyRow);

      const served = await service.readCachedDestinationForUser(
        POLL as never,
        user._id.toString(),
      );

      expect(served).toMatchObject({ deeplink: legacyRow.deeplink });
      expect(deeplinkModel.create).not.toHaveBeenCalled();
      expect(deeplinkModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
      expect(reservationCollection.insertOne).not.toHaveBeenCalled();
      expect(mockedAxios.post).not.toHaveBeenCalled();

      served?.recordTap();
      expect(deeplinkModel.updateOne).toHaveBeenCalledWith(
        { _id: 'dl-legacy', destination_hash: { $exists: false } },
        { $push: { click_date: expect.any(Date) } },
      );
    });

    it('readCachedDestinationForUser > given the exact row, then returns it and writes nothing', async () => {
      const user = { _id: new Types.ObjectId() };
      deeplinkModel.findOne.mockResolvedValueOnce({
        _id: 'dl-exact',
        deeplink: 'https://tracked.example/exact',
        destination_url: 'https://merchant.example/deal',
        source: 'involve',
      });

      await expect(
        service.readCachedDestinationForUser(
          {
            offer_id: 7,
            merchant_id: 8,
            deeplink: 'https://merchant.example/deal',
          } as never,
          user._id.toString(),
        ),
      ).resolves.toMatchObject({ deeplink: 'https://tracked.example/exact' });
      expect(deeplinkModel.findOne).toHaveBeenCalledTimes(1);
      expect(deeplinkModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
    });

    it('readCachedDestinationForUser > given a Shop now page destination, then it never reads the legacy general row', async () => {
      const user = { _id: new Types.ObjectId() };
      deeplinkModel.findOne.mockResolvedValue(null);

      await expect(
        service.readCachedDestinationForUser(
          {
            offer_id: 7,
            merchant_id: 8,
            deeplink: 'https://merchant.example/shop/now',
          } as never,
          user._id.toString(),
        ),
      ).resolves.toBeNull();
      expect(deeplinkModel.findOne).toHaveBeenCalledTimes(1);
    });

    it('readCachedDestinationForUser > given a programme that refuses cashback, then it refuses with the guard 422 and reads no row', async () => {
      const user = { _id: new Types.ObjectId() };
      offerModel.exists.mockImplementation(
        programmeRows([
          { source: 'involve', offer_id: 7, cashback_allowed: false },
        ]),
      );

      await expect(
        service.readCachedDestinationForUser(
          POLL as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({ code: 'CASHBACK_NOT_ALLOWED' }),
      });
      expect(deeplinkModel.findOne).not.toHaveBeenCalled();
    });

    it('readCachedDestinationForUser > given a relinked card whose wrapped programme says No (#3118), then it refuses with the guard 422 and reads no row', async () => {
      const user = { _id: new Types.ObjectId() };
      deeplinkModel.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(legacyRow);
      offerModel.exists.mockImplementation(programmeRows(RELINKED_CARD_ROWS));
      offerModel.distinct.mockImplementation(
        programmeDistinct(RELINKED_CARD_ROWS),
      );

      await expect(
        service.readCachedDestinationForUser(
          { ...POLL, offer_id: 120045, merchant_id: 920045 } as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({ code: 'CASHBACK_NOT_ALLOWED' }),
      });
      expect(deeplinkModel.findOne).not.toHaveBeenCalled();
    });
  });

  describe('readCachedAffiliateForUser (#3118)', () => {
    // The Shop Now status poll reads this cache; it must refuse what a new
    // mint would refuse, and read nothing when it does.
    const POLL = {
      offer_id: 7,
      merchant_id: 8,
      deeplink: ' HTTPS://MERCHANT.EXAMPLE:443/deal?coupon=1 ',
    };
    const cached = {
      _id: 'dl-existing',
      deeplink: 'https://existing.example/tracked',
      destination_url: 'https://merchant.example/deal?coupon=1',
      source: 'involve',
    };

    it('given a cached link beside a flagged Involve row for the same offer id > then refuses it with the guard 422 and reads no cache row', async () => {
      const user = { _id: new Types.ObjectId() };
      deeplinkModel.findOne.mockResolvedValue(cached);
      offerModel.exists.mockImplementation(
        programmeRows([
          { source: 'involve', offer_id: 7, cashback_allowed: false },
          // An unflagged legacy twin under the same offer id does not answer
          // for the flagged Involve row.
          { offer_id: 7 },
        ]),
      );

      await expect(
        service.readCachedAffiliateForUser(POLL as never, user._id.toString()),
      ).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({ code: 'CASHBACK_NOT_ALLOWED' }),
      });
      expect(deeplinkModel.findOne).not.toHaveBeenCalled();
    });

    it('given a cached link and only an unanswered legacy twin > then returns the cached row', async () => {
      const user = { _id: new Types.ObjectId() };
      deeplinkModel.findOne.mockResolvedValue(cached);
      offerModel.exists.mockImplementation(programmeRows([{ offer_id: 7 }]));

      await expect(
        service.readCachedAffiliateForUser(POLL as never, user._id.toString()),
      ).resolves.toEqual(cached);
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('given a cached link for a relinked card whose wrapped programme says No (#3118) > then refuses it with the guard 422 and reads no cache row', async () => {
      const user = { _id: new Types.ObjectId() };
      deeplinkModel.findOne.mockResolvedValue(cached);
      offerModel.exists.mockImplementation(programmeRows(RELINKED_CARD_ROWS));
      offerModel.distinct.mockImplementation(
        programmeDistinct(RELINKED_CARD_ROWS),
      );

      await expect(
        service.readCachedAffiliateForUser(
          { ...POLL, offer_id: 120045, merchant_id: 920045 } as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({ code: 'CASHBACK_NOT_ALLOWED' }),
      });
      expect(deeplinkModel.findOne).not.toHaveBeenCalled();
    });

    it('given an invalid user id > then rejects before the partner flag is read', async () => {
      await expect(
        service.readCachedAffiliateForUser(POLL as never, 'not-a-valid-id'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(offerModel.exists).not.toHaveBeenCalled();
    });
  });

  describe('distributed mint reservations', () => {
    it('creates an absolute TTL index restricted to safe reservation states', async () => {
      await expect(service.ensureMintReservationRetentionIndex()).resolves.toBe(
        true,
      );

      expect(reservationCollection.createIndex).toHaveBeenCalledWith(
        { expires_at: 1 },
        {
          name: AFFILIATE_MINT_RESERVATION_TTL_INDEX,
          expireAfterSeconds: 0,
          partialFilterExpression: {
            status: {
              $in: [
                'reserved',
                'committed',
                'pre_mint_failed',
                'provider_rejected',
              ],
            },
          },
        },
      );
      expect(reservationCollection.dropIndex).toHaveBeenCalledWith(
        AFFILIATE_MINT_RESERVATION_PREVIOUS_TTL_INDEX,
      );
      expect(reservationCollection.dropIndex).toHaveBeenCalledWith(
        AFFILIATE_MINT_RESERVATION_LEGACY_TTL_INDEX,
      );
      expect(
        reservationCollection.createIndex.mock.invocationCallOrder[0],
      ).toBeLessThan(
        reservationCollection.dropIndex.mock.invocationCallOrder[0],
      );
    });

    it('keeps the legacy TTL index when creating v2 fails', async () => {
      reservationCollection.createIndex.mockRejectedValueOnce(
        Object.assign(new Error('index options conflict'), { code: 86 }),
      );
      const warn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);

      await expect(service.ensureMintReservationRetentionIndex()).resolves.toBe(
        false,
      );

      expect(reservationCollection.dropIndex).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('retention index is unavailable'),
      );
      warn.mockRestore();
    });

    // IMPORTANT 4 (final whole-branch review): the stuck-mint sweep runs
    // every 10 minutes against a 90-day collection whose only other index was
    // the TTL above; without this, both the sweep and the admin list
    // COLLSCAN. Field order matches the sweep's own filter + sort
    // (`status`, then `lease_expires_at`, then `ops_alerted_at`).
    it('creates the stuck-reservation sweep index', async () => {
      await expect(service.ensureStuckReservationSweepIndex()).resolves.toBe(
        true,
      );

      expect(reservationCollection.createIndex).toHaveBeenCalledWith(
        { status: 1, lease_expires_at: 1, ops_alerted_at: 1 },
        { name: AFFILIATE_MINT_RESERVATION_STUCK_SWEEP_INDEX },
      );
    });

    it('degrades to a collection scan, not a boot failure, when the sweep index cannot be created', async () => {
      reservationCollection.createIndex.mockRejectedValueOnce(
        new Error('index build failed'),
      );
      const warn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);

      await expect(service.ensureStuckReservationSweepIndex()).resolves.toBe(
        false,
      );

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('stuck-sweep index is unavailable'),
      );
      warn.mockRestore();
    });

    it('gives each new provider-unstarted reservation an absolute 90-day expiry', async () => {
      const identity = (service as any).destinationIdentity(
        {
          offer_id: 339,
          merchant_id: 7339,
          deeplink: 'https://merchant.example/reserved-ttl',
        },
        new Types.ObjectId().toString(),
      );

      // #6465 Part 8: the port's adapter builds the row; the take is read
      // back through the service.
      const reservation = await (service as any).acquireMintReservation(
        identity,
        'owner',
        'attempt',
      );

      expect(reservation.status).toBe('reserved');
      expect(reservation.expires_at).toEqual(
        new Date(
          reservation.created_at.getTime() +
            AFFILIATE_MINT_RESERVATION_RETENTION_MS,
        ),
      );
    });

    it('renews an expired unstarted reservation TTL and atomically removes it before provider start', async () => {
      const identity = (service as any).destinationIdentity(
        {
          offer_id: 339,
          merchant_id: 7339,
          deeplink: 'https://merchant.example/reserved-reclaim',
        },
        new Types.ObjectId().toString(),
      );
      const expired = storedMintReservation(
        identity,
        'old-owner',
        'old-attempt',
        new Date(Date.now() - AFFILIATE_MINT_RESERVATION_RETENTION_MS - 1),
      );
      reservationStore.set(expired._id, expired);

      const reclaimed = await (
        service as any
      ).reclaimExpiredUnstartedReservation(
        identity,
        'new-owner',
        'new-attempt',
      );
      expect(reclaimed).toMatchObject({
        status: 'reserved',
        owner_token: 'new-owner',
        attempt_token: 'new-attempt',
      });
      expect(reclaimed.expires_at.getTime()).toBeGreaterThan(Date.now());

      await expect(
        (service as any).markProviderStarted(
          identity,
          'new-owner',
          'new-attempt',
        ),
      ).resolves.toBe(true);
      expect(reservationStore.get(expired._id)).toMatchObject({
        status: 'provider_started',
      });
      expect(reservationStore.get(expired._id)).not.toHaveProperty(
        'expires_at',
      );
    });

    it.each([
      ['the exact partial index', destinationIndex()],
      [
        'a stricter non-partial index',
        destinationIndex({ partialFilterExpression: undefined }),
      ],
    ])('accepts %s as a safe uniqueness gate', async (_label, index) => {
      deeplinkModel.collection.indexes.mockResolvedValue([index]);

      await expect(
        (service as any).hasDestinationIdentityIndex(),
      ).resolves.toBe(true);
    });

    it.each([
      ['a non-unique index', destinationIndex({ unique: false })],
      [
        'an index with an extra key',
        destinationIndex({
          key: {
            source: 1,
            user_id: 1,
            offer_id: 1,
            merchant_id: 1,
            destination_hash: 1,
            unsafe_extra: 1,
          },
        }),
      ],
      [
        'an index with an extra partial predicate',
        destinationIndex({
          partialFilterExpression: {
            source: { $type: 'string' },
            destination_hash: { $type: 'string' },
            environment: 'dev',
          },
        }),
      ],
      [
        'an index whose partial predicate excludes string hashes',
        destinationIndex({
          partialFilterExpression: {
            source: { $type: 'string' },
            destination_hash: { $type: 'number' },
          },
        }),
      ],
    ])('rejects %s as the uniqueness gate', async (_label, index) => {
      deeplinkModel.collection.indexes.mockResolvedValue([index]);

      await expect(
        (service as any).hasDestinationIdentityIndex(),
      ).resolves.toBe(false);
    });

    it.each([
      ['general', ''],
      ['exact', 'https://merchant.example/coupon/339'],
    ])(
      'two independent service instances coalesce one %s provider mint and one cache row',
      async (_label, destination) => {
        const user = { _id: new Types.ObjectId() };
        userModel.exists.mockResolvedValue(user);
        cache.get.mockResolvedValue('tok');
        let persisted: Record<string, any> | null = null;
        deeplinkModel.findOne.mockImplementation(
          async (filter: Record<string, any>) => {
            if (
              persisted &&
              typeof filter.destination_hash === 'string' &&
              filter.destination_hash === persisted.destination_hash
            ) {
              return persisted;
            }
            return null;
          },
        );
        deeplinkModel.create.mockImplementation(
          async (doc: Record<string, any>) => {
            if (persisted) {
              throw Object.assign(new Error('duplicate cache row'), {
                code: 11000,
              });
            }
            persisted = { _id: 'cache-winner', ...doc };
            return persisted;
          },
        );
        deeplinkModel.findOneAndUpdate.mockImplementation(
          async () => persisted,
        );

        let releaseProvider!: () => void;
        const providerGate = new Promise<void>((resolve) => {
          releaseProvider = resolve;
        });
        mockedAxios.post.mockImplementation(async () => {
          await providerGate;
          return {
            data: { data: { tracking_link: 'https://track.example/winner' } },
          };
        });
        const firstService = constructIndependentService();
        const secondService = constructIndependentService();
        const dto = {
          offer_id: 339,
          merchant_id: 7339,
          deeplink: destination,
        } as never;

        const first = firstService.createAffiliate(dto, user._id.toString());
        const second = secondService.createAffiliate(dto, user._id.toString());
        for (
          let index = 0;
          index < 20 && mockedAxios.post.mock.calls.length < 1;
          index++
        ) {
          await Promise.resolve();
        }
        releaseProvider();

        await expect(Promise.all([first, second])).resolves.toHaveLength(2);
        expect(mockedAxios.post).toHaveBeenCalledTimes(1);
        expect(deeplinkModel.create).toHaveBeenCalledTimes(1);
        expect(persisted).toMatchObject({
          destination_url: destination,
          source: 'involve',
        });
        expect(Array.from(reservationStore.values())).toHaveLength(1);
        expect(Array.from(reservationStore.values())[0]).toMatchObject({
          status: 'committed',
          tracked_deeplink: 'https://track.example/winner',
        });
      },
    );

    it('requires the unique destination index before a new general mint', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      deeplinkModel.collection.createIndex.mockRejectedValue(
        new Error('index unavailable'),
      );

      await expect(
        service.createAffiliate(
          { offer_id: 339, merchant_id: 7339, deeplink: '' } as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({ status: 503 });
      expect(reservationCollection.insertOne).not.toHaveBeenCalled();
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('rechecks unique-index readiness before every new mint after an index is dropped', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      cache.get.mockResolvedValue('tok');
      mockedAxios.post.mockResolvedValue({
        data: { data: { tracking_link: 'https://track.example/first' } },
      });
      deeplinkModel.create.mockResolvedValue({ _id: 'first-cache' });

      await expect(
        service.createAffiliate(
          {
            offer_id: 339,
            merchant_id: 7339,
            deeplink: 'https://merchant.example/first',
          } as never,
          user._id.toString(),
        ),
      ).resolves.toEqual({ _id: 'first-cache' });
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);

      deeplinkModel.collection.indexes.mockResolvedValue([]);
      deeplinkModel.collection.createIndex.mockRejectedValue(
        new Error('index was dropped and cannot be rebuilt'),
      );

      await expect(
        service.createAffiliate(
          {
            offer_id: 340,
            merchant_id: 7340,
            deeplink: 'https://merchant.example/second',
          } as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({ status: 503 });
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    });

    it('reclaims an expired reservation only when the provider never started', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      cache.get.mockResolvedValue('tok');
      mockedAxios.post.mockResolvedValue({
        data: { data: { tracking_link: 'https://track.example/recovered' } },
      });
      deeplinkModel.create.mockResolvedValue({ _id: 'recovered' });
      const dto = {
        offer_id: 340,
        merchant_id: 7340,
        deeplink: 'https://merchant.example/recover',
      } as never;
      const identity = (service as any).destinationIdentity(
        dto,
        user._id.toString(),
      );
      const expired = storedMintReservation(
        identity,
        'dead-owner',
        'dead-attempt',
        new Date(Date.now() - 180_000),
      );
      reservationStore.set(expired._id, expired);

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).resolves.toEqual({ _id: 'recovered' });
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
      expect(reservationStore.get(expired._id)).toMatchObject({
        status: 'committed',
        tracked_deeplink: 'https://track.example/recovered',
      });
      expect(reservationStore.get(expired._id).attempt_token).not.toBe(
        'dead-attempt',
      );
    });

    it('records missing authentication token as a safe pre-mint failure and retries without a duplicate provider call', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      cache.get.mockResolvedValue(undefined);
      mockedAxios.post.mockResolvedValueOnce({ data: { data: {} } });
      const dto = {
        offer_id: 344,
        merchant_id: 7344,
        deeplink: 'https://merchant.example/auth-retry?coupon=EXACT',
      } as never;

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).rejects.toMatchObject({ status: 502 });
      const failed = Array.from(reservationStore.values())[0];
      expect(failed).toMatchObject({
        status: 'pre_mint_failed',
        failure_code: 'upstream_auth_failed',
      });
      expect(failed).not.toHaveProperty('provider_started_at');
      expect(failed.expires_at.getTime()).toBeGreaterThanOrEqual(
        failed.pre_mint_failed_at.getTime() +
          AFFILIATE_MINT_RESERVATION_RETENTION_MS -
          5,
      );
      expect(deeplinkModel.create).not.toHaveBeenCalled();

      mockedAxios.post
        .mockResolvedValueOnce({ data: { data: { token: 'fresh-token' } } })
        .mockResolvedValueOnce({
          data: { data: { tracking_link: 'https://track.example/auth-retry' } },
        });
      deeplinkModel.create.mockResolvedValue({ _id: 'auth-retry-cache' });

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).resolves.toEqual({ _id: 'auth-retry-cache' });
      expect(mockedAxios.post).toHaveBeenCalledTimes(3);
      expect(Array.from(reservationStore.values())[0]).toMatchObject({
        status: 'committed',
        tracked_deeplink: 'https://track.example/auth-retry',
      });
    });

    it('records an authentication request failure before provider start', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      cache.get.mockResolvedValue(undefined);
      mockedAxios.post.mockRejectedValueOnce(
        Object.assign(new Error('auth rejected'), {
          response: { status: 401, data: { status_code: 401 } },
        }),
      );

      await expect(
        service.createAffiliate(
          {
            offer_id: 345,
            merchant_id: 7345,
            deeplink: 'https://merchant.example/auth-failed',
          } as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({ status: 502 });

      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
      expect(Array.from(reservationStore.values())[0]).toMatchObject({
        status: 'pre_mint_failed',
      });
      expect(Array.from(reservationStore.values())[0]).not.toHaveProperty(
        'provider_started_at',
      );
    });

    it('records a definitive provider 422 as retryable rejection instead of poisoning the reservation', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      cache.get.mockResolvedValue('tok');
      mockedAxios.post.mockRejectedValueOnce(
        Object.assign(new Error('unprocessable'), {
          response: { status: 422, data: { status_code: 422 } },
        }),
      );
      const dto = {
        offer_id: 347,
        merchant_id: 7347,
        deeplink: 'https://merchant.example/provider-rejected',
      } as never;

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).rejects.toMatchObject({ status: 422 });
      const rejected = Array.from(reservationStore.values())[0];
      expect(rejected).toMatchObject({
        status: 'provider_rejected',
        failure_code: 'provider_program_unavailable',
        provider_status_code: 422,
      });
      expect(rejected.provider_rejected_at).toBeInstanceOf(Date);
      expect(rejected.expires_at).toBeInstanceOf(Date);

      // Cooldown retries are stable and never contact the paid provider.
      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).rejects.toMatchObject({ status: 422 });
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);

      rejected.lease_expires_at = new Date(Date.now() - 1);
      mockedAxios.post.mockResolvedValueOnce({
        data: {
          data: { tracking_link: 'https://track.example/recovered-422' },
        },
      });
      deeplinkModel.create.mockResolvedValue({ _id: 'recovered-422' });

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).resolves.toEqual({ _id: 'recovered-422' });
      expect(mockedAxios.post).toHaveBeenCalledTimes(2);
      expect(rejected).toMatchObject({
        status: 'committed',
        tracked_deeplink: 'https://track.example/recovered-422',
      });
    });

    // #2153 — Involve answered 200 with a real link; OUR allowlist refused the
    // host. That is not provider ambiguity: we know the provider acted and we
    // know we discarded it. Fencing it as `provider_started` locked the member
    // out of the brand permanently (#2149, SHEIN on `miniurl.app`, 0/31 over
    // 30 days). It belongs on the cooldown-reclaimable rejection path instead.
    it('recovers from a provider link our own host allowlist rejected instead of fencing it forever', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      cache.get.mockResolvedValue('tok');
      const untrusted =
        'https://not-yet-trusted.example/aff_m?offer_id=5043&aff_id=23854';
      mockedAxios.post.mockResolvedValueOnce({
        data: { data: { tracking_link: untrusted } },
      });
      const dto = {
        offer_id: 5043,
        merchant_id: 103889,
        deeplink: 'https://merchant.example/untrusted-tracking-host',
      } as never;

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).rejects.toMatchObject({ status: 502 });

      const fenced = Array.from(reservationStore.values())[0];
      expect(fenced).toMatchObject({
        status: 'provider_rejected',
        failure_code: 'provider_untrusted_tracking_url',
        provider_status_code: 200,
      });
      expect(fenced.provider_rejected_at).toBeInstanceOf(Date);

      // Cooldown holds: a retry inside it must not spend another paid mint.
      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).rejects.toBeDefined();
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);

      // Once the cooldown lapses and the host is trusted, the member recovers
      // without an operator clearing the fence by hand.
      fenced.lease_expires_at = new Date(Date.now() - 1);
      process.env.INVOLVE_TRACKING_HOSTS = `${process.env.INVOLVE_TRACKING_HOSTS},not-yet-trusted.example`;
      mockedAxios.post.mockResolvedValueOnce({
        data: { data: { tracking_link: untrusted } },
      });
      deeplinkModel.create.mockResolvedValue({ _id: 'recovered-untrusted' });

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).resolves.toEqual({ _id: 'recovered-untrusted' });
      expect(mockedAxios.post).toHaveBeenCalledTimes(2);
      expect(fenced).toMatchObject({
        status: 'committed',
        tracked_deeplink: untrusted,
      });
    });

    it('keeps a provider 5xx uncertain and never remints it', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      cache.get.mockResolvedValue('tok');
      mockedAxios.post.mockRejectedValueOnce(
        Object.assign(new Error('upstream unavailable'), {
          response: { status: 500, data: { status_code: 500 } },
        }),
      );
      const dto = {
        offer_id: 348,
        merchant_id: 7348,
        deeplink: 'https://merchant.example/provider-uncertain',
      } as never;

      await expect(
        service.createAffiliate(dto, user._id.toString()),
        // #1262: still rejects, but as a 502 with a stable code rather than a
        // raw axios Error the global filter would render as a 500 "Internal
        // server error". The upstream text must not reach the member.
      ).rejects.toMatchObject({
        status: 502,
        response: { code: 'PROVIDER_UNAVAILABLE' },
      });
      const uncertain = Array.from(reservationStore.values())[0];
      expect(uncertain.status).toBe('provider_started');
      uncertain.lease_expires_at = new Date(Date.now() - 1);

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).rejects.toMatchObject({ status: 503 });
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    });

    it('records Involve permanent 500 "Something went wrong" on /deeplink/generate as provider_rejected instead of fencing forever', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      cache.get.mockResolvedValue('tok');
      mockedAxios.post.mockRejectedValueOnce(
        Object.assign(new Error('Request failed with status code 500'), {
          response: {
            status: 500,
            data: {
              status: 'error',
              message: 'Something went wrong',
              data: [],
            },
          },
        }),
      );
      const dto = {
        offer_id: 349,
        merchant_id: 7349,
        deeplink: 'https://merchant.example/non-whitelisted-url',
      } as never;

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).rejects.toMatchObject({
        status: 502,
        response: { code: 'PROVIDER_REJECTED' },
      });
      const rejected = Array.from(reservationStore.values())[0];
      expect(rejected).toMatchObject({
        status: 'provider_rejected',
        failure_code: 'provider_rejected',
        provider_status_code: 500,
      });
    });

    it.each([408, 409])(
      'keeps an ambiguous provider %i fenced and never remints it',
      async (statusCode) => {
        const user = { _id: new Types.ObjectId() };
        userModel.exists.mockResolvedValue(user);
        deeplinkModel.findOne.mockResolvedValue(null);
        cache.get.mockResolvedValue('tok');
        mockedAxios.post.mockRejectedValueOnce(
          Object.assign(new Error(`ambiguous provider ${statusCode}`), {
            response: {
              status: statusCode,
              data: { status_code: statusCode },
            },
          }),
        );
        const dto = {
          offer_id: 350 + statusCode,
          merchant_id: 7350 + statusCode,
          deeplink: `https://merchant.example/provider-${statusCode}`,
        } as never;

        await expect(
          service.createAffiliate(dto, user._id.toString()),
          // #1262: an ambiguous 408/409 is still not reclaimable, but it now
          // leaves as a 502 with a stable code instead of a raw axios Error
          // rendered 500. The upstream text must not reach the member.
        ).rejects.toMatchObject({
          status: 502,
          response: { code: 'PROVIDER_UNAVAILABLE' },
        });
        const uncertain = Array.from(reservationStore.values())[0];
        expect(uncertain.status).toBe('provider_started');
        uncertain.lease_expires_at = new Date(Date.now() - 1);

        await expect(
          service.createAffiliate(dto, user._id.toString()),
        ).rejects.toMatchObject({ status: 503 });
        expect(mockedAxios.post).toHaveBeenCalledTimes(1);
      },
    );

    it('does not let a stale owner mark a replacement reservation as pre-mint failed', async () => {
      const userId = new Types.ObjectId().toString();
      const dto = {
        offer_id: 346,
        merchant_id: 7346,
        deeplink: 'https://merchant.example/new-owner',
      } as never;
      const identity = (service as any).destinationIdentity(dto, userId);
      const reservation = storedMintReservation(
        identity,
        'current-owner',
        'current-attempt',
      );
      reservationStore.set(reservation._id, reservation);

      await expect(
        (service as any).markPreMintFailed(
          identity,
          'stale-owner',
          'stale-attempt',
        ),
      ).resolves.toBe(false);
      expect(reservationStore.get(reservation._id)).toMatchObject({
        status: 'reserved',
        owner_token: 'current-owner',
        attempt_token: 'current-attempt',
      });
    });

    it('keeps provider_started uncertain when the 401 refresh fails and never remints', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      cache.get.mockResolvedValue('stale-token');
      const unauthorized = Object.assign(new Error('unauthorized'), {
        response: { data: { status_code: 401 } },
      });
      mockedAxios.post
        .mockRejectedValueOnce(unauthorized)
        .mockRejectedValueOnce(
          Object.assign(new Error('refresh rejected'), {
            response: { status: 401, data: { status_code: 401 } },
          }),
        );
      const dto = {
        offer_id: 347,
        merchant_id: 7347,
        deeplink: 'https://merchant.example/uncertain-401',
      } as never;

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).rejects.toMatchObject({ status: 502 });
      const uncertain = Array.from(reservationStore.values())[0];
      expect(uncertain).toMatchObject({ status: 'provider_started' });
      expect(uncertain).not.toHaveProperty('expires_at');
      uncertain.lease_expires_at = new Date(Date.now() - 1);
      mockedAxios.post.mockClear();

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).rejects.toMatchObject({ status: 503 });
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('createAffiliate > given Involve 422 program unavailable > then reclaims and remints instead of permanent 503 (#1232)', async () => {
      // Production Lazada CPS (offer 116955730846111): Involve returns
      // HTTP 422 "Program is not available in Involve Asia". Before this fix
      // that left a durable provider_started fence (no expires_at) so every
      // later Shop Now for that user×offer hard-503'd forever — PostHog
      // affiliate_mint_fallback:server_error on app.gogocash.co/shop/….
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      deeplinkModel.collection.indexes.mockResolvedValue([destinationIndex()]);
      cache.get.mockResolvedValue('provider-token');
      const programUnavailable = Object.assign(
        new Error('Request failed with status code 422'),
        {
          response: {
            status: 422,
            data: {
              status: 'error',
              message: 'Program is not available in Involve Asia',
            },
          },
        },
      );
      mockedAxios.post.mockRejectedValueOnce(programUnavailable);
      const dto = {
        offer_id: 116955730846111,
        merchant_id: 116955730846111,
        deeplink: 'https://merchant.example/lazada-program-unavailable',
      } as never;

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).rejects.toMatchObject({ status: 422 });

      const failed = Array.from(reservationStore.values())[0];
      expect(failed).toMatchObject({
        status: 'provider_rejected',
        failure_code: 'provider_program_unavailable',
        provider_status_code: 422,
      });
      expect(failed.expires_at).toBeInstanceOf(Date);
      // Definitive rejection is retryable, but a short cooldown prevents every
      // member tap from immediately hammering the unavailable provider.
      expect(failed.provider_started_at).toBeInstanceOf(Date);

      mockedAxios.post.mockClear();
      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).rejects.toMatchObject({ status: 422 });
      expect(mockedAxios.post).not.toHaveBeenCalled();

      failed.lease_expires_at = new Date(Date.now() - 1);
      mockedAxios.post.mockResolvedValueOnce({
        data: {
          data: { tracking_link: 'https://track.example/lazada-recovered' },
        },
      });
      deeplinkModel.create.mockResolvedValue({ _id: 'lazada-recovered-cache' });

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).resolves.toEqual({ _id: 'lazada-recovered-cache' });
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
      expect(Array.from(reservationStore.values())[0]).toMatchObject({
        status: 'committed',
        tracked_deeplink: 'https://track.example/lazada-recovered',
      });
    });

    it('createAffiliate > given Involve 429 provider cap > then surfaces PROVIDER_RATE_LIMITED and reclaims instead of a permanent fence (#1243)', async () => {
      // A provider 429 refuses the request before minting, so it carries the
      // same established no-mint meaning as 400/404/422 and must be reclaimable
      // — otherwise the reservation stays provider_started forever and every
      // later Shop Now for that user×offer hard-503s, the exact stuck state
      // #1232/2b6bf6a6 fixed for the other definitive 4xx codes.
      //
      // It must also reach the client AS a 429 carrying PROVIDER_RATE_LIMITED:
      // our own RateLimitGuard returns RATE_LIMITED on the same status, and the
      // app splits its error-tracking fingerprint on that code. Collapsing them
      // made a provider outage indistinguishable from self-inflicted throttling.
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      deeplinkModel.collection.indexes.mockResolvedValue([destinationIndex()]);
      cache.get.mockResolvedValue('provider-token');
      const providerCapped = Object.assign(
        new Error('Request failed with status code 429'),
        {
          response: {
            status: 429,
            data: { status: 'error', message: 'Too many requests' },
          },
        },
      );
      mockedAxios.post.mockRejectedValueOnce(providerCapped);
      const dto = {
        offer_id: 116955730846222,
        merchant_id: 116955730846222,
        deeplink: 'https://merchant.example/provider-capped',
      } as never;

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).rejects.toMatchObject({
        status: 429,
        response: { code: 'PROVIDER_RATE_LIMITED' },
      });

      const capped = Array.from(reservationStore.values())[0];
      expect(capped).toMatchObject({
        status: 'provider_rejected',
        failure_code: 'provider_rate_limited',
        provider_status_code: 429,
      });

      // Bounded cooldown: a capped provider must not be hammered by every tap.
      // The replay is deliberately NOT another 429 — every fenced definitive
      // rejection replays as the shared 422 GOGOSENSE_DEEPLINK_UNAVAILABLE and
      // carries the original status as `upstreamStatusCode`, so the provider
      // cap stays attributable without inventing a second 429 contract.
      mockedAxios.post.mockClear();
      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).rejects.toMatchObject({
        status: 422,
        response: { upstreamStatusCode: 429 },
      });
      expect(mockedAxios.post).not.toHaveBeenCalled();

      // Once the cooldown lapses the member recovers without an operator.
      capped.lease_expires_at = new Date(Date.now() - 1);
      mockedAxios.post.mockResolvedValueOnce({
        data: {
          data: { tracking_link: 'https://track.example/cap-recovered' },
        },
      });
      deeplinkModel.create.mockResolvedValue({ _id: 'cap-recovered-cache' });

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).resolves.toEqual({ _id: 'cap-recovered-cache' });
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    });

    it('createAffiliate > given the provider times out mid-mint > surfaces 502 PROVIDER_UNAVAILABLE and keeps the attempt fenced (#1262)', async () => {
      // A timeout / 5xx / network drop after markProviderStarted is NOT a
      // definitive rejection — the provider may have minted — so the
      // reservation must stay provider_started and never auto-remint.
      //
      // But the raw axios error was rethrown unwrapped, and the global filter
      // renders a non-HttpException as HTTP 500 "Internal server error". An
      // upstream outage therefore reached the client as an internal fault and
      // reached error tracking as affiliate_mint_fallback:server_error:500,
      // indistinguishable from a genuine bug in our own code. Map it to the
      // same 502-with-stable-code shape the pre-mint auth failure already uses,
      // without changing the fence.
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      deeplinkModel.collection.indexes.mockResolvedValue([destinationIndex()]);
      cache.get.mockResolvedValue('provider-token');
      const timedOut = Object.assign(new Error('timeout of 10000ms exceeded'), {
        code: 'ECONNABORTED',
      });
      mockedAxios.post.mockRejectedValueOnce(timedOut);
      const dto = {
        offer_id: 116955730846333,
        merchant_id: 116955730846333,
        deeplink: 'https://merchant.example/provider-timeout',
      } as never;

      const caught = await service
        .createAffiliate(dto, user._id.toString())
        .then(() => null)
        .catch((error: unknown) => error);

      expect((caught as HttpException).getStatus()).toBe(502);
      expect((caught as HttpException).getResponse()).toMatchObject({
        code: 'PROVIDER_UNAVAILABLE',
      });
      // The upstream text must never ride out to the member.
      expect(
        JSON.stringify((caught as HttpException).getResponse()),
      ).not.toContain('timeout of 10000ms');

      // The fence is the load-bearing part: an uncertain attempt must not be
      // reclaimable, or a retry could double-spend the /deeplink/generate cap.
      expect(Array.from(reservationStore.values())[0]).toMatchObject({
        status: 'provider_started',
      });
    });

    it('keeps both provider requests fenced as provider_started across one 401 refresh', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      cache.get.mockResolvedValue('stale-token');
      deeplinkModel.create.mockResolvedValue({ _id: 'refreshed-cache' });
      const providerStates: string[] = [];
      let providerCalls = 0;
      mockedAxios.post.mockImplementation(async (url) => {
        if (String(url).endsWith('/authenticate')) {
          return { data: { data: { token: 'fresh-token' } } } as never;
        }
        providerCalls += 1;
        providerStates.push(Array.from(reservationStore.values())[0]?.status);
        if (providerCalls === 1) {
          throw Object.assign(new Error('unauthorized'), {
            response: { data: { status_code: 401 } },
          });
        }
        return {
          data: { data: { tracking_link: 'https://track.example/refreshed' } },
        } as never;
      });

      await expect(
        service.createAffiliate(
          {
            offer_id: 348,
            merchant_id: 7348,
            deeplink: 'https://merchant.example/refreshed?coupon=A%20B',
          } as never,
          user._id.toString(),
        ),
      ).resolves.toEqual({ _id: 'refreshed-cache' });

      expect(providerCalls).toBe(2);
      expect(providerStates).toEqual(['provider_started', 'provider_started']);
      expect(mockedAxios.post).toHaveBeenCalledTimes(3);
      const committed = Array.from(reservationStore.values())[0];
      expect(committed.status).toBe('committed');
      expect(committed.expires_at).toBeInstanceOf(Date);
    });

    it('reconciles a provider_succeeded reservation from an exact cache hit after the post-cache commit write failed', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.collection.indexes.mockResolvedValue([destinationIndex()]);
      cache.get.mockResolvedValue('provider-token');
      const dto = {
        offer_id: 349,
        merchant_id: 7349,
        deeplink: 'https://merchant.example/reconcile?coupon=EXACT',
      } as never;
      let durableCache: Record<string, unknown> | null = null;
      deeplinkModel.findOne.mockImplementation(
        async (filter: Record<string, unknown>) =>
          durableCache && typeof filter.destination_hash === 'string'
            ? durableCache
            : null,
      );
      deeplinkModel.create.mockImplementation(async (row) => {
        durableCache = { _id: 'durable-cache', ...row };
        return durableCache;
      });
      deeplinkModel.findOneAndUpdate.mockImplementation(
        async () => durableCache,
      );
      mockedAxios.post.mockResolvedValue({
        data: { data: { tracking_link: 'https://track.example/reconcile' } },
      });
      const updateReservation =
        reservationCollection.updateOne.getMockImplementation()!;
      let failPostCacheCommit = true;
      reservationCollection.updateOne.mockImplementation(
        async (filter: Record<string, any>, update: Record<string, any>) => {
          if (failPostCacheCommit && filter.status?.$in) {
            failPostCacheCommit = false;
            throw new Error('one-time commit write failure');
          }
          return updateReservation(filter, update);
        },
      );

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).resolves.toMatchObject({ _id: 'durable-cache' });
      const reservation = Array.from(reservationStore.values())[0];
      expect(reservation.status).toBe('provider_succeeded');
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
      mockedAxios.post.mockClear();

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).resolves.toMatchObject({ _id: 'durable-cache' });
      expect(mockedAxios.post).not.toHaveBeenCalled();
      expect(reservation).toMatchObject({
        status: 'committed',
        tracked_deeplink: 'https://track.example/reconcile',
      });
      expect(reservation.committed_at).toBeInstanceOf(Date);
      expect(reservation.expires_at).toBeInstanceOf(Date);
    });

    it('never reconciles a provider_succeeded reservation whose tracked link differs from the exact cache', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.collection.indexes.mockResolvedValue([destinationIndex()]);
      const dto = {
        offer_id: 350,
        merchant_id: 7350,
        deeplink: 'https://merchant.example/reconcile-mismatch',
      } as never;
      const identity = (service as any).destinationIdentity(
        dto,
        user._id.toString(),
      );
      const reservation = storedMintReservation(identity, 'owner', 'attempt');
      reservation.status = 'provider_succeeded';
      reservation.tracked_deeplink = 'https://track.example/reservation';
      reservation.provider_succeeded_at = new Date();
      delete reservation.expires_at;
      reservationStore.set(reservation._id, reservation);
      const cached = {
        _id: 'cache',
        source: 'involve',
        destination_url: identity.destination_url,
        destination_hash: identity.destination_hash,
        deeplink: 'https://track.example/different-cache',
      };
      deeplinkModel.findOne.mockResolvedValue(cached);
      deeplinkModel.findOneAndUpdate.mockResolvedValue(cached);

      // #6465 Part 6: the touched row comes through InvolveClickWritePort,
      // which hands out a plain copy of it.
      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).resolves.toStrictEqual(cached);
      expect(mockedAxios.post).not.toHaveBeenCalled();
      expect(reservation.status).toBe('provider_succeeded');
      expect(reservation).not.toHaveProperty('committed_at');
      expect(reservation).not.toHaveProperty('expires_at');
    });

    it('never reconciles an exact cache row after the destination identity index is dropped', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      const dto = {
        offer_id: 352,
        merchant_id: 7352,
        deeplink: 'https://merchant.example/reconcile-no-index',
      } as never;
      const identity = (service as any).destinationIdentity(
        dto,
        user._id.toString(),
      );
      const reservation = storedMintReservation(identity, 'owner', 'attempt');
      reservation.status = 'provider_succeeded';
      reservation.tracked_deeplink = 'https://track.example/no-index';
      reservation.provider_succeeded_at = new Date();
      delete reservation.expires_at;
      reservationStore.set(reservation._id, reservation);
      const cached = {
        _id: 'cache',
        source: 'involve',
        destination_url: identity.destination_url,
        destination_hash: identity.destination_hash,
        deeplink: reservation.tracked_deeplink,
      };
      deeplinkModel.findOne.mockResolvedValue(cached);
      deeplinkModel.findOneAndUpdate.mockResolvedValue(cached);
      deeplinkModel.collection.indexes.mockResolvedValue([]);
      const warn = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);

      // #6465 Part 5b: the port hands out a plain copy of the row.
      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).resolves.toStrictEqual(cached);

      expect(reservation.status).toBe('provider_succeeded');
      expect(reservationCollection.updateOne).not.toHaveBeenCalled();
      expect(deeplinkModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mockedAxios.post).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('exact destination index is unavailable'),
      );
    });

    it('logs and retries a cache reconciliation write failure without breaking either valid cache response', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.collection.indexes.mockResolvedValue([destinationIndex()]);
      const dto = {
        offer_id: 351,
        merchant_id: 7351,
        deeplink: 'https://merchant.example/reconcile-retry',
      } as never;
      const identity = (service as any).destinationIdentity(
        dto,
        user._id.toString(),
      );
      const reservation = storedMintReservation(identity, 'owner', 'attempt');
      reservation.status = 'provider_succeeded';
      reservation.tracked_deeplink = 'https://track.example/retry';
      reservation.provider_succeeded_at = new Date();
      delete reservation.expires_at;
      reservationStore.set(reservation._id, reservation);
      const cached = {
        _id: 'cache',
        source: 'involve',
        destination_url: identity.destination_url,
        destination_hash: identity.destination_hash,
        deeplink: reservation.tracked_deeplink,
      };
      deeplinkModel.findOne.mockResolvedValue(cached);
      deeplinkModel.findOneAndUpdate.mockResolvedValue(cached);
      const updateReservation =
        reservationCollection.updateOne.getMockImplementation()!;
      reservationCollection.updateOne
        .mockRejectedValueOnce(new Error('transient reconciliation failure'))
        .mockImplementation(updateReservation);
      const warn = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);

      // #6465 Part 6: the touched row comes through InvolveClickWritePort,
      // which hands out a plain copy of it.
      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).resolves.toStrictEqual(cached);
      expect(reservation.status).toBe('provider_succeeded');
      expect(warn).toHaveBeenCalledTimes(1);

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).resolves.toStrictEqual(cached);
      expect(reservation.status).toBe('committed');
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('never remints an expired provider-started reservation with no durable result', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      const dto = {
        offer_id: 341,
        merchant_id: 7341,
        deeplink: 'https://merchant.example/uncertain',
      } as never;
      const identity = (service as any).destinationIdentity(
        dto,
        user._id.toString(),
      );
      const uncertain = storedMintReservation(
        identity,
        'lost-owner',
        'lost-attempt',
        new Date(Date.now() - 180_000),
      );
      uncertain.status = 'provider_started';
      uncertain.provider_started_at = new Date(Date.now() - 180_000);
      reservationStore.set(uncertain._id, uncertain);

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).rejects.toMatchObject({ status: 503 });
      expect(mockedAxios.post).not.toHaveBeenCalled();
      expect(deeplinkModel.create).not.toHaveBeenCalled();
    });

    it('thaws a stuck provider-started fence once the cache proves no link was minted (#2161)', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      deeplinkModel.collection.indexes.mockResolvedValue([destinationIndex()]);
      cache.get.mockResolvedValue('tok');
      mockedAxios.post.mockResolvedValue({
        data: { data: { tracking_link: 'https://track.example/thawed' } },
      });
      deeplinkModel.create.mockResolvedValue({ _id: 'dl-thawed' });
      const dto = {
        offer_id: 341,
        merchant_id: 7341,
        deeplink: 'https://merchant.example/uncertain',
      } as never;
      const identity = (service as any).destinationIdentity(
        dto,
        user._id.toString(),
      );
      const startedAt = Date.now() - STUCK_RESERVATION_GRACE_MS - 180_000;
      const uncertain = storedMintReservation(
        identity,
        'lost-owner',
        'lost-attempt',
        new Date(startedAt),
      );
      uncertain.status = 'provider_started';
      uncertain.provider_started_at = new Date(startedAt);
      delete uncertain.expires_at;
      reservationStore.set(uncertain._id, uncertain);

      const result = await service.createAffiliate(dto, user._id.toString());

      expect(result).toEqual({ _id: 'dl-thawed' });
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
      expect(deeplinkModel.create).toHaveBeenCalledTimes(1);
      expect(reservationStore.get(uncertain._id).status).toBe('committed');
    });

    it('a thawed fence does not mint a second tracking link for the same identity (#2161)', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.collection.indexes.mockResolvedValue([destinationIndex()]);
      cache.get.mockResolvedValue('tok');
      const cached = {
        _id: 'dl-existing',
        deeplink: 'https://track.example/already-minted',
        destination_url: 'https://merchant.example/uncertain',
        source: 'involve',
      };
      deeplinkModel.findOne.mockResolvedValue(cached);
      deeplinkModel.findOneAndUpdate.mockResolvedValue(cached);
      const dto = {
        offer_id: 341,
        merchant_id: 7341,
        deeplink: 'https://merchant.example/uncertain',
      } as never;
      const identity = (service as any).destinationIdentity(
        dto,
        user._id.toString(),
      );
      const startedAt = Date.now() - STUCK_RESERVATION_GRACE_MS - 180_000;
      const uncertain = storedMintReservation(
        identity,
        'lost-owner',
        'lost-attempt',
        new Date(startedAt),
      );
      uncertain.status = 'provider_started';
      uncertain.provider_started_at = new Date(startedAt);
      delete uncertain.expires_at;
      reservationStore.set(uncertain._id, uncertain);

      const result = await service.createAffiliate(dto, user._id.toString());

      expect(result).toEqual(cached);
      expect(mockedAxios.post).not.toHaveBeenCalled();
      expect(deeplinkModel.create).not.toHaveBeenCalled();
    });

    it('keeps a stuck fence when the reservation already holds a tracked deeplink (#2161)', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      deeplinkModel.collection.indexes.mockResolvedValue([destinationIndex()]);
      const dto = {
        offer_id: 341,
        merchant_id: 7341,
        deeplink: 'https://merchant.example/uncertain',
      } as never;
      const identity = (service as any).destinationIdentity(
        dto,
        user._id.toString(),
      );
      const startedAt = Date.now() - STUCK_RESERVATION_GRACE_MS - 180_000;
      const uncertain = storedMintReservation(
        identity,
        'lost-owner',
        'lost-attempt',
        new Date(startedAt),
      );
      uncertain.status = 'provider_started';
      uncertain.provider_started_at = new Date(startedAt);
      uncertain.tracked_deeplink = 'https://track.example/uncommitted';
      delete uncertain.expires_at;
      reservationStore.set(uncertain._id, uncertain);

      await expect(
        service.createAffiliate(dto, user._id.toString()),
      ).rejects.toMatchObject({ status: 503 });
      expect(mockedAxios.post).not.toHaveBeenCalled();
      expect(reservationStore.get(uncertain._id).status).toBe(
        'provider_started',
      );
    });

    it('a stale owner/attempt token cannot durably record or commit its provider result', async () => {
      const userId = new Types.ObjectId().toString();
      const dto = {
        offer_id: 342,
        merchant_id: 7342,
        deeplink: 'https://merchant.example/fenced',
      } as never;
      const identity = (service as any).destinationIdentity(dto, userId);
      const reservation = storedMintReservation(
        identity,
        'new-owner',
        'new-attempt',
      );
      reservation.status = 'provider_started';
      reservation.provider_started_at = new Date();
      reservationStore.set(reservation._id, reservation);

      await expect(
        (service as any).persistProviderResult(
          identity,
          'stale-owner',
          'stale-attempt',
          'https://track.example/stale',
        ),
      ).rejects.toMatchObject({ status: 503 });
      expect(reservationStore.get(reservation._id)).not.toHaveProperty(
        'tracked_deeplink',
      );

      reservation.status = 'provider_succeeded';
      reservation.tracked_deeplink = 'https://track.example/current';
      // The row the port answers: the member's id as hex, so the identity
      // check passes and the call reaches the fence it is named for.
      const staleResult = {
        ...reservation,
        user_id: identity.user_id.toHexString(),
        owner_token: 'stale-owner',
        attempt_token: 'stale-attempt',
      };
      await expect(
        (service as any).finalizePersistedProviderResult(
          dto,
          userId,
          identity,
          staleResult,
          {
            ownerToken: 'stale-owner',
            attemptToken: 'stale-attempt',
          },
        ),
      ).rejects.toMatchObject({
        status: 503,
        message: 'Affiliate provider result completion fence was lost',
      });
      expect(deeplinkModel.create).not.toHaveBeenCalled();
    });

    it.each(['provider_succeeded', 'committed'] as const)(
      'replays a durable %s provider result without another provider call',
      async (status) => {
        const user = { _id: new Types.ObjectId() };
        userModel.exists.mockResolvedValue(user);
        deeplinkModel.findOne.mockResolvedValue(null);
        deeplinkModel.create.mockResolvedValue({ _id: 'completed-cache' });
        const dto = {
          offer_id: 343,
          merchant_id: 7343,
          deeplink: 'https://merchant.example/durable',
        } as never;
        const identity = (service as any).destinationIdentity(
          dto,
          user._id.toString(),
        );
        const reservation = storedMintReservation(identity, 'owner', 'attempt');
        reservation.status = status;
        reservation.tracked_deeplink = 'https://track.example/durable';
        reservation.provider_succeeded_at = new Date();
        reservationStore.set(reservation._id, reservation);

        await expect(
          service.createAffiliate(dto, user._id.toString()),
        ).resolves.toEqual({ _id: 'completed-cache' });
        expect(mockedAxios.post).not.toHaveBeenCalled();
        expect(deeplinkModel.create).toHaveBeenCalledTimes(1);
        expect(reservationStore.get(reservation._id).status).toBe('committed');
      },
    );

    describe('affiliate mint reservation diagnostics (#1559)', () => {
      const expectForbiddenFieldsAbsent = (
        diagnostic: string,
        forbiddenValues: string[],
      ) => {
        for (const forbidden of forbiddenValues) {
          expect(diagnostic).not.toContain(forbidden);
        }
      };

      it('logs an uncertain provider failure without provider or reservation identity data', async () => {
        const user = { _id: new Types.ObjectId() };
        userModel.exists.mockResolvedValue(user);
        deeplinkModel.findOne.mockResolvedValue(null);
        cache.get.mockResolvedValue('provider-token');
        const providerMessage = 'private provider outage detail';
        mockedAxios.post.mockRejectedValueOnce(
          Object.assign(new Error(providerMessage), {
            response: { status: 500, data: { status_code: 500 } },
          }),
        );
        const requestedDeeplink =
          'https://merchant.example/diagnostic-provider-call';
        const dto = {
          offer_id: 871,
          merchant_id: 7871,
          deeplink: requestedDeeplink,
        } as never;
        const warn = jest
          .spyOn((service as any).logger, 'warn')
          .mockImplementation(() => undefined);
        const providerCallLog = jest
          .spyOn((service as any).logger, 'log')
          .mockImplementation(() => undefined);

        await expect(
          service.createAffiliate(dto, user._id.toString()),
        ).rejects.toMatchObject({ status: 502 });

        const reservation = Array.from(reservationStore.values())[0];
        const diagnostic =
          `affiliate_mint_reservation_diagnostic ` +
          `reservation_id=${reservation._id} ` +
          `stage=provider_call_uncertain status=provider_started ` +
          `error_class=provider_http_error status_code=500`;
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(diagnostic);
        expect(providerCallLog).toHaveBeenCalledTimes(1);
        expect(providerCallLog).toHaveBeenCalledWith(
          expect.stringMatching(
            /^affiliate_deeplink_provider_call outcome=uncertain_failure duration_ms=\d+ status_code=500$/,
          ),
        );
        expectForbiddenFieldsAbsent(JSON.stringify(warn.mock.calls), [
          user._id.toString(),
          requestedDeeplink,
          reservation.owner_token,
          reservation.attempt_token,
          providerMessage,
        ]);
        expectForbiddenFieldsAbsent(
          JSON.stringify(providerCallLog.mock.calls),
          [
            user._id.toString(),
            requestedDeeplink,
            reservation.owner_token,
            reservation.attempt_token,
            providerMessage,
          ],
        );
      });

      it.each([
        ['write failure', 'reservation_write_error'],
        ['CAS miss', 'reservation_cas_miss'],
      ])(
        'logs a provider-rejection persist %s while preserving the uncertain fence',
        async (failureMode, errorClass) => {
          const user = { _id: new Types.ObjectId() };
          userModel.exists.mockResolvedValue(user);
          deeplinkModel.findOne.mockResolvedValue(null);
          cache.get.mockResolvedValue('provider-token');
          const providerMessage = 'private definitive provider detail';
          mockedAxios.post.mockRejectedValueOnce(
            Object.assign(new Error(providerMessage), {
              response: { status: 422, data: { status_code: 422 } },
            }),
          );
          const requestedDeeplink =
            'https://merchant.example/diagnostic-rejection-persist';
          const dto = {
            offer_id: 877,
            merchant_id: 7877,
            deeplink: requestedDeeplink,
          } as never;
          const updateReservation =
            reservationCollection.updateOne.getMockImplementation()!;
          const databaseMessage = 'private rejection write failure detail';
          reservationCollection.updateOne.mockImplementation(
            async (
              filter: Record<string, any>,
              update: Record<string, any>,
            ) => {
              if (filter.status === 'provider_started') {
                if (failureMode === 'write failure') {
                  throw new Error(databaseMessage);
                }
                return { matchedCount: 0 };
              }
              return updateReservation(filter, update);
            },
          );
          const errorLog = jest
            .spyOn((service as any).logger, 'error')
            .mockImplementation(() => undefined);

          await expect(
            service.createAffiliate(dto, user._id.toString()),
          ).rejects.toMatchObject({ status: 503 });

          const reservation = Array.from(reservationStore.values())[0];
          expect(reservation.status).toBe('provider_started');
          const diagnostic =
            `affiliate_mint_reservation_diagnostic ` +
            `reservation_id=${reservation._id} ` +
            `stage=provider_rejection_persist status=provider_started ` +
            `error_class=${errorClass} status_code=422`;
          expect(errorLog).toHaveBeenCalledTimes(1);
          expect(errorLog).toHaveBeenCalledWith(diagnostic);
          expectForbiddenFieldsAbsent(JSON.stringify(errorLog.mock.calls), [
            user._id.toString(),
            requestedDeeplink,
            reservation.owner_token,
            reservation.attempt_token,
            providerMessage,
            databaseMessage,
          ]);
        },
      );

      it('logs the terminal provider-result write failure after bounded retries', async () => {
        const userId = new Types.ObjectId().toString();
        const requestedDeeplink =
          'https://merchant.example/diagnostic-persist-write';
        const dto = {
          offer_id: 872,
          merchant_id: 7872,
          deeplink: requestedDeeplink,
        } as never;
        const identity = (service as any).destinationIdentity(dto, userId);
        const reservation = storedMintReservation(
          identity,
          'private-owner-token',
          'private-attempt-token',
        );
        reservation.status = 'provider_started';
        reservation.provider_started_at = new Date();
        reservationStore.set(reservation._id, reservation);
        const trackedDeeplink =
          'https://track.example/diagnostic-persist-write';
        const databaseMessage = 'private mongo write failure detail';
        reservationCollection.findOneAndUpdate.mockRejectedValue(
          new Error(databaseMessage),
        );
        const errorLog = jest
          .spyOn((service as any).logger, 'error')
          .mockImplementation(() => undefined);

        await expect(
          (service as any).persistProviderResult(
            identity,
            reservation.owner_token,
            reservation.attempt_token,
            trackedDeeplink,
          ),
        ).rejects.toMatchObject({ status: 503 });

        expect(reservationCollection.findOneAndUpdate).toHaveBeenCalledTimes(3);
        const diagnostic =
          `affiliate_mint_reservation_diagnostic ` +
          `reservation_id=${reservation._id} ` +
          `stage=provider_result_persist status=provider_started ` +
          `error_class=reservation_write_error`;
        expect(errorLog).toHaveBeenCalledTimes(1);
        expect(errorLog).toHaveBeenCalledWith(diagnostic);
        expectForbiddenFieldsAbsent(JSON.stringify(errorLog.mock.calls), [
          userId,
          requestedDeeplink,
          trackedDeeplink,
          reservation.owner_token,
          reservation.attempt_token,
          databaseMessage,
        ]);
      });

      it('logs a terminal provider-result CAS miss without retrying the provider', async () => {
        const userId = new Types.ObjectId().toString();
        const requestedDeeplink =
          'https://merchant.example/diagnostic-persist-cas';
        const dto = {
          offer_id: 873,
          merchant_id: 7873,
          deeplink: requestedDeeplink,
        } as never;
        const identity = (service as any).destinationIdentity(dto, userId);
        const reservation = storedMintReservation(
          identity,
          'current-private-owner',
          'current-private-attempt',
        );
        reservation.status = 'provider_started';
        reservation.provider_started_at = new Date();
        reservationStore.set(reservation._id, reservation);
        const trackedDeeplink = 'https://track.example/diagnostic-persist-cas';
        const errorLog = jest
          .spyOn((service as any).logger, 'error')
          .mockImplementation(() => undefined);

        await expect(
          (service as any).persistProviderResult(
            identity,
            'stale-private-owner',
            'stale-private-attempt',
            trackedDeeplink,
          ),
        ).rejects.toMatchObject({ status: 503 });

        expect(reservationCollection.findOneAndUpdate).toHaveBeenCalledTimes(1);
        const diagnostic =
          `affiliate_mint_reservation_diagnostic ` +
          `reservation_id=${reservation._id} ` +
          `stage=provider_result_persist status=provider_started ` +
          `error_class=reservation_cas_miss`;
        expect(errorLog).toHaveBeenCalledTimes(1);
        expect(errorLog).toHaveBeenCalledWith(diagnostic);
        expectForbiddenFieldsAbsent(JSON.stringify(errorLog.mock.calls), [
          userId,
          requestedDeeplink,
          trackedDeeplink,
          reservation.owner_token,
          reservation.attempt_token,
          'stale-private-owner',
          'stale-private-attempt',
        ]);
      });

      it('does not retry or mislabel a persisted reservation identity collision', async () => {
        const userId = new Types.ObjectId().toString();
        const dto = {
          offer_id: 878,
          merchant_id: 7878,
          deeplink: 'https://merchant.example/diagnostic-identity-collision',
        } as never;
        const identity = (service as any).destinationIdentity(dto, userId);
        const reservation = storedMintReservation(
          identity,
          'private-owner-token',
          'private-attempt-token',
        );
        reservation.status = 'provider_succeeded';
        reservation.tracked_deeplink =
          'https://track.example/diagnostic-identity-collision';
        reservation.merchant_id += 1;
        reservationCollection.findOneAndUpdate.mockResolvedValueOnce(
          reservation,
        );
        const errorLog = jest
          .spyOn((service as any).logger, 'error')
          .mockImplementation(() => undefined);

        await expect(
          (service as any).persistProviderResult(
            identity,
            'private-owner-token',
            'private-attempt-token',
            reservation.tracked_deeplink,
          ),
        ).rejects.toThrow('Affiliate mint reservation identity collision');

        expect(reservationCollection.findOneAndUpdate).toHaveBeenCalledTimes(1);
        expect(errorLog).not.toHaveBeenCalled();
      });

      it('logs the unavailable-result completion guard without the missing deeplink context', async () => {
        const userId = new Types.ObjectId().toString();
        const requestedDeeplink =
          'https://merchant.example/diagnostic-result-unavailable';
        const dto = {
          offer_id: 874,
          merchant_id: 7874,
          deeplink: requestedDeeplink,
        } as never;
        const identity = (service as any).destinationIdentity(dto, userId);
        const reservation = mintReservationRow(
          identity,
          'private-owner-token',
          'private-attempt-token',
        );
        reservation.status = 'provider_succeeded';
        const errorLog = jest
          .spyOn((service as any).logger, 'error')
          .mockImplementation(() => undefined);

        await expect(
          (service as any).finalizePersistedProviderResult(
            dto,
            userId,
            identity,
            reservation,
          ),
        ).rejects.toMatchObject({ status: 503 });

        const diagnostic =
          `affiliate_mint_reservation_diagnostic ` +
          `reservation_id=${reservation._id} ` +
          `stage=provider_result_unavailable status=provider_succeeded ` +
          `error_class=tracked_deeplink_missing`;
        expect(errorLog).toHaveBeenCalledTimes(1);
        expect(errorLog).toHaveBeenCalledWith(diagnostic);
        expectForbiddenFieldsAbsent(JSON.stringify(errorLog.mock.calls), [
          userId,
          requestedDeeplink,
          reservation.owner_token,
          reservation.attempt_token,
        ]);
      });

      it('logs the lost completion fence without the persisted provider result', async () => {
        const userId = new Types.ObjectId().toString();
        const requestedDeeplink =
          'https://merchant.example/diagnostic-fence-lost';
        const dto = {
          offer_id: 875,
          merchant_id: 7875,
          deeplink: requestedDeeplink,
        } as never;
        const identity = (service as any).destinationIdentity(dto, userId);
        const reservation = mintReservationRow(
          identity,
          'private-owner-token',
          'private-attempt-token',
        );
        reservation.status = 'provider_succeeded';
        reservation.tracked_deeplink =
          'https://track.example/diagnostic-fence-lost';
        const errorLog = jest
          .spyOn((service as any).logger, 'error')
          .mockImplementation(() => undefined);

        await expect(
          (service as any).finalizePersistedProviderResult(
            dto,
            userId,
            identity,
            reservation,
          ),
        ).rejects.toMatchObject({ status: 503 });

        const diagnostic =
          `affiliate_mint_reservation_diagnostic ` +
          `reservation_id=${reservation._id} ` +
          `stage=completion_fence_lost status=provider_succeeded ` +
          `error_class=completion_fence_missing`;
        expect(errorLog).toHaveBeenCalledTimes(1);
        expect(errorLog).toHaveBeenCalledWith(diagnostic);
        expectForbiddenFieldsAbsent(JSON.stringify(errorLog.mock.calls), [
          userId,
          requestedDeeplink,
          reservation.tracked_deeplink,
          reservation.owner_token,
          reservation.attempt_token,
        ]);
      });

      it.each([
        ['write failure', 'reservation_write_error'],
        ['CAS miss', 'reservation_cas_miss'],
      ])(
        'logs a swallowed reservation-commit %s',
        async (failureMode, errorClass) => {
          const userId = new Types.ObjectId().toString();
          const requestedDeeplink =
            'https://merchant.example/diagnostic-commit';
          const dto = {
            offer_id: 876,
            merchant_id: 7876,
            deeplink: requestedDeeplink,
          } as never;
          const identity = (service as any).destinationIdentity(dto, userId);
          const reservation = storedMintReservation(
            identity,
            'private-owner-token',
            'private-attempt-token',
          );
          reservation.status = 'provider_succeeded';
          reservation.tracked_deeplink =
            'https://track.example/diagnostic-commit';
          reservationStore.set(reservation._id, reservation);
          const databaseMessage = 'private commit write failure detail';
          if (failureMode === 'write failure') {
            reservationCollection.updateOne.mockRejectedValueOnce(
              new Error(databaseMessage),
            );
          } else {
            reservationCollection.updateOne.mockResolvedValueOnce({
              matchedCount: 0,
            });
          }
          const errorLog = jest
            .spyOn((service as any).logger, 'error')
            .mockImplementation(() => undefined);

          await expect(
            (service as any).markReservationCommitted(
              identity,
              reservation.tracked_deeplink,
              reservation.status,
            ),
          ).resolves.toBeUndefined();

          const diagnostic =
            `affiliate_mint_reservation_diagnostic ` +
            `reservation_id=${reservation._id} ` +
            `stage=reservation_commit status=provider_succeeded ` +
            `error_class=${errorClass}`;
          expect(errorLog).toHaveBeenCalledTimes(1);
          expect(errorLog).toHaveBeenCalledWith(diagnostic);
          expectForbiddenFieldsAbsent(JSON.stringify(errorLog.mock.calls), [
            userId,
            requestedDeeplink,
            reservation.tracked_deeplink,
            reservation.owner_token,
            reservation.attempt_token,
            databaseMessage,
          ]);
        },
      );
    });
  });

  describe('createAffiliateAi', () => {
    it('createAffiliateAi > given an unknown email > then throws User not found', async () => {
      userModel.findOne.mockResolvedValue(null);

      await expect(
        service.createAffiliateAi(
          { offer_id: 1, merchant_id: 2, email: 'nobody@x.co' } as never,
          'nobody@x.co',
        ),
      ).rejects.toMatchObject({
        message: 'User not found',
        response: { statusCode: 404 },
      });
    });

    it('createAffiliateAi > given an existing deeplink > then returns it without calling Involve', async () => {
      userModel.findOne.mockResolvedValue({ _id: new Types.ObjectId() });
      const existing = {
        deeplink: 'https://existing-ai.example/tracked',
        destination_url: '',
        source: 'involve',
      };
      deeplinkModel.findOne.mockResolvedValue(existing);

      const result = await service.createAffiliateAi(
        { offer_id: 3, merchant_id: 4, email: 'a@x.co' } as never,
        'a@x.co',
      );

      // #6465 Part 5b: the port hands out a plain copy of the row.
      expect(result).toStrictEqual(existing);
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('createAffiliateAi > given an existing link for a programme the partner forbids cashback on (#3118) > then refuses it without calling Involve', async () => {
      userModel.findOne.mockResolvedValue({ _id: new Types.ObjectId() });
      const existing = {
        deeplink: 'https://existing-ai.example/tracked',
        destination_url: '',
        source: 'involve',
      };
      deeplinkModel.findOne.mockResolvedValue(existing);
      offerModel.exists.mockImplementation(
        programmeRows([
          { source: 'involve', offer_id: 3, cashback_allowed: false },
        ]),
      );

      await expect(
        service.createAffiliateAi(
          { offer_id: 3, merchant_id: 4, email: 'a@x.co' } as never,
          'a@x.co',
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({ code: 'CASHBACK_NOT_ALLOWED' }),
      });
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });
  });

  describe('createDeeplinkInvolve', () => {
    // When no token is cached, the service must authenticate first, then call
    // the deeplink endpoint with a Bearer token and the user-scoped aff_sub.
    it('createDeeplinkInvolve > given no cached token > then signs in then posts with Bearer auth and aff_sub', async () => {
      const providerCallLog = jest
        .spyOn((service as any).logger, 'log')
        .mockImplementation(() => undefined);
      cache.get
        .mockResolvedValueOnce(undefined) // first read: empty
        .mockResolvedValueOnce('fresh-tok'); // after signIn
      mockedAxios.post
        .mockResolvedValueOnce({ data: { data: { token: 'fresh-tok' } } }) // authenticate
        .mockResolvedValueOnce({
          data: { data: { tracking_link: 'https://track.example' } },
        }); // deeplink

      const result = await service.createDeeplinkInvolve({
        offer_id: 5,
        merchant_id: 6,
        deeplink: '',
        user_id: 'u-123',
      } as never);

      expect(result).toEqual({
        data: { tracking_link: 'https://track.example/' },
      });
      const deeplinkCall = mockedAxios.post.mock.calls[1];
      expect(deeplinkCall[0]).toBe(
        'https://api.involve.asia/api/deeplink/generate',
      );
      expect(deeplinkCall[1]).toEqual({
        offer_id: 5,
        merchant_id: 6,
        url: '',
        deeplink: '',
        aff_sub: 'user_id:u-123',
      });
      expect(deeplinkCall[2]).toEqual({
        headers: { Authorization: 'Bearer fresh-tok' },
        timeout: 20_000,
      });
      expect(providerCallLog).toHaveBeenCalledTimes(1);
      expect(providerCallLog).toHaveBeenCalledWith(
        expect.stringMatching(
          /^affiliate_deeplink_provider_call outcome=success duration_ms=\d+ status_code=200$/,
        ),
      );
      expect(JSON.stringify(providerCallLog.mock.calls)).not.toContain('u-123');
    });

    it('createDeeplinkInvolve > passes the exact canonical coupon destination to the provider payload', async () => {
      cache.get.mockResolvedValue('tok');
      mockedAxios.post.mockResolvedValue({
        data: { data: { tracking_link: 'https://track.example/exact' } },
      });

      await service.createDeeplinkInvolve({
        offer_id: 5,
        merchant_id: 6,
        deeplink: 'https://merchant.example/exact?coupon=339',
        user_id: 'u-123',
      } as never);

      expect(mockedAxios.post).toHaveBeenCalledWith(
        'https://api.involve.asia/api/deeplink/generate',
        {
          offer_id: 5,
          merchant_id: 6,
          url: 'https://merchant.example/exact?coupon=339',
          deeplink: 'https://merchant.example/exact?coupon=339',
          aff_sub: 'user_id:u-123',
        },
        { headers: { Authorization: 'Bearer tok' }, timeout: 20_000 },
      );
    });

    it('createDeeplinkInvolve > forwards optional aff_sub2..aff_sub5 when provided', async () => {
      cache.get.mockResolvedValue('tok');
      mockedAxios.post.mockResolvedValue({
        data: { data: { tracking_link: 'https://track.example/subids' } },
      });

      await service.createDeeplinkInvolve({
        offer_id: 5,
        merchant_id: 6,
        deeplink: 'https://merchant.example/item',
        user_id: 'u-123',
        aff_sub2: 'click-99',
        aff_sub3: 'sponsor-mission-1',
      });

      expect(mockedAxios.post).toHaveBeenCalledWith(
        'https://api.involve.asia/api/deeplink/generate',
        {
          offer_id: 5,
          merchant_id: 6,
          url: 'https://merchant.example/item',
          deeplink: 'https://merchant.example/item',
          aff_sub: 'user_id:u-123',
          aff_sub2: 'click-99',
          aff_sub3: 'sponsor-mission-1',
        },
        { headers: { Authorization: 'Bearer tok' }, timeout: 20_000 },
      );
    });

    // A 401 means the cached token expired; the service must re-authenticate
    // and retry exactly once, then succeed — not bubble the 401 up.
    it('createDeeplinkInvolve > given a 401 response > then re-auths and retries successfully', async () => {
      cache.get.mockResolvedValue('stale-tok');
      const err: any = new Error('unauthorized');
      err.response = { data: { status_code: 401 } };
      mockedAxios.post
        .mockRejectedValueOnce(err) // first deeplink attempt -> 401
        .mockResolvedValueOnce({ data: { data: { token: 't2' } } }) // signIn
        .mockResolvedValueOnce({
          data: { data: { tracking_link: 'https://retry.example' } },
        }); // retry

      const result = await service.createDeeplinkInvolve({
        offer_id: 9,
        merchant_id: 9,
        deeplink: '',
        user_id: 'u-9',
      } as never);

      expect(result).toEqual({
        data: { tracking_link: 'https://retry.example/' },
      });
    });

    it('createDeeplinkInvolve > given a non-401 error > then throws without retrying', async () => {
      cache.get.mockResolvedValue('tok');
      const err: any = new Error('boom');
      err.response = { data: { status_code: 500 } };
      mockedAxios.post.mockRejectedValueOnce(err);

      await expect(
        service.createDeeplinkInvolve({
          offer_id: 1,
          merchant_id: 1,
          deeplink: '',
          user_id: 'u',
        } as never),
      ).rejects.toMatchObject({
        message: 'boom',
        response: { data: { status_code: 500 } },
      });
      // one deeplink attempt only; no signIn + retry pair
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    });
  });

  describe('destination identity index rollout', () => {
    it('skips unique-index creation when the duplicate preflight finds rows', async () => {
      deeplinkModel.aggregate.mockResolvedValue([{ count: 2 }]);

      await service.ensureDestinationIdentityIndex();

      expect(deeplinkModel.collection.createIndex).not.toHaveBeenCalled();
    });

    it('creates the partial collision-safe unique index only after a clean preflight', async () => {
      deeplinkModel.aggregate.mockResolvedValue([]);

      await service.ensureDestinationIdentityIndex();

      expect(deeplinkModel.collection.createIndex).toHaveBeenCalledWith(
        {
          source: 1,
          user_id: 1,
          offer_id: 1,
          merchant_id: 1,
          destination_hash: 1,
        },
        expect.objectContaining({
          name: 'affiliate_destination_identity_unique_v1',
          unique: true,
          partialFilterExpression: expect.objectContaining({
            destination_hash: { $type: 'string' },
          }),
        }),
      );
    });

    it('swallows index creation races so application bootstrap cannot fail', async () => {
      deeplinkModel.aggregate.mockResolvedValue([]);
      deeplinkModel.collection.createIndex.mockRejectedValue(
        new Error('legacy duplicate race'),
      );

      await expect(service.ensureDestinationIdentityIndex()).resolves.toBe(
        false,
      );
    });

    it('blocks a nonempty mint with 503 when the destination identity index is unavailable', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      deeplinkModel.findOne.mockResolvedValue(null);
      deeplinkModel.aggregate.mockResolvedValue([]);
      deeplinkModel.collection.createIndex.mockRejectedValue(
        new Error('index unavailable'),
      );

      await expect(
        service.createAffiliate(
          {
            offer_id: 7,
            merchant_id: 8,
            deeplink: 'https://merchant.example/exact',
          } as never,
          user._id.toString(),
        ),
      ).rejects.toMatchObject({ status: 503 });
      expect(mockedAxios.post).not.toHaveBeenCalled();
      expect(deeplinkModel.create).not.toHaveBeenCalled();
    });
  });

  describe('activateManualOffer', () => {
    const USER_HEX = '68bf99fed9667685c1637607';

    beforeEach(() => {
      feeRateModel.findOne.mockReturnValue(query({ max_cap: 500 }));
    });

    it('given a manual link with Max cap 0 > then the click snapshots 0 (the writer is unchanged; the wallet reads a 0 snapshot as Off, #2837 / D1)', async () => {
      // The writer keeps the shop's own 0; the wallet reads it as Off.
      const activationCollection = {
        createIndex: jest.fn().mockResolvedValue('manual-ttl'),
        insertOne: jest.fn().mockResolvedValue({ acknowledged: true }),
      };
      deeplinkModel.db.collection.mockImplementation((name: string) =>
        name === 'gogosense_activation_events'
          ? activationCollection
          : reservationCollection,
      );
      offerModel.findOne.mockReturnValue(
        query({
          source: 'manual',
          offer_id: 116955730846111,
          merchant_id: 116955730846111,
          provider_offer_id: 4648,
          provider_merchant_id: 103494,
          max_cap: 0,
          currency: 'THB',
          updatedAt: new Date('2026-07-30T12:00:00.000Z'),
          tracking_link: 'https://invl.me/manual-link',
          status: 'approved',
          disabled: false,
        }),
      );

      await service.activateManualOffer(USER_HEX, 116955730846111);

      expect(activationCollection.insertOne).toHaveBeenCalledWith(
        expect.objectContaining({ catalog_max_cap: 0 }),
      );
    });

    it('decorates the authoritative manual link and persists a per-click receipt without contacting Involve', async () => {
      const activationCollection = {
        createIndex: jest.fn().mockResolvedValue('manual-ttl'),
        insertOne: jest.fn().mockResolvedValue({ acknowledged: true }),
      };
      deeplinkModel.db.collection.mockImplementation((name: string) =>
        name === 'gogosense_activation_events'
          ? activationCollection
          : reservationCollection,
      );
      offerModel.findOne.mockReturnValue(
        query({
          source: 'manual',
          offer_id: 116955730846111,
          merchant_id: 116955730846111,
          provider_offer_id: 4648,
          provider_merchant_id: 103494,
          tracking_period_mode: 'manual',
          tracking_days: 45,
          confirm_days: 120,
          max_cap: 250,
          currency: 'THB',
          updatedAt: new Date('2026-07-30T12:00:00.000Z'),
          tracking_link: 'https://invl.me/manual-link',
          status: 'approved',
          disabled: false,
        }),
      );

      const result = await service.activateManualOffer(
        USER_HEX,
        116955730846111,
      );
      const parsed = new URL(result.deeplink);

      expect(parsed.searchParams.get('aff_sub')).toBe(`user_id:${USER_HEX}`);
      expect(parsed.searchParams.get('aff_sub2')).toBe(
        result.activationEventId,
      );
      expect(activationCollection.createIndex).toHaveBeenCalledWith(
        { expires_at: 1 },
        {
          name: 'manual_offer_activation_expiry_v1',
          expireAfterSeconds: 0,
          partialFilterExpression: { source: 'shop_detail_manual' },
        },
      );
      expect(offerModel.collection.createIndex).toHaveBeenCalledWith(
        {
          source: 1,
          provider_offer_id: 1,
          provider_merchant_id: 1,
        },
        {
          name: 'manual_offer_provider_identity_unique_v1',
          unique: true,
          partialFilterExpression: {
            source: 'manual',
            provider_offer_id: { $type: 'number' },
            provider_merchant_id: { $type: 'number' },
          },
        },
      );
      expect(activationCollection.insertOne).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: USER_HEX,
          source: 'shop_detail_manual',
          offer_id: 116955730846111,
          provider_offer_id: 4648,
          provider_merchant_id: 103494,
          catalog_offer_id: 116955730846111,
          catalog_offer_source: 'manual',
          catalog_max_cap: 250,
          catalog_currency: 'THB',
          catalog_policy_version: new Date(
            '2026-07-30T12:00:00.000Z',
          ).getTime(),
          tracking_days: 45,
          confirm_days: 120,
          retention_days: 165,
          deeplink: 'https://invl.me/manual-link',
          expires_at: expect.any(Date),
        }),
      );
      const receipt = activationCollection.insertOne.mock.calls[0][0];
      expect(receipt.deeplink).not.toContain(USER_HEX);
      expect(receipt.deeplink).not.toContain(result.activationEventId);
      expect(receipt.expires_at.getTime() - receipt.createdAt.getTime()).toBe(
        (45 + 120) * 24 * 60 * 60 * 1000,
      );
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it.each([
      [false, 'refuses'],
      [true, 'activates'],
      [undefined, 'activates'],
    ])(
      'given a manual link with cashback_allowed=%p (#2874) > %s',
      async (cashbackAllowed, outcome) => {
        const activationCollection = {
          createIndex: jest.fn().mockResolvedValue('manual-ttl'),
          insertOne: jest.fn().mockResolvedValue({ acknowledged: true }),
        };
        deeplinkModel.db.collection.mockImplementation((name: string) =>
          name === 'gogosense_activation_events'
            ? activationCollection
            : reservationCollection,
        );
        const row = {
          source: 'manual',
          offer_id: 116955730846111,
          merchant_id: 116955730846111,
          provider_offer_id: 5030,
          provider_merchant_id: 103494,
          max_cap: 250,
          currency: 'THB',
          updatedAt: new Date('2026-07-30T12:00:00.000Z'),
          tracking_link: 'https://invl.me/manual-link',
          status: 'approved',
          disabled: false,
          ...(cashbackAllowed === undefined
            ? {}
            : { cashback_allowed: cashbackAllowed }),
        };
        offerModel.findOne.mockImplementation(
          (filter: Record<string, unknown>) =>
            query(matchesMongoFilter(filter, row) ? row : null),
        );

        const attempt = service.activateManualOffer(USER_HEX, 116955730846111);
        if (outcome === 'refuses') {
          await expect(attempt).rejects.toThrow(NotFoundException);
          expect(activationCollection.insertOne).not.toHaveBeenCalled();
        } else {
          await expect(attempt).resolves.toMatchObject({
            deeplink: expect.any(String),
          });
          expect(activationCollection.insertOne).toHaveBeenCalledTimes(1);
        }
      },
    );

    // A manual link with no answer of its own, wrapping Involve offer
    // `providerOfferId`. Returns the activation evidence collection.
    function wrappingManualLink(
      providerOfferId: number,
      trackingLink = 'https://invl.me/manual-link',
    ) {
      const activationCollection = {
        createIndex: jest.fn().mockResolvedValue('manual-ttl'),
        insertOne: jest.fn().mockResolvedValue({ acknowledged: true }),
      };
      deeplinkModel.db.collection.mockImplementation((name: string) =>
        name === 'gogosense_activation_events'
          ? activationCollection
          : reservationCollection,
      );
      const row = {
        source: 'manual',
        offer_id: 116955730846111,
        merchant_id: 116955730846111,
        provider_offer_id: providerOfferId,
        provider_merchant_id: 103494,
        max_cap: 250,
        currency: 'THB',
        updatedAt: new Date('2026-07-30T12:00:00.000Z'),
        tracking_link: trackingLink,
        status: 'approved',
        disabled: false,
      };
      offerModel.findOne.mockImplementation((filter: Record<string, unknown>) =>
        query(matchesMongoFilter(filter, row) ? row : null),
      );
      return activationCollection;
    }

    it('given a manual link that wraps an Involve programme the partner forbids cashback on (#3118) > then refuses it, whatever the manual row says', async () => {
      const activationCollection = wrappingManualLink(4635);
      offerModel.exists.mockImplementation(
        programmeRows([
          { source: 'involve', offer_id: 4635, cashback_allowed: false },
        ]),
      );

      await expect(
        service.activateManualOffer(USER_HEX, 116955730846111),
      ).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({ code: 'CASHBACK_NOT_ALLOWED' }),
      });
      expect(activationCollection.insertOne).not.toHaveBeenCalled();
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('given a manual link that wraps a programme whose Involve row was relinked in place and says No (#3118) > then refuses it before any write', async () => {
      const activationCollection = wrappingManualLink(4635);
      offerModel.exists.mockImplementation(
        programmeRows([
          // The catalogue id 2001 is kept; the live programme 4635 sits in
          // provider_offer_id, which is what the manual link wraps.
          {
            source: 'involve',
            offer_id: 2001,
            provider_offer_id: 4635,
            cashback_allowed: false,
          },
        ]),
      );

      await expect(
        service.activateManualOffer(USER_HEX, 116955730846111),
      ).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({ code: 'CASHBACK_NOT_ALLOWED' }),
      });
      expect(activationCollection.insertOne).not.toHaveBeenCalled();
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it.each<[string, Record<string, unknown>[]]>([
      [
        'an Involve row that does not answer',
        [{ source: 'involve', offer_id: 4635 }],
      ],
      ['no Involve row at all', []],
    ])(
      'given a manual link that wraps 4635 and %s (#3118) > then it activates',
      async (_label, rows) => {
        const activationCollection = wrappingManualLink(4635);
        offerModel.exists.mockImplementation(programmeRows(rows));

        await expect(
          service.activateManualOffer(USER_HEX, 116955730846111),
        ).resolves.toMatchObject({ deeplink: expect.any(String) });
        expect(activationCollection.insertOne).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ['an AccessTrade redirect host', 'https://atth.me/abc123'],
      ['an AccessTrade regional host', 'https://click.accesstrade.in.th/x'],
    ])(
      'given a manual link on %s (#3808) > then refuses it as untaggable before any write',
      async (_label, trackingLink) => {
        const activationCollection = wrappingManualLink(4635, trackingLink);

        await expect(
          service.activateManualOffer(USER_HEX, 116955730846111),
        ).rejects.toMatchObject({
          status: 422,
          response: expect.objectContaining({
            code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
          }),
        });
        expect(activationCollection.insertOne).not.toHaveBeenCalled();
        expect(mockedAxios.post).not.toHaveBeenCalled();
      },
    );

    it('given a manual link on a host listed only in ACCESSTRADE_TRACKING_HOSTS (#3808) > then refuses it', async () => {
      const previous = process.env.ACCESSTRADE_TRACKING_HOSTS;
      process.env.ACCESSTRADE_TRACKING_HOSTS = 'ops-accesstrade.global';
      try {
        const activationCollection = wrappingManualLink(
          4635,
          'https://ops-accesstrade.global/x',
        );

        await expect(
          service.activateManualOffer(USER_HEX, 116955730846111),
        ).rejects.toMatchObject({
          status: 422,
          response: expect.objectContaining({
            code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
          }),
        });
        expect(activationCollection.insertOne).not.toHaveBeenCalled();
      } finally {
        if (previous === undefined) {
          delete process.env.ACCESSTRADE_TRACKING_HOSTS;
        } else {
          process.env.ACCESSTRADE_TRACKING_HOSTS = previous;
        }
      }
    });

    it('given a manual link on an Involve host (#3808) > then it still activates', async () => {
      const activationCollection = wrappingManualLink(
        5030,
        'https://invl.me/xyz',
      );

      await expect(
        service.activateManualOffer(USER_HEX, 116955730846111),
      ).resolves.toMatchObject({ deeplink: expect.any(String) });
      expect(activationCollection.insertOne).toHaveBeenCalledTimes(1);
    });

    it('rejects an unknown/non-approved manual offer without writing evidence', async () => {
      const activationCollection = {
        createIndex: jest.fn().mockResolvedValue('manual-ttl'),
        insertOne: jest.fn(),
      };
      deeplinkModel.db.collection.mockReturnValue(activationCollection);
      offerModel.findOne.mockReturnValue(query(null));

      await expect(
        service.activateManualOffer(USER_HEX, 116955730846111),
      ).rejects.toThrow(NotFoundException);
      expect(activationCollection.insertOne).not.toHaveBeenCalled();
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('fails closed when the manual offer has no trusted provider identity', async () => {
      const activationCollection = {
        createIndex: jest.fn().mockResolvedValue('manual-ttl'),
        insertOne: jest.fn(),
      };
      deeplinkModel.db.collection.mockReturnValue(activationCollection);
      offerModel.findOne.mockReturnValue(
        query({
          source: 'manual',
          offer_id: 116955730846111,
          tracking_link: 'https://invl.me/manual-link',
          status: 'approved',
          disabled: false,
        }),
      );

      await expect(
        service.activateManualOffer(USER_HEX, 116955730846111),
      ).rejects.toMatchObject({ status: 503 });
      expect(activationCollection.insertOne).not.toHaveBeenCalled();
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('fails closed before writing when the source-scoped TTL cannot be established', async () => {
      const activationCollection = {
        createIndex: jest.fn().mockRejectedValue(
          Object.assign(new Error('secret Mongo URI must not leak'), {
            code: 85,
            codeName: 'IndexOptionsConflict',
          }),
        ),
        insertOne: jest.fn(),
      };
      deeplinkModel.db.collection.mockReturnValue(activationCollection);
      const warn = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);

      await expect(
        service.activateManualOffer(USER_HEX, 116955730846111),
      ).rejects.toMatchObject({ status: 503 });
      expect(offerModel.findOne).not.toHaveBeenCalled();
      expect(activationCollection.insertOne).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(
          'name=Error code=85 codeName=IndexOptionsConflict',
        ),
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain('secret Mongo URI');
    });

    it('fails closed before writing when provider-policy uniqueness cannot be established', async () => {
      const activationCollection = {
        createIndex: jest.fn().mockResolvedValue('manual-ttl'),
        insertOne: jest.fn(),
      };
      deeplinkModel.db.collection.mockReturnValue(activationCollection);
      offerModel.collection.createIndex.mockRejectedValue(
        Object.assign(new Error('duplicate manual provider tuple'), {
          code: 11000,
          codeName: 'DuplicateKey',
        }),
      );

      await expect(
        service.activateManualOffer(USER_HEX, 116955730846111),
      ).rejects.toMatchObject({ status: 503 });
      expect(offerModel.findOne).not.toHaveBeenCalled();
      expect(activationCollection.insertOne).not.toHaveBeenCalled();
    });

    it('revalidates retention before every activation and fails closed after index drift', async () => {
      const activationCollection = {
        createIndex: jest
          .fn()
          .mockResolvedValueOnce('manual-ttl')
          .mockRejectedValueOnce(new Error('index options drifted')),
        insertOne: jest.fn().mockResolvedValue({ acknowledged: true }),
      };
      deeplinkModel.db.collection.mockReturnValue(activationCollection);
      offerModel.findOne.mockReturnValue(
        query({
          source: 'manual',
          offer_id: 116955730846111,
          merchant_id: 116955730846111,
          provider_offer_id: 4648,
          provider_merchant_id: 103494,
          currency: 'THB',
          updatedAt: new Date('2026-07-30T12:00:00.000Z'),
          tracking_link: 'https://invl.me/manual-link',
          status: 'approved',
          disabled: false,
        }),
      );

      await expect(
        service.activateManualOffer(USER_HEX, 116955730846111),
      ).resolves.toMatchObject({ deeplink: expect.any(String) });
      await expect(
        service.activateManualOffer(USER_HEX, 116955730846111),
      ).rejects.toMatchObject({ status: 503 });

      expect(activationCollection.createIndex).toHaveBeenCalledTimes(2);
      expect(activationCollection.insertOne).toHaveBeenCalledTimes(1);
    });

    it('fails closed when the click-time financial policy cannot be snapshotted', async () => {
      const activationCollection = {
        createIndex: jest.fn().mockResolvedValue('manual-ttl'),
        insertOne: jest.fn(),
      };
      deeplinkModel.db.collection.mockReturnValue(activationCollection);
      offerModel.findOne.mockReturnValue(
        query({
          source: 'manual',
          offer_id: 116955730846111,
          merchant_id: 116955730846111,
          provider_offer_id: 4648,
          provider_merchant_id: 103494,
          tracking_link: 'https://invl.me/manual-link',
          status: 'approved',
          disabled: false,
        }),
      );

      await expect(
        service.activateManualOffer(USER_HEX, 116955730846111),
      ).rejects.toMatchObject({ status: 503 });
      expect(activationCollection.insertOne).not.toHaveBeenCalled();
    });

    it.each([0, -1, Number.MAX_SAFE_INTEGER + 1])(
      'rejects invalid manual offer id %p before touching Mongo',
      async (offerId) => {
        await expect(
          service.activateManualOffer(USER_HEX, offerId),
        ).rejects.toThrow(BadRequestException);
        expect(deeplinkModel.db.collection).not.toHaveBeenCalled();
        expect(offerModel.findOne).not.toHaveBeenCalled();
      },
    );
  });

  describe('registerXtraClick', () => {
    // Involve Xtra "Shop Now" reuses a shared pre-minted link and receives its
    // member aff_sub from this call, never calling /deeplink/generate (#711 REQ-ATTR-1 —
    // the 1,000-unique/30-day cap). That leaves no mint record, so the postback
    // attribution gate quarantined legitimate Xtra purchases as forgeries. This
    // records the click instead, which is what makes them attributable.
    const USER_HEX = '68bf99fed9667685c1637607';

    const involveOffer = {
      _id: new Types.ObjectId('68bf99fed9667685c1637608'),
      source: 'involve',
      offer_id: 4242,
      merchant_id: 77,
      offer_name: 'Shopee Thailand',
      tracking_link: 'https://invol.co/aff_m?offer_id=4242',
    };
    const xtraShop = {
      source: 'involve_shopeextra',
      shopId: 909,
      offerId: involveOffer._id,
      active: true,
      shopName: 'Mall Shop',
      trackingLink: 'https://invol.co/xtra/shop-909?offer_id=4242',
    };

    beforeEach(() => {
      // Filter-aware rather than a fixed resolved value: a stub that ignores the
      // filter passes just as happily against an unscoped lookup, so every case
      // below would stay green if `source` were dropped. This way the whole
      // describe pins the (source, offer_id) predicate, not just the one case
      // that supplies a foreign-network row.
      offerModel.findOne.mockImplementation((filter: Record<string, unknown>) =>
        query(matchesMongoFilter(filter, involveOffer) ? involveOffer : null),
      );
      involveShopModel.findOne.mockImplementation(
        (filter: Record<string, unknown>) =>
          query(matchesMongoFilter(filter, xtraShop) ? xtraShop : null),
      );
      deeplinkModel.updateOne = jest
        .fn()
        .mockResolvedValue({ upsertedId: 'x' });
    });

    it('given an authenticated user and a known offer > records a click row under the Xtra click source', async () => {
      await expect(
        service.registerXtraClick(USER_HEX, 4242, 909),
      ).resolves.toEqual({
        deeplink:
          'https://invol.co/xtra/shop-909?offer_id=4242&aff_sub=user_id%3A68bf99fed9667685c1637607',
        brandName: 'Shopee Thailand',
        shopName: 'Mall Shop',
        merchantId: 77,
      });

      const [filter, update, options] = deeplinkModel.updateOne.mock.calls[0];
      expect(filter).toEqual({
        source: XTRA_CLICK_SOURCE,
        user_id: new Types.ObjectId(USER_HEX),
        offer_id: 4242,
        merchant_id: 77,
      });
      expect(update.$setOnInsert).toMatchObject({
        source: XTRA_CLICK_SOURCE,
        user_id: new Types.ObjectId(USER_HEX),
        offer_id: 4242,
        merchant_id: 77,
      });
      expect(options).toEqual({ upsert: true });
    });

    it.each([
      ['untrusted', 'https://attacker.example/xtra'],
      ['private', 'http://127.0.0.1/internal'],
    ])(
      'given an Xtra row with a %s tracking host > refuses the redirect and writes no receipt',
      async (_label, trackingLink) => {
        involveShopModel.findOne.mockReturnValue(
          query({ ...xtraShop, trackingLink }),
        );

        await expect(
          service.registerXtraClick(USER_HEX, 4242, 909),
        ).rejects.toBeInstanceOf(BadGatewayException);
        expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
      },
    );

    it('never contacts Involve — the whole point is leaving the generate cap untouched', async () => {
      await service.registerXtraClick(USER_HEX, 4242, 909);

      expect(mockedAxios.post).not.toHaveBeenCalled();
      expect(mockedAxios.get).not.toHaveBeenCalled();
    });

    it('stores the exact Xtra row trackingLink, never the parent offer or a client-supplied URL', async () => {
      // The endpoint takes no URL from the caller. A client-controlled
      // `deeplink` would let an authenticated user persist an arbitrary
      // destination into the affiliate cache.
      await service.registerXtraClick(USER_HEX, 4242, 909);

      const [, update] = deeplinkModel.updateOne.mock.calls[0];
      expect(update.$setOnInsert.deeplink).toBe(
        'https://invol.co/xtra/shop-909?offer_id=4242',
      );
      expect(update.$setOnInsert.deeplink).not.toBe(involveOffer.tracking_link);
    });

    it('leaves destination_hash and destination_url unset so the row can never be served as a mint', async () => {
      // findLegacyGeneralDestination matches hashless + empty-destination rows,
      // but only for source 'involve'/absent — the distinct source is what keeps
      // these out. Assert the shape stays hashless so that reasoning holds if
      // anyone ever widens that predicate.
      await service.registerXtraClick(USER_HEX, 4242, 909);

      const [, update] = deeplinkModel.updateOne.mock.calls[0];
      expect(update.$setOnInsert.destination_hash).toBeUndefined();
      expect(update.$setOnInsert.destination_url).toBeUndefined();
    });

    it('records repeat clicks without duplicating the row (upsert, appends click_date)', async () => {
      await service.registerXtraClick(USER_HEX, 4242, 909);
      await service.registerXtraClick(USER_HEX, 4242, 909);

      expect(deeplinkModel.updateOne).toHaveBeenCalledTimes(2);
      const [, update] = deeplinkModel.updateOne.mock.calls[1];
      // Every click is observable for attribution debugging, but the identity
      // row stays single so hasIssuedMint's existence check stays cheap.
      expect(update.$push.click_date).toBeInstanceOf(Date);
    });

    it('starts a new receipt identity when the catalog merchant changes', async () => {
      await service.registerXtraClick(USER_HEX, 4242, 909);
      offerModel.findOne.mockImplementation((filter: Record<string, unknown>) =>
        query(
          matchesMongoFilter(filter, { ...involveOffer, merchant_id: 88 })
            ? { ...involveOffer, merchant_id: 88 }
            : null,
        ),
      );

      await service.registerXtraClick(USER_HEX, 4242, 909);

      expect(deeplinkModel.updateOne.mock.calls[1][0]).toEqual({
        source: XTRA_CLICK_SOURCE,
        user_id: new Types.ObjectId(USER_HEX),
        offer_id: 4242,
        merchant_id: 88,
      });
      expect(
        deeplinkModel.updateOne.mock.calls[1][1].$setOnInsert,
      ).toMatchObject({ merchant_id: 88 });
    });

    it('given a numeric offer_id that exists only under ANOTHER network > throws and writes nothing', async () => {
      // `offer_id` is NOT unique on its own: offer.schema.ts dropped the
      // single-field unique index precisely because Optimise campaigns reuse
      // numeric ids ("Unique per (source, offer_id)"). Looking up without
      // `source` would (a) store a FOREIGN brand's tracking_link on this user's
      // Involve click row — the contamination class
      // involve-partner-row-contamination-audit.cjs exists to measure — and
      // (b) miss the {source, offer_id} index, since offer_id is not its prefix,
      // collection-scanning `offers` on every click.
      const optimiseOffer = {
        source: 'optimise',
        offer_id: 4242,
        merchant_id: 999,
        tracking_link: 'https://optimise.example/other-brand',
      };
      offerModel.findOne.mockImplementation((filter: Record<string, unknown>) =>
        query(matchesMongoFilter(filter, optimiseOffer) ? optimiseOffer : null),
      );

      await expect(
        service.registerXtraClick(USER_HEX, 4242, 909),
      ).rejects.toThrow(NotFoundException);
      expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
    });

    it.each([
      [false, 'refuses'],
      [true, 'records'],
    ])(
      'given a programme with cashback_allowed=%p (#2874) > %s the Xtra click',
      async (cashbackAllowed, outcome) => {
        const row = { ...involveOffer, cashback_allowed: cashbackAllowed };
        offerModel.findOne.mockImplementation(
          (filter: Record<string, unknown>) =>
            query(matchesMongoFilter(filter, row) ? row : null),
        );

        const attempt = service.registerXtraClick(USER_HEX, 4242, 909);
        if (outcome === 'refuses') {
          await expect(attempt).rejects.toThrow(NotFoundException);
          expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
        } else {
          await expect(attempt).resolves.toMatchObject({
            deeplink: expect.stringContaining('shop-909'),
          });
          expect(deeplinkModel.updateOne).toHaveBeenCalled();
        }
      },
    );

    it('given an unknown offer > throws and writes nothing', async () => {
      // Without this, any authenticated caller could pre-seed an attribution
      // row for an offer_id that does not exist in our catalogue.
      offerModel.findOne.mockReturnValue(query(null));

      await expect(
        service.registerXtraClick(USER_HEX, 999999, 909),
      ).rejects.toThrow(NotFoundException);
      expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
    });

    it('given a disabled provider row reserved for manual policy > refuses to create standard Xtra evidence', async () => {
      offerModel.findOne.mockImplementation((filter: Record<string, unknown>) =>
        query(
          matchesMongoFilter(filter, {
            ...involveOffer,
            disabled: true,
          })
            ? { ...involveOffer, disabled: true }
            : null,
        ),
      );

      await expect(
        service.registerXtraClick(USER_HEX, 4242, 909),
      ).rejects.toThrow(NotFoundException);
      expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
    });

    it.each([
      ['pending_review', { status: 'pending_review' }],
      ['rejected', { status: 'rejected' }],
      ['partner unavailable', { partner_availability: 'unavailable' }],
    ])(
      'given a %s offer > refuses to create standard Xtra evidence',
      async (_label, unavailableState) => {
        const unavailableOffer = { ...involveOffer, ...unavailableState };
        offerModel.findOne.mockImplementation(
          (filter: Record<string, unknown>) =>
            query(
              matchesMongoFilter(filter, unavailableOffer)
                ? unavailableOffer
                : null,
            ),
        );

        await expect(
          service.registerXtraClick(USER_HEX, 4242, 909),
        ).rejects.toThrow(NotFoundException);
        expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
      },
    );

    it('given a malformed user id > throws before touching the database', async () => {
      await expect(
        service.registerXtraClick('not-an-object-id', 4242, 909),
      ).rejects.toThrow(BadRequestException);
      expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
    });

    it('given an unknown or expired Xtra shop row > refuses the click instead of falling back to the parent offer link', async () => {
      involveShopModel.findOne.mockReturnValue(query(null));

      await expect(
        service.registerXtraClick(USER_HEX, 4242, 999),
      ).rejects.toThrow(NotFoundException);
      expect(deeplinkModel.updateOne).not.toHaveBeenCalled();
    });

    it.each([0, -1, Number.MAX_SAFE_INTEGER + 1])(
      'rejects invalid Xtra shop id %p before touching Mongo',
      async (shopId) => {
        await expect(
          service.registerXtraClick(USER_HEX, 4242, shopId),
        ).rejects.toThrow(BadRequestException);
        expect(offerModel.findOne).not.toHaveBeenCalled();
      },
    );
  });

  describe('getOfferAll', () => {
    // The catalog sync must only ever request Approved + Active + cps offers;
    // a regression here would silently pull blocked/paused inventory.
    it('getOfferAll > given a cached token > then requests only Approved/Active/cps offers', async () => {
      cache.get.mockResolvedValue('tok');
      mockedAxios.post.mockResolvedValue({ data: { data: { data: [] } } });

      await service.getOfferAll({ page: 2, limit: 50 });

      const [url, body, config] = mockedAxios.post.mock.calls[0];
      expect(url).toBe('https://api.involve.asia/api/offers/all');
      expect(body).toEqual({
        page: 2,
        limit: 50,
        filters: {
          application_status: 'Approved',
          offer_status: 'Active',
          offer_type: 'cps',
        },
      });
      expect(config).toEqual({
        headers: { Authorization: 'Bearer tok' },
        timeout: 20_000,
      });
    });

    it('getOfferAll > given no page filter > then defaults to page 1 limit 100', async () => {
      cache.get.mockResolvedValue('tok');
      mockedAxios.post.mockResolvedValue({ data: { data: { data: [] } } });

      await service.getOfferAll();

      const body = mockedAxios.post.mock.calls[0][1] as {
        page: number;
        limit: number;
      };
      expect(body.page).toBe(1);
      expect(body.limit).toBe(100);
    });

    it('getOffersLastUpdatedRange > requests POST /offers/last-updated-range with second-precision timestamps and plural filters', async () => {
      cache.get.mockResolvedValue('tok');
      mockedAxios.post.mockResolvedValue({
        data: { data: { data: [{ offer_id: 5191 }], nextPage: null } },
      });

      const res = await service.getOffersLastUpdatedRange({
        start_date: '2026-10-15 00:00:00',
        end_date: '2026-10-16 00:00:00',
      });

      expect(res.data.data).toEqual([{ offer_id: 5191 }]);
      expect(mockedAxios.post).toHaveBeenCalledWith(
        'https://api.involve.asia/api/offers/last-updated-range',
        {
          start_date: '2026-10-15 00:00:00',
          end_date: '2026-10-16 00:00:00',
          page: 1,
          limit: 100,
          filters: {
            application_status: 'Approved',
            offer_status: 'Active',
          },
        },
        { headers: { Authorization: 'Bearer tok' }, timeout: 20_000 },
      );
    });

    it('getConversionDataRange > requests POST /conversions/data-range and refuses to re-auth on 401 validation errors', async () => {
      cache.get.mockResolvedValue('tok');
      const validation401 = Object.assign(new Error('validation 401'), {
        response: {
          status: 401,
          data: {
            status: 'error',
            message: 'Incorrect arguments: start_date is required',
          },
        },
      });
      mockedAxios.post.mockRejectedValueOnce(validation401);
      const signInSpy = jest.spyOn(service, 'signIn');

      await expect(
        service.getConversionDataRange(
          { page: 1, limit: 50 },
          { start_date: '', end_date: '2026-10-16 12:00:00' },
        ),
      ).rejects.toThrow('validation 401');

      expect(signInSpy).not.toHaveBeenCalled();
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    });
  });

  describe('getConversion', () => {
    it('getConversion > given an unknown user id > then throws User not found', async () => {
      userModel.exists.mockResolvedValue(null);

      await expect(
        service.getConversion(
          '100',
          { page: 1, limit: 10 } as never,
          new Types.ObjectId().toString(),
        ),
      ).rejects.toMatchObject({
        message: 'User not found',
        response: { statusCode: 404 },
      });
    });

    // A malformed (non-24-hex) id must take the not-found path, not throw a raw
    // BSON cast error — new Types.ObjectId(id) was constructed before the lookup.
    it('getConversion > given a malformed (non-24-hex) id > then throws User not found, not a BSON cast error', async () => {
      await expect(
        service.getConversion(
          '100',
          { page: 1, limit: 10 } as never,
          'not-a-valid-object-id',
        ),
      ).rejects.toMatchObject({
        message: 'User not found',
        response: { statusCode: 404 },
      });
      expect(userModel.exists).not.toHaveBeenCalled();
    });

    // Involve returns conversions for ALL affiliates on an offer; the service
    // must return only rows whose aff_sub1 belongs to THIS user, and recount.
    it('getConversion > given mixed-affiliate rows > then keeps only this user and rewrites count', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      cache.get.mockResolvedValue('tok');
      const mine = { aff_sub1: `user_id:${user._id.toString()}` };
      const theirs = { aff_sub1: 'user_id:someone-else' };
      mockedAxios.post.mockResolvedValue({
        data: { data: { count: 2, data: [mine, theirs] } },
      });

      const result = await service.getConversion(
        '100',
        { page: 1, limit: 10 } as never,
        user._id.toString(),
      );

      expect(result.data.data).toEqual([mine]);
      expect(result.data.count).toBe(1);
    });
  });

  describe('getConversationAllPage', () => {
    function makeConversion(over: Record<string, unknown>) {
      return {
        conversion_status: 'approved',
        currency: 'USD',
        payoutNew: 0,
        ...over,
      };
    }

    it('getConversationAllPage > given an unknown user id > then throws User not found', async () => {
      userModel.exists.mockResolvedValue(null);

      await expect(
        service.getConversationAllPage(
          { page: 1, limit: 10 } as never,
          new Types.ObjectId().toString(),
        ),
      ).rejects.toMatchObject({
        message: 'User not found',
        response: { statusCode: 404 },
      });
    });

    // A malformed (non-24-hex) id must take the not-found path, not throw a raw
    // BSON cast error — new Types.ObjectId(id) was constructed before the lookup.
    it('getConversationAllPage > given a malformed (non-24-hex) id > then throws User not found, not a BSON cast error', async () => {
      await expect(
        service.getConversationAllPage(
          { page: 1, limit: 10 } as never,
          'not-a-valid-object-id',
        ),
      ).rejects.toMatchObject({
        message: 'User not found',
        response: { statusCode: 404 },
      });
      expect(userModel.exists).not.toHaveBeenCalled();
    });

    // Without a fee-rate config the payout cap is undefined; the service must
    // refuse the request rather than compute wrong money.
    it('getConversationAllPage > given no fee rate configured > then throws a 400 HttpException', async () => {
      userModel.exists.mockResolvedValue({ _id: new Types.ObjectId() });
      feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue(null),
      });

      await expect(
        service.getConversationAllPage(
          { page: 1, limit: 10 } as never,
          new Types.ObjectId().toString(),
        ),
      ).rejects.toBeInstanceOf(HttpException);
    });

    // Money totals: approved vs pending must be bucketed by status, and
    // non-USD/non-THB rows converted via the (mocked) FX wrapper before summing.
    it('getConversationAllPage > given USD and EUR rows > then totals are bucketed by status and currency-converted', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ system: 30, max_cap: 1000 }),
      });

      const rows = [
        makeConversion({
          conversion_status: 'approved',
          currency: 'USD',
          payoutNew: 100,
        }),
        makeConversion({
          conversion_status: 'pending',
          currency: 'USD',
          payoutNew: 50,
        }),
        makeConversion({
          conversion_status: 'approved',
          currency: 'EUR',
          payoutNew: 10,
        }),
      ];
      conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue(rows),
      });
      // EUR -> USD doubles, EUR -> THB x40 (deterministic stub rates)
      mockConvertToUSD.mockResolvedValue({ usdAmount: 20 });
      mockConvertToTHB.mockResolvedValue({ amount: 400 });

      const result = await service.getConversationAllPage(
        { page: 1, limit: 10 } as never,
        user._id.toString(),
      );

      // approved USD 100 + approved EUR converted to USD 20 = 120
      expect(result.totalUSD.approved).toBe(120);
      // pending USD 50, no pending non-USD rows
      expect(result.totalUSD.pending).toBe(50);
      // THB totals treat ANY non-THB currency (incl. USD) as needing conversion,
      // so each contributing row adds the stubbed 400 THB:
      // approved: USD row + EUR row = 800; pending: the single USD row = 400.
      expect(result.totalTHB.approved).toBe(800);
      expect(result.totalTHB.pending).toBe(400);
      expect(result.pagination).toEqual({
        total: 3,
        limit: 10,
        page: 1,
        totalPages: 1,
      });
      expect(result.data).toBe(rows);
    });

    // #3131 — this route is member-only: a rejected order carries the
    // server's reason type and shop, never the partner's own note.
    it('getConversationAllPage > given a rejected order > then it carries the reason type and no partner note', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ system: 30, max_cap: 1000 }),
      });
      const rows = [
        makeConversion({
          conversion_status: 'rejected',
          affiliate_remarks: 'Not match with advertiser report',
          offer_name: 'Shopee TH - CPS',
          offer_name_display: 'Shopee',
        }),
        makeConversion({ affiliate_remarks: 'Lipstick set 3 colours' }),
      ];
      conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue(rows),
      });

      const result = await service.getConversationAllPage(
        { page: 1, limit: 10 } as never,
        user._id.toString(),
      );

      const project = conversionModel.aggregate.mock.calls[0][0].find(
        (stage: Record<string, unknown>) => '$project' in stage,
      ).$project;
      expect(project.rejection_reason_type).toBe(1);
      expect(result.data[0]).toEqual(
        expect.objectContaining({
          conversion_status: 'rejected',
          rejection_reason_type: 'shop_cant_find',
          rejection_brand: 'Shopee',
        }),
      );
      expect(result.data[0]).not.toHaveProperty('affiliate_remarks');
      expect(result.data[1]).toEqual(
        expect.objectContaining({
          affiliate_remarks: 'Lipstick set 3 colours',
          rejection_reason_type: null,
          rejection_brand: null,
        }),
      );
    });

    it('getConversationAllPage > given a user > then aggregate $match uses indexed scope filter (no $regex)', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ system: 30, max_cap: 1000 }),
      });
      conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });

      await service.getConversationAllPage(
        { page: 1, limit: 10 } as never,
        user._id.toString(),
      );

      const matchStage = conversionModel.aggregate.mock.calls[0][0][0].$match;
      expect(matchStage).toEqual(buildUserConversionScopeFilter(user._id));
      expect(JSON.stringify(matchStage)).not.toContain('$regex');
    });

    // The legacy frontend wraps the payload as { data: {...} }; the service must
    // unwrap it so pagination reflects the inner page/limit, not the envelope.
    it('getConversationAllPage > given the legacy { data } envelope > then unwraps it for pagination', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ system: 30, max_cap: 1000 }),
      });
      conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });

      const result = await service.getConversationAllPage(
        { data: { page: 3, limit: 5 } } as never,
        user._id.toString(),
      );

      expect(result.pagination.page).toBe(3);
      expect(result.pagination.limit).toBe(5);
    });

    // offer_id is only unique WITHIN a source. The offers $lookup must pin
    // offer.source to the CONVERSION's source (defaulted to 'involve' for legacy
    // rows that predate the schema field), not a hardcoded 'involve'. For all
    // Involve-only data $$src === 'involve', so the result is byte-identical.
    it('getConversationAllPage > given the offers join > then it pins offer.source to the conversion source ($$src), not a hardcoded literal', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ system: 30, max_cap: 1000 }),
      });
      conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });

      await service.getConversationAllPage(
        { page: 1, limit: 10 } as never,
        user._id.toString(),
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0] as Array<
        Record<string, any>
      >;
      const lookup = pipeline.find(
        (s) => s.$lookup && s.$lookup.from === 'offers',
      )?.$lookup as Record<string, any>;
      expect(lookup.let).toMatchObject({
        oid: { $ifNull: ['$catalog_offer_id', '$offer_id'] },
        src: {
          $ifNull: [
            '$catalog_offer_source',
            { $ifNull: ['$source', 'involve'] },
          ],
        },
      });
      const andClauses = (lookup.pipeline as Array<Record<string, any>>).find(
        (s) => s.$match,
      )?.$match.$expr.$and;
      expect(andClauses).toEqual(
        expect.arrayContaining([
          { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
        ]),
      );
      // The old hardcoded literal must be gone.
      expect(JSON.stringify(andClauses)).not.toContain(
        JSON.stringify({ $eq: ['$source', 'involve'] }),
      );
    });

    // #2848: the purchase list must show what the wallet pays. The wallet pays
    // every payout GoGoCash minted — quest prizes, referral bonuses and
    // quest-synthetic rewards — in full; this list exempted quest prizes only.
    it('getConversationAllPage > payoutNew exempts every payout GoGoCash minted, as the wallet does', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ system: 30, max_cap: 1000 }),
      });
      conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });

      await service.getConversationAllPage(
        { page: 1, limit: 10 } as never,
        user._id.toString(),
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0] as Array<
        Record<string, any>
      >;
      const payoutNew = pipeline.find((s) => s.$addFields?.payoutNew)
        ?.$addFields.payoutNew;
      expect(payoutNew.$cond[0]).toEqual({
        $or: [
          { $in: ['$offer_name', SYNTHETIC_PAYOUT_OFFER_NAMES] },
          { $eq: ['$quest_synthetic_reward', true] },
        ],
      });
      expect(payoutNew.$cond[1]).toBe('$payout');
    });

    // #2848: a member's purchase list shows what the wallet pays, conversion
    // for conversion — the same table the wallet spec asserts.
    it('getConversationAllPage > given the shared parity conversions > then it shows each the amount the wallet pays', async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ ...PAYOUT_PARITY_FEE }),
      });
      conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });

      await service.getConversationAllPage(
        { page: 1, limit: 10 } as never,
        user._id.toString(),
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0];
      expect(
        PAYOUT_PARITY_CASES.map(({ name, conversion }) => [
          name,
          payoutNewOf(pipeline, conversion),
        ]),
      ).toEqual(PAYOUT_PARITY_CASES.map(({ name, wallet }) => [name, wallet]));
    });

    // #2848: the same builder as the wallet, so this list cannot drift again.
    it("getConversationAllPage > given the cap and payoutNew stages > then they are the wallet's shared stages", async () => {
      const user = { _id: new Types.ObjectId() };
      userModel.exists.mockResolvedValue(user);
      feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ system: 30, max_cap: 1000 }),
      });
      conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });

      await service.getConversationAllPage(
        { page: 1, limit: 10 } as never,
        user._id.toString(),
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0] as Array<
        Record<string, any>
      >;
      const capIndex = pipeline.findIndex(
        (s) => s.$addFields && 'max_cap' in s.$addFields,
      );
      expect(pipeline.slice(capIndex, capIndex + 2)).toStrictEqual(
        buildConversionPayoutStages({
          feeSystemPercent: 30,
          feeMaxCap: 1000,
          maxCapEnforceFrom: resolveMaxCapEnforceFrom(
            process.env.MAX_CAP_ENFORCE_FROM,
          ),
        }),
      );
    });

    describe('member status words (#3107)', () => {
      const CUT_OVER = '2026-11-10T00:00:00+07:00';
      const AFTER = new Date('2026-11-20T03:00:00.000Z');
      let previousCutOver: string | undefined;
      const user = { _id: new Types.ObjectId() };

      beforeEach(() => {
        previousCutOver = process.env.PAID_ONLY_WITHDRAW_FROM;
        delete process.env.PAID_ONLY_WITHDRAW_FROM;
        userModel.exists.mockResolvedValue(user);
        feeRateModel.findOne.mockReturnValue({
          exec: jest.fn().mockResolvedValue({ system: 30, max_cap: 1000 }),
        });
        mockConvertToUSD.mockResolvedValue({ usdAmount: 0 });
        mockConvertToTHB.mockResolvedValue({ amount: 0 });
      });

      afterEach(() => {
        if (previousCutOver === undefined) {
          delete process.env.PAID_ONLY_WITHDRAW_FROM;
        } else {
          process.env.PAID_ONLY_WITHDRAW_FROM = previousCutOver;
        }
      });

      function thb(
        id: string,
        status: string,
        payoutNew: number,
        extra: Record<string, unknown> = {},
      ): Record<string, unknown> {
        return {
          _id: id,
          conversion_id: id,
          conversion_status: status,
          currency: 'THB',
          offer_name: 'Shopee TH - CPS',
          payoutNew,
          ...extra,
        };
      }

      function waiting(extra: Record<string, unknown> = {}) {
        return {
          conversion_status: 'approved',
          source: 'involve',
          offer_name: 'Shopee TH - CPS',
          datetime_conversion: AFTER,
          partner_approved_at: AFTER,
          ...extra,
        };
      }

      async function run(rows: Record<string, unknown>[]) {
        conversionModel.aggregate.mockReturnValue({
          exec: jest.fn().mockResolvedValue(rows),
        });
        return service.getConversationAllPage(
          { page: 1, limit: 10 } as never,
          user._id.toString(),
        );
      }

      function statusById(rows: unknown): Record<string, unknown> {
        return Object.fromEntries(
          (rows as Record<string, unknown>[]).map((row) => [
            row.conversion_id,
            row.conversion_status,
          ]),
        );
      }

      function pipeline(): Array<Record<string, any>> {
        return conversionModel.aggregate.mock.calls[0][0];
      }

      it('getConversationAllPage > given processing, reversed, declined and cancelled rows > then the member reads pending or rejected and the totals follow', async () => {
        const result = await run([
          thb('c-approved', 'approved', 100),
          thb('c-pending', 'pending', 9),
          thb('c-processing', 'processing', 4),
          thb('c-reversed', 'reversed', 6),
          thb('c-declined', 'declined', 8),
          thb('c-cancelled', 'cancelled', 1),
        ]);

        expect(statusById(result.data)).toEqual({
          'c-approved': 'approved',
          'c-pending': 'pending',
          'c-processing': 'pending',
          'c-reversed': 'rejected',
          'c-declined': 'rejected',
          'c-cancelled': 'rejected',
        });
        expect(result.totalTHB.pending).toBe(13);
        expect(result.totalTHB.approved).toBe(100);
      });

      it('getConversationAllPage > given a hold the team can still release > then it reads pending and counts as pending, a hold no release can pay reads pending too, and a hold the shop rejected reads rejected (no On hold, owner rule D1)', async () => {
        const result = await run([
          thb('c-held', 'quarantined', 40, {
            member_hold: {
              flag_reason: 'unmatched_attribution',
              original_conversion_status: 'approved',
            },
          }),
          thb('c-compensated', 'quarantined', 7, {
            member_hold: {
              flag_reason: 'order_compensated',
              original_conversion_status: 'approved',
            },
          }),
          thb('c-refused', 'quarantined', 3, {
            member_hold: {
              flag_reason: 'unmatched_attribution',
              original_conversion_status: 'rejected',
            },
          }),
        ]);

        expect(statusById(result.data)).toEqual({
          'c-held': 'pending',
          'c-compensated': 'pending',
          'c-refused': 'rejected',
        });
        expect(result.totalTHB.pending).toBe(47);
        expect(result.totalTHB.approved).toBe(0);
      });

      it('getConversationAllPage > given the switch 1 and a held (flagged) approved order > then it reads pending (no On hold, owner rule D1) and leaves the approved total, unless its take-back line is open (#3108 item 4)', async () => {
        const previousSwitch = process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED;
        process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED = '1';
        try {
          const result = await run([
            thb('c-held', 'approved', 40, {
              member_hold: {
                flagged: true,
                flag_reason: 'missing_merchant_id',
              },
            }),
            thb('c-take-back', 'approved', 7, {
              member_hold: { flagged: true, partner_reversal_open_at: AFTER },
            }),
            thb('c-clean', 'approved', 100, { member_hold: {} }),
          ]);

          expect(statusById(result.data)).toEqual({
            'c-held': 'pending',
            'c-take-back': 'approved',
            'c-clean': 'approved',
          });
          expect(result.totalTHB.approved).toBe(107);
          expect(result.totalTHB.pending).toBe(40);
          for (const row of result.data) {
            expect(row).not.toHaveProperty('member_hold');
          }
        } finally {
          if (previousSwitch === undefined) {
            delete process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED;
          } else {
            process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED = previousSwitch;
          }
        }
      });

      it('getConversationAllPage > given the switch unset or false > then a held (flagged) approved order reads approved and stays in the approved total, as before (#3108 item 4)', async () => {
        const previousSwitch = process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED;
        try {
          for (const value of [undefined, 'false']) {
            if (value === undefined) {
              delete process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED;
            } else {
              process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED = value;
            }
            const result = await run([
              thb('c-held', 'approved', 40, {
                member_hold: {
                  flagged: true,
                  flag_reason: 'missing_merchant_id',
                },
              }),
              thb('c-clean', 'approved', 100, { member_hold: {} }),
            ]);

            expect(statusById(result.data)).toEqual({
              'c-held': 'approved',
              'c-clean': 'approved',
            });
            expect(result.totalTHB.approved).toBe(140);
          }
        } finally {
          if (previousSwitch === undefined) {
            delete process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED;
          } else {
            process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED = previousSwitch;
          }
        }
      });

      it('getConversationAllPage > given the cut-over > then an Involve order approved after it and not yet paid reads pending and leaves the approved total', async () => {
        process.env.PAID_ONLY_WITHDRAW_FROM = CUT_OVER;

        const result = await run([
          thb('c-waiting', 'approved', 40, {
            member_hold: {},
            member_paid_only: waiting(),
          }),
          thb('c-paid', 'approved', 100, {
            member_hold: {},
            member_paid_only: waiting({ partner_paid_at: AFTER }),
          }),
          thb('c-legacy-paid', 'approved', 20, {
            member_hold: {},
            member_paid_only: waiting({ conversion_status: 'paid' }),
          }),
        ]);

        expect(statusById(result.data)).toEqual({
          'c-waiting': 'pending',
          'c-paid': 'approved',
          'c-legacy-paid': 'approved',
        });
        expect(result.totalTHB.approved).toBe(120);
        expect(result.totalTHB.pending).toBe(40);
      });

      it('getConversationAllPage > given the cut-over unset > then an approved order reads approved and no paid-only fact is projected', async () => {
        const result = await run([
          thb('c-waiting', 'approved', 40, {
            member_hold: {},
            member_paid_only: waiting(),
          }),
          thb('c-paid', 'approved', 100, {
            member_hold: {},
            member_paid_only: waiting({ partner_paid_at: AFTER }),
          }),
          thb('c-legacy-paid', 'approved', 20, {
            member_hold: {},
            member_paid_only: waiting({ conversion_status: 'paid' }),
          }),
        ]);

        expect(statusById(result.data)).toEqual({
          'c-waiting': 'approved',
          'c-paid': 'approved',
          'c-legacy-paid': 'approved',
        });
        expect(result.totalTHB.approved).toBe(160);
        expect(pipeline()[1].$addFields).toEqual({
          member_hold: {
            flag_reason: '$flag_reason',
            release_refused_reason: '$raw.release_refused_reason',
            hold_release: '$hold_release',
            flagged: '$flagged',
            partner_reversal_open_at: '$partner_reversal_open_at',
            original_conversion_status: '$raw.original_conversion_status',
          },
        });
        const project = pipeline().find((s) => '$project' in s).$project;
        expect(project.member_hold).toBe(1);
        expect(project).not.toHaveProperty('member_paid_only');
      });

      it('getConversationAllPage > given the cut-over > then the facts are read before the status is rewritten and never leave the service', async () => {
        process.env.PAID_ONLY_WITHDRAW_FROM = CUT_OVER;

        const result = await run([
          thb('c-waiting', 'approved', 40, {
            member_hold: {},
            member_paid_only: waiting(),
          }),
          thb('c-paid', 'approved', 100, {
            member_hold: {},
            member_paid_only: waiting({ partner_paid_at: AFTER }),
          }),
          thb('c-legacy-paid', 'approved', 20, {
            member_hold: {},
            member_paid_only: waiting({ conversion_status: 'paid' }),
          }),
          thb('c-held', 'quarantined', 40, {
            member_hold: {
              flag_reason: 'unmatched_attribution',
              original_conversion_status: 'approved',
            },
          }),
        ]);

        expect(pipeline()[0]).toHaveProperty('$match');
        expect(pipeline()[1]).toEqual({
          $addFields: {
            member_hold: {
              flag_reason: '$flag_reason',
              release_refused_reason: '$raw.release_refused_reason',
              hold_release: '$hold_release',
              flagged: '$flagged',
              partner_reversal_open_at: '$partner_reversal_open_at',
              original_conversion_status: '$raw.original_conversion_status',
            },
            member_paid_only: {
              conversion_status: '$conversion_status',
              source: '$source',
              offer_name: '$offer_name',
              quest_synthetic_reward: '$quest_synthetic_reward',
              datetime_conversion: '$datetime_conversion',
              partner_status: '$partner_status',
              partner_paid_at: '$partner_paid_at',
              partner_approved_at: '$partner_approved_at',
              partner_reversal_open_at: '$partner_reversal_open_at',
            },
          },
        });
        expect(
          pipeline().findIndex(
            (s) => s.$addFields && 'conversion_status' in s.$addFields,
          ),
        ).toBe(2);
        const project = pipeline().find((s) => '$project' in s).$project;
        expect(project.member_hold).toBe(1);
        expect(project.member_paid_only).toBe(1);
        for (const row of result.data) {
          expect(row).not.toHaveProperty('member_hold');
          expect(row).not.toHaveProperty('member_paid_only');
        }
      });

      it('getConversationAllPage > given a reversed order with no note > then it reads rejected and keeps the reason its own word gives', async () => {
        const result = await run([
          thb('c-reversed', 'reversed', 6, { offer_name_display: 'Shopee' }),
        ]);

        expect(result.data[0]).toEqual(
          expect.objectContaining({
            conversion_status: 'rejected',
            rejection_reason_type: 'cancelled_or_returned',
            rejection_brand: 'Shopee',
          }),
        );
      });
    });
  });

  // ---------------------------------------------------------------------------
  // findAll — Involve catalog sync (H2). Two latent hazards:
  //  a) the per-offer upsert filtered on offer_id alone, so an Optimise/manual
  //     doc sharing a numeric offer_id could be clobbered; it must be scoped to
  //     source and stamp source:'involve' on write.
  //  b) the stale-disable loop ran one updateOne({ offer_id: { $ne } }) PER id,
  //     each disabling ONE ARBITRARY non-matching doc — a pre-existing bug that
  //     could disable live/in-sync offers. It must be a single updateMany scoped
  //     to source with offer_id $nin ids.
  // ---------------------------------------------------------------------------
  describe('findAll (Involve catalog sync, H2)', () => {
    function primeFindAll() {
      offerModel.updateMany = jest.fn().mockResolvedValue({});
      offerModel.aggregate.mockResolvedValue([]);
      offerModel.find.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([]),
      });
      jest.spyOn(service, 'getOfferAll').mockResolvedValue({
        data: {
          data: [
            { offer_id: 1, offer_name: 'a' },
            { offer_id: 2, offer_name: 'b' },
          ],
          nextPage: null,
        },
      } as never);
    }

    it('findAll > writes only commercial data and private discovery metadata', async () => {
      primeFindAll();
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      jest.spyOn(service, 'getOfferAll').mockResolvedValue({
        data: {
          data: [
            {
              offer_id: 1,
              merchant_id: 77,
              offer_name: 'Partner campaign name',
              description: 'Partner campaign copy',
              tracking_link: 'https://partner.example/track',
              preview_url: 'https://partner.example/store',
              currency: 'THB',
              commissions: [{ Commission: '5%' }],
              logo: 'https://partner.example/logo.png',
              banner: 'https://partner.example/banner.png',
              categories: 'Travel',
              status: 'approved',
              disabled: false,
            },
          ],
          nextPage: null,
        },
      } as never);

      await expect(service.findAll()).resolves.toHaveLength(1);

      const [filter, update, options] = offerModel.updateOne.mock.calls[0];
      expect(filter).toEqual({
        source: { $in: ['involve', null] },
        offer_id: 1,
      });
      expect(options).toEqual({ upsert: true });
      /*
       * #1516 — `preview_url` deliberately left this $set expectation; the
       * assertion moved rather than being relaxed. It is a routing authority
       * (reviewedMerchantAuthorities falls back to it, and the mint selects it),
       * so $set-ing it on every catalog sync reverted operator-authored values
       * and routed members to the partner's stale destination. It is now seeded
       * on insert only, asserted below.
       */
      expect(update.$set).not.toHaveProperty('preview_url');
      expect(update.$setOnInsert).toEqual(
        expect.objectContaining({
          preview_url: 'https://partner.example/store',
        }),
      );
      expect(update.$set).toEqual(
        expect.objectContaining({
          source: 'involve',
          sync_mode: 'managed',
          currency: 'THB',
          commissions: [{ Commission: '5%' }],
          partner_last_sync_state: 'succeeded',
        }),
      );
      // A sync never changes availability on a stored row: it is seeded on
      // insert only, so a hidden programme stays hidden through a resync.
      expect(update.$set).not.toHaveProperty('partner_availability');
      // #1331 — tracking_link is admin-owned: seeded on insert, never $set over
      // an existing offer, so a resync cannot revert an operator's manual URL.
      expect(update.$set).not.toHaveProperty('tracking_link');
      expect(update.$setOnInsert).toEqual(
        expect.objectContaining({
          offer_id: 1,
          merchant_id: 77,
          provider_external_id: '1',
          tracking_link: 'https://partner.example/track',
          partner_display_name: 'Partner campaign name',
          partner_description: 'Partner campaign copy',
          status: 'pending_review',
          disabled: true,
          partner_availability: 'available',
        }),
      );
      for (const field of [
        'offer_name',
        'description',
        'categories',
        'status',
        'disabled',
        'logo',
        'banner',
        'logo_asset',
        'banner_asset',
      ]) {
        expect(update.$set).not.toHaveProperty(field);
      }
      for (const field of [
        'offer_name',
        'description',
        'categories',
        'logo',
        'banner',
        'logo_asset',
        'banner_asset',
      ]) {
        expect(update.$setOnInsert).not.toHaveProperty(field);
      }
      expect(
        categoryIntegrity.withInvolveCategoryAssignment,
      ).not.toHaveBeenCalled();
      expect(categoryModel.updateOne).not.toHaveBeenCalled();
    });

    it('findAll > scopes every upsert to its source and never rewrites an existing admin decision', async () => {
      primeFindAll();

      await service.findAll();

      const upsertCalls = offerModel.updateOne.mock.calls.filter(
        (call) => call[2] && call[2].upsert === true,
      );
      expect(upsertCalls).toHaveLength(2);
      for (const [filter, update] of upsertCalls) {
        expect(filter.source).toEqual({ $in: ['involve', null] });
        expect(filter.offer_id).toBeDefined();
        expect(update.$set.source).toBe('involve');
        expect(update.$set).not.toHaveProperty('disabled');
        expect(update.$set).not.toHaveProperty('status');
        expect(update.$set).not.toHaveProperty('categories');
      }
    });

    /*
     * #3112 — "Not for us" (admin reject) must survive every sync: the feed
     * still lists the programme, but status and disabled are insert-only, so
     * the stored rejection stands. Applied with real upsert semantics against
     * a stored row rather than by reading the update shape.
     */
    it('findAll > a programme rejected as "Not for us" stays rejected and off through a resync', async () => {
      primeFindAll();
      const rejected: Record<string, unknown> = {
        _id: new Types.ObjectId(),
        source: 'involve',
        offer_id: 1,
        merchant_id: 77,
        status: 'rejected',
        disabled: true,
        rejection_reason: 'Not for us',
        reviewed_by: 'admin-1',
      };
      const store: Record<string, unknown>[] = [rejected];
      const matches = (
        filter: Record<string, unknown>,
        row: Record<string, unknown>,
      ): boolean =>
        Object.entries(filter).every(([key, condition]) => {
          if (key === '$or') {
            return (condition as Record<string, unknown>[]).some((arm) =>
              matches(arm, row),
            );
          }
          if (
            condition &&
            typeof condition === 'object' &&
            '$in' in condition
          ) {
            // Mongo: `$in: [null]` also matches a missing field.
            return (condition as { $in: unknown[] }).$in.includes(
              row[key] ?? null,
            );
          }
          return row[key] === condition;
        });
      offerModel.updateOne = jest.fn(
        async (
          filter: Record<string, unknown>,
          update: {
            $set?: Record<string, unknown>;
            $setOnInsert?: Record<string, unknown>;
          },
          options?: { upsert?: boolean },
        ) => {
          const row = store.find((candidate) => matches(filter, candidate));
          if (row) {
            Object.assign(row, update.$set);
            return { matchedCount: 1, upsertedCount: 0 };
          }
          if (options?.upsert) {
            store.push({
              source: 'involve',
              offer_id: filter.offer_id,
              ...update.$setOnInsert,
              ...update.$set,
            });
            return { matchedCount: 0, upsertedCount: 1 };
          }
          return { matchedCount: 0, upsertedCount: 0 };
        },
      );
      jest.spyOn(service, 'getOfferAll').mockResolvedValue({
        data: {
          data: [
            // The partner lists it as live; that must not undo the rejection.
            { offer_id: 1, merchant_id: 77, offer_name: 'Rejected campaign' },
            { offer_id: 2, merchant_id: 88, offer_name: 'New campaign' },
          ],
          nextPage: null,
        },
      } as never);

      await service.findAll();

      expect(rejected).toMatchObject({
        status: 'rejected',
        disabled: true,
        rejection_reason: 'Not for us',
        reviewed_by: 'admin-1',
        // Commercial refresh still lands on the row.
        partner_last_sync_state: 'succeeded',
      });
      // The relink pass only reads live catalogue rows, so it cannot claim it.
      expect(offerModel.find.mock.calls[0][0]).toMatchObject({
        status: { $nin: ['pending_review', 'rejected'] },
      });
      // A newly seen programme is still born waiting for review.
      expect(store.find((row) => row.offer_id === 2)).toMatchObject({
        status: 'pending_review',
        disabled: true,
      });
    });

    it('findAll > ignores partner logos, banners, and R2 proof fields completely', async () => {
      primeFindAll();
      jest.spyOn(service, 'getOfferAll').mockResolvedValue({
        data: {
          data: [
            {
              offer_id: 1,
              merchant_id: 77,
              offer_name: 'Provider wants to replace presentation',
              logo: 'https://img.involve.asia/logo.png',
              logo_desktop: 'https://img.involve.asia/desktop.png',
              logo_circle: 'https://img.involve.asia/circle.png',
              banner: 'https://img.involve.asia/banner.png',
              banner_mobile: 'https://img.involve.asia/banner-mobile.png',
              logo_asset: { url: 'https://img.involve.asia/logo.png' },
              banner_asset: { url: 'https://img.involve.asia/banner.png' },
            },
          ],
          nextPage: null,
        },
      } as never);

      await service.findAll();

      const update = offerModel.updateOne.mock.calls[0]?.[1];
      for (const field of [
        'logo',
        'logo_desktop',
        'logo_mobile',
        'logo_circle',
        'logo_asset',
        'banner',
        'banner_mobile',
        'banner_asset',
      ]) {
        expect(update.$set).not.toHaveProperty(field);
        expect(update.$setOnInsert).not.toHaveProperty(field);
      }
      // #3982: findOne is the commercial before-read only — never a media copy.
      expect(offerModel.findOne).toHaveBeenCalled();
      expect(
        offerModel.findOne.mock.results[0]?.value.select,
      ).toHaveBeenCalledWith(expect.stringContaining('commissions'));
      expect(
        offerModel.findOne.mock.results[0]?.value.select,
      ).toHaveBeenCalledWith(expect.not.stringMatching(/\blogo\b|\bbanner\b/));
    });

    it('findAll > marks missing campaigns unavailable without disabling or unpublishing them', async () => {
      primeFindAll();

      await service.findAll();

      expect(offerModel.updateMany).toHaveBeenCalledTimes(1);
      const [filter, update, options] = offerModel.updateMany.mock.calls[0];
      expect(filter).toEqual({
        source: { $in: ['involve', null] },
        offer_id: { $nin: [1, 2] },
        $nor: [{ provider_offer_id: { $in: [1, 2] } }],
        tracking_liveness_skip_auto_hide: { $ne: true },
      });
      expect(options).toEqual({ session: { id: 'integrity-session' } });
      expect(update.$set).toEqual(
        expect.objectContaining({
          partner_availability: 'unavailable',
          partner_last_sync_state: 'succeeded',
          partner_last_sync_error: null,
          partner_last_synced_at: expect.any(Date),
        }),
      );
      expect(update.$set).not.toHaveProperty('disabled');
      expect(update.$set).not.toHaveProperty('status');
      expect(update.$set).not.toHaveProperty('type');
      expect(
        categoryIntegrity.withIntegrityMutationWithTx,
      ).toHaveBeenCalledTimes(1);
    });

    it('findAll > given a live brand whose Involve id moved > then retargets tracking on that card and does not insert a second brand', async () => {
      primeFindAll();
      const catalogId = new Types.ObjectId();
      offerModel.find.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([
          {
            _id: catalogId,
            offer_id: 4216,
            merchant_id: 103062,
            offer_name: 'Trip.com - CPS',
            preview_url: 'https://www.trip.com/index',
          },
        ]),
      });
      jest.spyOn(service, 'getOfferAll').mockResolvedValue({
        data: {
          data: [
            {
              offer_id: 5103,
              merchant_id: 103949,
              offer_name: 'Trip.com - CPS',
              preview_url: 'https://www.trip.com/index',
              tracking_link:
                'https://invl.app/aff_m?offer_id=103949&aff_id=23854&source=ia_api_offer',
              commissions: [{ Hotel: '3.92%' }],
            },
          ],
          nextPage: null,
        },
      } as never);

      await service.findAll();

      const relink = offerModel.updateOne.mock.calls.find((call: unknown[]) =>
        (call[0] as { _id?: Types.ObjectId })._id?.equals?.(catalogId),
      );
      expect(relink?.[1].$set).toEqual(
        expect.objectContaining({
          tracking_link:
            'https://invl.app/aff_m?offer_id=103949&aff_id=23854&source=ia_api_offer',
          provider_offer_id: 5103,
          provider_merchant_id: 103949,
        }),
      );
      expect(relink?.[1].$set).not.toHaveProperty('offer_name');
      expect(relink?.[1].$set).not.toHaveProperty('offer_id');
      expect(relink?.[1].$set).not.toHaveProperty('disabled');
      expect(relink?.[2]?.upsert).toBeUndefined();

      const upsertNewBrand = offerModel.updateOne.mock.calls.filter(
        (call: unknown[]) =>
          (call[2] as { upsert?: boolean } | undefined)?.upsert === true,
      );
      expect(upsertNewBrand).toHaveLength(0);

      const commercialRefresh = offerModel.updateOne.mock.calls.find(
        (call: unknown[]) =>
          Boolean((call[0] as { $or?: unknown }).$or) &&
          (call[1] as { $set?: { commissions?: unknown } }).$set?.commissions,
      );
      expect(commercialRefresh?.[1].$set).toEqual(
        expect.objectContaining({
          commissions: [{ Hotel: '3.92%' }],
        }),
      );
      expect(commercialRefresh?.[1].$set).not.toHaveProperty(
        'partner_availability',
      );
      expect(commercialRefresh?.[1].$set).not.toHaveProperty('tracking_link');
    });

    it('findAll > given an unavailable brand still listed in the feed > then refreshes commercial fields without unhiding it', async () => {
      primeFindAll();
      offerModel.find.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([
          {
            _id: new Types.ObjectId(),
            offer_id: 3317,
            merchant_id: 102163,
            offer_name: 'Double A Thailand',
            partner_availability: 'unavailable',
          },
        ]),
      });
      jest.spyOn(service, 'getOfferAll').mockResolvedValue({
        data: {
          data: [
            {
              offer_id: 3317,
              merchant_id: 102163,
              offer_name: 'Double A Thailand',
              commissions: [{ Commission: '4%' }],
            },
          ],
          nextPage: null,
        },
      } as never);

      await service.findAll();

      const commercial = offerModel.updateOne.mock.calls.find(
        (call: unknown[]) =>
          (call[0] as { offer_id?: number }).offer_id === 3317,
      );
      expect(commercial?.[1].$set).toEqual(
        expect.objectContaining({
          commissions: [{ Commission: '4%' }],
        }),
      );
      expect(commercial?.[1].$set).not.toHaveProperty('partner_availability');
      expect(commercial?.[1].$set).not.toHaveProperty('disabled');
      expect(commercial?.[1].$set).not.toHaveProperty('status');
    });

    it('findAll > given a hidden brand whose Involve id moved > then retargets tracking and keeps the brand hidden', async () => {
      primeFindAll();
      const catalogId = new Types.ObjectId();
      offerModel.find.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([
          {
            _id: catalogId,
            offer_id: 4216,
            merchant_id: 103062,
            offer_name: 'Trip.com - CPS',
            preview_url: 'https://www.trip.com/index',
            partner_availability: 'unavailable',
          },
        ]),
      });
      jest.spyOn(service, 'getOfferAll').mockResolvedValue({
        data: {
          data: [
            {
              offer_id: 5103,
              merchant_id: 103949,
              offer_name: 'Trip.com - CPS',
              preview_url: 'https://www.trip.com/index',
              tracking_link:
                'https://invl.app/aff_m?offer_id=103949&aff_id=23854&source=ia_api_offer',
              commissions: [{ Hotel: '3.92%' }],
            },
          ],
          nextPage: null,
        },
      } as never);

      await service.findAll();

      // The relink repairs the link and claims the id, but the sync may not
      // revive the hidden row: the relink write leaves availability alone.
      const relink = offerModel.updateOne.mock.calls.find((call: unknown[]) =>
        (call[0] as { _id?: Types.ObjectId })._id?.equals?.(catalogId),
      );
      expect(relink?.[1].$set).toEqual(
        expect.objectContaining({ provider_offer_id: 5103 }),
      );
      expect(relink?.[1].$set).not.toHaveProperty('partner_availability');

      // The claimed write refreshes commercial data on the card and leaves
      // availability alone, so the brand stays hidden.
      const commercialRefresh = offerModel.updateOne.mock.calls.find(
        (call: unknown[]) =>
          Boolean((call[0] as { $or?: unknown }).$or) &&
          (call[1] as { $set?: { commissions?: unknown } }).$set?.commissions,
      );
      expect(commercialRefresh?.[1].$set).toEqual(
        expect.objectContaining({ commissions: [{ Hotel: '3.92%' }] }),
      );
      expect(commercialRefresh?.[1].$set).not.toHaveProperty(
        'partner_availability',
      );
      // No update call in the sync makes a hidden row live. The missing-from-feed
      // sweep may hide a programme ('unavailable'), but no write sets 'available'
      // or 'unknown' (#4108).
      const revives = [
        ...offerModel.updateOne.mock.calls,
        ...offerModel.updateMany.mock.calls,
      ].filter((call: unknown[]) => {
        const set = (call[1] as { $set?: { partner_availability?: unknown } })
          ?.$set;
        return (
          set?.partner_availability !== undefined &&
          set.partner_availability !== 'unavailable'
        );
      });
      expect(revives).toEqual([]);
    });

    it('findAll > given a programme switched off that the catalogue read does not return > then the upsert writes availability on insert only', async () => {
      primeFindAll();
      jest.spyOn(service, 'getOfferAll').mockResolvedValue({
        data: {
          data: [
            { offer_id: 1, merchant_id: 77, offer_name: 'Partner campaign' },
          ],
          nextPage: null,
        },
      } as never);

      await service.findAll();

      // A switched-off or unapproved row is missing from the catalogue read, so
      // its id is never claimed and the upsert matches the stored row. Mongo
      // applies $setOnInsert only on insert, so availability must not be in $set.
      const upsert = offerModel.updateOne.mock.calls.find(
        (call: unknown[]) =>
          (call[2] as { upsert?: boolean } | undefined)?.upsert === true,
      );
      expect(upsert?.[1].$set).toEqual(
        expect.objectContaining({ partner_last_sync_state: 'succeeded' }),
      );
      expect(upsert?.[1].$set).not.toHaveProperty('partner_availability');
      expect(upsert?.[1].$setOnInsert).toEqual(
        expect.objectContaining({
          partner_availability: 'available',
          status: 'pending_review',
          disabled: true,
        }),
      );
    });

    it('findAll > given a live brand whose tracking hop is Involve paused > then hides that brand', async () => {
      primeFindAll();
      const catalogId = new Types.ObjectId();
      offerModel.find.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([
          {
            _id: catalogId,
            offer_id: 3317,
            merchant_id: 102163,
            offer_name: 'Double A Thailand',
            tracking_link:
              'https://invl.me/aff_m?offer_id=102163&aff_id=23854&source=ia_api_offer',
            partner_availability: 'unknown',
          },
        ]),
      });
      jest.spyOn(service, 'getOfferAll').mockResolvedValue({
        data: {
          data: [
            {
              offer_id: 3317,
              merchant_id: 102163,
              offer_name: 'Double A Thailand',
              commissions: [{ Commission: '4%' }],
            },
          ],
          nextPage: null,
        },
      } as never);
      mockedAxios.get = jest.fn().mockResolvedValue({
        status: 200,
        headers: {},
        data: '<title>Double A Thailand is not available - Special Offer for You!</title>',
      });

      await service.findAll();

      const hide = offerModel.updateOne.mock.calls.find(
        (call: unknown[]) =>
          (call[0] as { _id?: Types.ObjectId })._id?.equals?.(catalogId) &&
          (call[1] as { $set?: { partner_availability?: string } }).$set
            ?.partner_availability === 'unavailable',
      );
      expect(hide?.[1].$set).toEqual(
        expect.objectContaining({
          partner_availability: 'unavailable',
          tracking_hop_class: 'paused_interstitial',
        }),
      );
      expect(hide?.[1].$set).not.toHaveProperty('disabled');
      expect(hide?.[1].$set).not.toHaveProperty('status');
    });

    it('findAll > given a tracking hop that remaps Involve identity > then does not hide the brand', async () => {
      primeFindAll();
      const catalogId = new Types.ObjectId();
      offerModel.find.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([
          {
            _id: catalogId,
            offer_id: 4216,
            merchant_id: 103062,
            offer_name: 'Trip.com - CPS',
            tracking_link: 'https://invl.me/aff_m?offer_id=103062',
            partner_availability: 'unknown',
          },
        ]),
      });
      mockedAxios.get = jest.fn().mockResolvedValue({
        status: 302,
        headers: {
          location:
            'https://invl.app/aff_c?offer_id=103949&previous_offer_id=103062',
        },
        data: '',
      });

      await service.findAll();

      const hide = offerModel.updateOne.mock.calls.find(
        (call: unknown[]) =>
          (call[0] as { _id?: Types.ObjectId })._id?.equals?.(catalogId) &&
          (call[1] as { $set?: { partner_availability?: string } }).$set
            ?.partner_availability === 'unavailable',
      );
      expect(hide).toBeUndefined();
      const hop = offerModel.updateOne.mock.calls.find(
        (call: unknown[]) =>
          (call[0] as { _id?: Types.ObjectId })._id?.equals?.(catalogId) &&
          (call[1] as { $set?: { tracking_hop_class?: string } }).$set
            ?.tracking_hop_class === 'identity_remap',
      );
      expect(hop).toBeDefined();
    });

    it('findAll > given no valid provider offers > never runs a $nin:[] availability pass', async () => {
      primeFindAll();
      offerModel.updateMany = jest.fn().mockResolvedValue({});
      jest.spyOn(service, 'getOfferAll').mockResolvedValue({
        data: {
          data: [
            { offer_id: 0, merchant_id: 1 },
            { offer_id: 'bad', merchant_id: 1 },
          ],
          nextPage: null,
        },
      } as never);

      await service.findAll();

      expect(offerModel.updateOne).not.toHaveBeenCalled();
      expect(offerModel.updateMany).not.toHaveBeenCalled();
    });
  });

  // The admin "Auto applying with N% fee" button routes here via
  // InvolveAffiliateProvider.refreshOffer, and commission-management's
  // mergePartnerFeed PERSISTS whatever comes back onto the brand being edited.
  // Unlike Optimise/Accesstrade — which look a campaign up by id
  // (GET /campaigns/{id}) — Involve has no single-offer endpoint, so this reads
  // the LIST endpoint POST /offers/all with `limit: 1` and takes row [0]. If
  // upstream ignores or mishandles the `offer_id` filter, row [0] is simply the
  // first offer of the whole approved/active/CPS catalogue — the SAME row for
  // every brand — and its commissions get written into every brand an admin
  // clicks the button on.
  describe('findOfferByOfferId', () => {
    beforeEach(() => {
      cache.get.mockResolvedValue('token-involve');
    });

    // Two tests below shrink the catalogue-read timeout so the timeout path is
    // reachable without waiting out the real budget. Capture the real value
    // rather than re-typing it: a hardcoded restore silently installs a stale
    // budget for every later test if the constant is ever retuned.
    const realOfferIndexTimeoutMs = InvolveService.OFFER_INDEX_FETCH_TIMEOUT_MS;
    afterEach(() => {
      (InvolveService as any).OFFER_INDEX_FETCH_TIMEOUT_MS =
        realOfferIndexTimeoutMs;
    });

    it('offer index > given the read pages sequentially > then the whole-read budget exceeds one page allowance', () => {
      // The catalogue is read page by page, each page bounded by
      // PROVIDER_TIMEOUT_MS. A whole-read deadline at or below one page's
      // allowance is unmeetable by construction: it fires on healthy reads.
      // This was 15_000 against a 20_000 page timeout and produced the
      // GoGoTrack audit's 25 false `identity unproven` verdicts.
      expect(InvolveService.OFFER_INDEX_FETCH_TIMEOUT_MS).toBeGreaterThan(
        PROVIDER_TIMEOUT_MS,
      );
    });

    it('offer index > given the provider never stops reporting nextPage > then paging stops at the cap instead of looping forever', async () => {
      // A run that never settles never releases the coalescing guard, wedging
      // every later caller for the lifetime of the process.
      mockedAxios.post.mockResolvedValue({
        data: { data: { data: [{ offer_id: 85 }], nextPage: true } },
      } as never);

      const rows = await service.fetchInvolveCommercialOffers();

      expect(mockedAxios.post).toHaveBeenCalledTimes(
        InvolveService.OFFER_INDEX_MAX_PAGES,
      );
      expect(rows).toHaveLength(InvolveService.OFFER_INDEX_MAX_PAGES);
    });

    it('findOfferByOfferId > given the upstream row is a different offer > then returns null instead of the wrong merchant', async () => {
      mockedAxios.post.mockResolvedValue({
        data: {
          data: {
            data: [
              {
                offer_id: 999,
                offer_name: 'Some other merchant',
                commissions: [{ Commission: '2.80%' }],
              },
            ],
          },
        },
      } as never);

      await expect(service.findOfferByOfferId(1234)).resolves.toBeNull();
    });

    it('findOfferByOfferId > given the upstream row is the requested offer > then returns that row', async () => {
      mockedAxios.post.mockResolvedValue({
        data: {
          data: {
            data: [
              {
                offer_id: 1234,
                offer_name: 'The requested merchant',
                commissions: [{ Commission: '6.50%' }],
              },
            ],
          },
        },
      } as never);

      await expect(service.findOfferByOfferId(1234)).resolves.toMatchObject({
        offer_id: 1234,
        commissions: [{ Commission: '6.50%' }],
      });
    });

    // #2881 gap 1 — the daily refresh must tell "Involve is down" from "the
    // offer is gone". Default callers keep the swallow-to-null contract.
    it('findOfferByOfferId > given throwOnRequestError and the catalogue read fails > then throws instead of returning null', async () => {
      mockedAxios.post.mockRejectedValue(new Error('socket hang up'));

      await expect(
        service.findOfferByOfferId(1234, { throwOnRequestError: true }),
      ).rejects.toThrow('socket hang up');
    });

    it('findOfferByOfferId > given throwOnRequestError and the catalogue lacks the offer > then returns null', async () => {
      mockedAxios.post.mockResolvedValue({
        data: { data: { data: [{ offer_id: 85 }] } },
      } as never);

      await expect(
        service.findOfferByOfferId(1234, { throwOnRequestError: true }),
      ).resolves.toBeNull();
    });

    it('findOfferByOfferId > given the catalogue read fails and no option > then still returns null', async () => {
      mockedAxios.post.mockRejectedValue(new Error('socket hang up'));

      await expect(service.findOfferByOfferId(1234)).resolves.toBeNull();
    });

    // THE REGRESSION THE TWO TESTS ABOVE COULD NOT CATCH.
    //
    // Both of them mock a response whose row[0] IS the requested offer — i.e. they
    // simulate a provider that honours the `offer_id` filter. It does not. Verified
    // against the live API on 2026-08-11: `/offers/all` ignores its `filter` object
    // entirely, so row[0] is always the numerically-first offer of the catalogue.
    //
    // Against the old implementation this test fails: it took row[0], saw offer 85,
    // rejected it on the identity guard, and returned null — for every offer, every
    // time. That silence is why the admin commission fetch-best had quietly stopped
    // refreshing anything and the GoGoTrack mapping audit reported all 29 candidate
    // brands as "identity unproven", which read as a supply problem and was not one.
    it('findOfferByOfferId > given the provider ignores the offer_id filter and returns a whole page > then still finds the requested offer', async () => {
      mockedAxios.post.mockResolvedValue({
        data: {
          data: {
            // Shaped like the real catalogue: ascending offer_id, requested offer
            // nowhere near index 0.
            data: [
              { offer_id: 85, offer_name: 'Poplook (MY)' },
              { offer_id: 204, offer_name: 'Bus Online Ticket' },
              { offer_id: 1234, offer_name: 'The requested merchant' },
              { offer_id: 4341, offer_name: 'Central (TH) - CPS' },
            ],
          },
        },
      } as never);

      await expect(service.findOfferByOfferId(1234)).resolves.toMatchObject({
        offer_id: 1234,
        offer_name: 'The requested merchant',
      });
    });

    it('findOfferByOfferId > given the catalogue spans pages > then follows nextPage before concluding an offer is absent', async () => {
      // A single-page read would report the offer missing, which is the same false
      // negative in a different disguise.
      mockedAxios.post
        .mockResolvedValueOnce({
          data: { data: { data: [{ offer_id: 85 }], nextPage: 2 } },
        } as never)
        .mockResolvedValueOnce({
          data: { data: { data: [{ offer_id: 4341 }] } },
        } as never);

      await expect(service.findOfferByOfferId(4341)).resolves.toMatchObject({
        offer_id: 4341,
      });
    });

    it('findOfferByOfferId > given repeated lookups > then pages the catalogue once, not per lookup', async () => {
      // The GoGoTrack audit calls this 29 times in a loop. Without coalescing and
      // caching that is 87 provider requests for one audit.
      mockedAxios.post.mockResolvedValue({
        data: { data: { data: [{ offer_id: 85 }, { offer_id: 4341 }] } },
      } as never);

      await service.findOfferByOfferId(85);
      await service.findOfferByOfferId(4341);
      await service.findOfferByOfferId(85);

      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    });

    // THE COALESCING GUARD DID NOT SURVIVE A TIMEOUT.
    //
    // `loadOfferIndex` raced the catalogue read against OFFER_INDEX_FETCH_TIMEOUT_MS
    // and cleared `offerIndexInFlight` in a `finally` on the AWAITER. `Promise.race`
    // cancels nothing, so on timeout the paging run kept going unobserved while the
    // guard went null — and the next lookup started a SECOND full catalogue read.
    // Under the GoGoTrack mapping audit's 47 sequential lookups that compounded:
    // each abandoned read added load, which made the next read slower, which made it
    // more likely to time out. 25 of 47 lookups failed that way, each surfacing as
    // `identity unproven: provider returned no row for offer_id N` — an infra
    // timeout reported as a commercial finding about supply.
    it('findOfferByOfferId > given the catalogue read times out > then a second lookup does not start a second read', async () => {
      (InvolveService as any).OFFER_INDEX_FETCH_TIMEOUT_MS = 10;
      mockedAxios.post.mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  data: {
                    data: { data: [{ offer_id: 85 }, { offer_id: 4341 }] },
                  },
                }),
              80,
            ),
          ) as never,
      );

      await expect(service.findOfferByOfferId(85)).resolves.toBeNull();
      await expect(service.findOfferByOfferId(4341)).resolves.toBeNull();

      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    });

    // The abandoned read's rows were thrown away too: the IIFE had already rejected
    // at its `await`, so `this.offerIndexCache = ...` never ran. A timed-out read did
    // zero useful work — it paid the provider cost and discarded the result.
    it('findOfferByOfferId > given a lookup timed out > then the completed read still populates the cache', async () => {
      (InvolveService as any).OFFER_INDEX_FETCH_TIMEOUT_MS = 10;
      mockedAxios.post.mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  data: {
                    data: { data: [{ offer_id: 85 }, { offer_id: 4341 }] },
                  },
                }),
              80,
            ),
          ) as never,
      );

      await expect(service.findOfferByOfferId(85)).resolves.toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 150));

      await expect(service.findOfferByOfferId(4341)).resolves.toMatchObject({
        offer_id: 4341,
      });
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    });

    it('findOfferByOfferId > given an offer absent from the whole catalogue > then returns null', async () => {
      mockedAxios.post.mockResolvedValue({
        data: { data: { data: [{ offer_id: 85 }, { offer_id: 204 }] } },
      } as never);

      await expect(service.findOfferByOfferId(999999)).resolves.toBeNull();
    });

    // The catalogue read moved out of this method's own axios call — which carried
    // `timeout: PROVIDER_TIMEOUT_MS` — and into `getOfferAll`, which carried none.
    // A stalled provider socket would hang the operator mapping script and the
    // admin fetch-best indefinitely, where it used to fail in ten seconds.
    it('findOfferByOfferId > given the catalogue read > then bounds it with the provider timeout', async () => {
      mockedAxios.post.mockResolvedValue({
        data: { data: { data: [{ offer_id: 4341 }] } },
      } as never);

      await service.findOfferByOfferId(4341);

      expect(mockedAxios.post).toHaveBeenCalledWith(
        expect.stringContaining('/offers/all'),
        expect.anything(),
        expect.objectContaining({ timeout: 20_000 }),
      );
    });

    // `getOfferAll`'s 401 handler re-invoked itself with no arguments, so a token
    // expiring mid-paging silently re-read PAGE 1 and returned it as page 2. The
    // pager then saw page 1's `nextPage` again and asked for page 3, got page 1
    // once more — never terminating, and never reaching the offer it was sent for.
    it('findOfferByOfferId > given the token expires on page 2 > then retries page 2, not page 1', async () => {
      const unauthorized = Object.assign(new Error('Unauthenticated'), {
        response: { status: 401, data: { status_code: 401 } },
      });
      jest.spyOn(service, 'signIn').mockResolvedValue(undefined);
      mockedAxios.post
        .mockResolvedValueOnce({
          data: { data: { data: [{ offer_id: 85 }], nextPage: 2 } },
        } as never)
        .mockRejectedValueOnce(unauthorized)
        .mockResolvedValueOnce({
          data: { data: { data: [{ offer_id: 4341 }] } },
        } as never);

      await expect(service.findOfferByOfferId(4341)).resolves.toMatchObject({
        offer_id: 4341,
      });
      expect(mockedAxios.post).toHaveBeenNthCalledWith(
        3,
        expect.any(String),
        expect.objectContaining({ page: 2 }),
        expect.anything(),
      );
    });

    // The same 401 handler recursed with no bound. A credential the provider keeps
    // rejecting meant sign-in, retry, reject, forever — with the pager
    // concatenating another copy of page 1 on every turn.
    it('findOfferByOfferId > given the credential is persistently rejected > then gives up instead of paging forever', async () => {
      const unauthorized = Object.assign(new Error('Unauthenticated'), {
        response: { status: 401, data: { status_code: 401 } },
      });
      jest.spyOn(service, 'signIn').mockResolvedValue(undefined);
      let calls = 0;
      mockedAxios.post.mockImplementation((async () => {
        calls += 1;
        if (calls === 1) {
          return { data: { data: { data: [{ offer_id: 85 }], nextPage: 2 } } };
        }
        // Escape hatch so an unbounded implementation fails the call-count
        // assertion below rather than starving the event loop and hanging the
        // whole suite past Jest's timeout.
        if (calls > 20) {
          return { data: { data: { data: [] } } };
        }
        throw unauthorized;
      }) as never);

      await expect(service.findOfferByOfferId(4341)).resolves.toBeNull();
      expect(mockedAxios.post.mock.calls.length).toBeLessThanOrEqual(4);
    });
  });
  // #2885 — an admin brings in ONE brand Involve has approved, without the
  // full catalogue sync. The full sync marks every brand missing from its feed
  // unavailable and relinks identities by uniqueness across the whole feed, so
  // this path must do neither: one insert-only draft, or nothing.
  describe('importOfferFromFeed (#2885)', () => {
    const feedRow = {
      offer_id: 5120,
      merchant_id: 9120,
      offer_name: 'Makro PRO (TH)',
      description: 'Wholesale',
      tracking_link: 'https://invol.co/makro',
      preview_url: 'https://www.makro.pro',
      currency: 'THB',
      commissions: [{ Commission: '3%' }],
      countries: 'Thailand',
    };

    function primeFeed(rows: Record<string, unknown>[]) {
      offerModel.updateMany = jest.fn().mockResolvedValue({});
      return jest.spyOn(service, 'getOfferAll').mockResolvedValue({
        data: { data: rows, nextPage: null },
      } as never);
    }

    it('importOfferFromFeed > given an id that is not a positive whole number > then it refuses before any read or write', async () => {
      const getOfferAll = primeFeed([feedRow]);
      for (const bad of [0, -3, 1.5, Number.NaN]) {
        await expect(service.importOfferFromFeed(bad)).rejects.toBeInstanceOf(
          BadRequestException,
        );
      }
      expect(getOfferAll).not.toHaveBeenCalled();
      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    it('importOfferFromFeed > given admin already has the brand > then it returns that brand and writes nothing', async () => {
      const getOfferAll = primeFeed([feedRow]);
      offerModel.findOne.mockReturnValue(
        query({
          _id: new Types.ObjectId('64b000000000000000005120'),
          offer_id: 5120,
          status: 'pending_review',
          partner_display_name: 'Makro PRO (TH)',
        }),
      );

      const result = await service.importOfferFromFeed(5120);

      expect(result).toEqual({
        outcome: 'already_in_admin',
        offer: {
          _id: '64b000000000000000005120',
          offer_id: 5120,
          status: 'pending_review',
          name: 'Makro PRO (TH)',
        },
      });
      const [filter] = offerModel.findOne.mock.calls[0];
      expect(filter).toEqual({
        source: { $in: ['involve', null] },
        $or: [{ offer_id: 5120 }, { provider_offer_id: 5120 }],
      });
      expect(getOfferAll).not.toHaveBeenCalled();
      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    it('importOfferFromFeed > given Involve does not list the offer > then it says so and writes nothing', async () => {
      primeFeed([{ ...feedRow, offer_id: 1 }]);

      const error = await service.importOfferFromFeed(5120).catch((e) => e);

      expect(error).toBeInstanceOf(NotFoundException);
      expect(String(error.message)).toContain('5120');
      expect(String(error.message)).toMatch(/Involve/);
      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    it('importOfferFromFeed > given Involve cannot be reached > then it reports a retryable outage and writes nothing', async () => {
      offerModel.updateMany = jest.fn();
      jest
        .spyOn(service, 'getOfferAll')
        .mockRejectedValue(new Error('timeout of 20000ms exceeded'));

      await expect(service.importOfferFromFeed(5120)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    it('importOfferFromFeed > given an approved brand admin lacks > then it inserts exactly one review draft and touches no other brand', async () => {
      primeFeed([{ ...feedRow, offer_id: 1, offer_name: 'Other' }, feedRow]);
      offerModel.updateOne.mockResolvedValueOnce({ upsertedCount: 1 });
      const createdId = new Types.ObjectId('64b000000000000000009999');
      offerModel.findOne.mockReturnValueOnce(query(null)).mockReturnValueOnce(
        query({
          _id: createdId,
          offer_id: 5120,
          status: 'pending_review',
          partner_display_name: 'Makro PRO (TH)',
        }),
      );

      const result = await service.importOfferFromFeed(5120);

      expect(result).toEqual({
        outcome: 'imported',
        offer: {
          _id: '64b000000000000000009999',
          offer_id: 5120,
          status: 'pending_review',
          name: 'Makro PRO (TH)',
        },
      });
      expect(categoryIntegrity.withNormalWrite).toHaveBeenCalledTimes(1);
      expect(offerModel.updateOne).toHaveBeenCalledTimes(1);
      const [filter, update, options] = offerModel.updateOne.mock.calls[0];
      expect(filter).toEqual({
        source: { $in: ['involve', null] },
        offer_id: 5120,
      });
      expect(options).toEqual(
        expect.objectContaining({
          upsert: true,
          session: { id: 'integrity-session' },
        }),
      );
      // Insert-only: every field rides in $setOnInsert, so a matched row is
      // never changed by this path.
      expect(Object.keys(update)).toEqual(['$setOnInsert']);
      expect(update.$setOnInsert).toEqual(
        expect.objectContaining({
          offer_id: 5120,
          merchant_id: 9120,
          status: 'pending_review',
          disabled: true,
          partner_display_name: 'Makro PRO (TH)',
          tracking_link: 'https://invol.co/makro',
          source: 'involve',
          sync_mode: 'managed',
          commissions: [{ Commission: '3%' }],
        }),
      );
      // Exactly the monthly sync's insert fields: rates come from the partner
      // feed only, and no admin-owned name, upsize or payout field is set.
      const syncShape = buildManagedAffiliateSyncUpdate('involve', feedRow)!;
      expect(Object.keys(update.$setOnInsert).sort()).toEqual(
        [
          ...Object.keys(syncShape.$setOnInsert),
          ...Object.keys(syncShape.$set),
        ].sort(),
      );
      // #3112: born unanswered, so approve and switch-on refuse (409
      // CASHBACK_ALLOWED_UNANSWERED) until an admin answers it.
      expect(update.$setOnInsert).toHaveProperty('cashback_allowed', null);
      expect(update.$setOnInsert).not.toHaveProperty('offer_name_display');
      expect(update.$setOnInsert).not.toHaveProperty(
        'upsize_special_commission',
      );
      // No catalogue-wide sweep: other brands keep their availability.
      expect(offerModel.updateMany).not.toHaveBeenCalled();
      expect(offerModel.find).not.toHaveBeenCalled();
    });

    it('importOfferFromFeed > given the brand was created between the lookup and the write > then the write matches it, changes nothing and reports it as existing', async () => {
      primeFeed([feedRow]);
      offerModel.findOne.mockReturnValueOnce(query(null)).mockReturnValueOnce(
        query({
          _id: new Types.ObjectId('64b000000000000000005120'),
          offer_id: 5120,
          status: 'approved',
          offer_name_display: 'Makro PRO',
        }),
      );
      // Matched an existing row: nothing upserted, and $setOnInsert is inert.
      offerModel.updateOne.mockResolvedValueOnce({
        matchedCount: 1,
        modifiedCount: 0,
        upsertedCount: 0,
      });

      await expect(service.importOfferFromFeed(5120)).resolves.toEqual({
        outcome: 'already_in_admin',
        offer: {
          _id: '64b000000000000000005120',
          offer_id: 5120,
          status: 'approved',
          name: 'Makro PRO',
        },
      });
      const [, update] = offerModel.updateOne.mock.calls[0];
      expect(update).not.toHaveProperty('$set');
    });

    it('importOfferFromFeed > given a concurrent import won the insert > then it returns the existing brand instead of failing', async () => {
      primeFeed([feedRow]);
      offerModel.findOne.mockReturnValueOnce(query(null)).mockReturnValueOnce(
        query({
          _id: new Types.ObjectId('64b000000000000000005120'),
          offer_id: 5120,
          status: 'pending_review',
        }),
      );
      offerModel.updateOne.mockRejectedValueOnce(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
      );

      await expect(service.importOfferFromFeed(5120)).resolves.toEqual({
        outcome: 'already_in_admin',
        offer: {
          _id: '64b000000000000000005120',
          offer_id: 5120,
          status: 'pending_review',
          name: null,
        },
      });
    });
  });
});
