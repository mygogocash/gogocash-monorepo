import axios from 'axios';
import mongoose, { Connection, Model, Types } from 'mongoose';
import {
  AFFILIATE_MINT_RESERVATION_COLLECTION,
  InvolveService,
} from './involve.service';
import { MongoInvolveStorageIndexAdapter } from './involve-storage-index.mongo.adapter';
import { MongoInvolveClickWriteAdapter } from './involve-click-write.mongo.adapter';
import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';
import {
  AFFILIATE_MINT_RESERVATION_LEGACY_TTL_INDEX,
  AFFILIATE_MINT_RESERVATION_TTL_INDEX,
  AffiliateMintReservation,
} from './schemas/affiliate-mint-reservation.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { MongoInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.mongo.adapter';
import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';
import { storedMintReservation } from './testing/mint-reservation-rows';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

/**
 * Lean Depot CI does not set QA_LOCAL_MONGO_URI (Mongo-free on purpose;
 * `scripts/ci-workflows.test.mjs` fails if a Mongo service returns).
 * Owner: API Involve money-path. Run locally before merging involve/ changes.
 * #2158.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const itFastTtl =
  baseMongoUri && process.env.QA_LOCAL_MONGO_TTL_FAST === '1' ? it : it.skip;

describeLocalMongo('Involve distributed mint reservation (local Mongo)', () => {
  const databaseName = `gogocash_involve_reservation_${process.pid}_${Date.now()}`;
  let mongoUri: string;
  let connection: Connection;
  let deeplinkModel: Model<Deeplink>;
  let userId: Types.ObjectId;
  /**
   * Every command the connection sends, as the driver reports it (#6465
   * Part 8): a command that carries `autocommit: false` belongs to a
   * transaction.
   */
  const sentCommands: Array<{ name: string; inTransaction: boolean }> = [];

  beforeAll(async () => {
    mongoUri = localMongoDatabaseUri(baseMongoUri!, databaseName);
    connection = await mongoose
      .createConnection(mongoUri, { monitorCommands: true })
      .asPromise();
    connection.getClient().on('commandStarted', (event) => {
      sentCommands.push({
        name: event.commandName,
        inTransaction:
          event.command.autocommit === false ||
          event.command.startTransaction === true,
      });
    });
    deeplinkModel = connection.model(
      'InvolveReservationDeeplink',
      DeeplinkSchema,
      'deeplinks',
    );
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    await connection.dropDatabase();
    userId = new Types.ObjectId();
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  function makeService(
    mintReservations = new MongoInvolveMintReservationAdapter(deeplinkModel),
  ) {
    const cache = {
      get: jest.fn().mockResolvedValue('provider-token'),
      set: jest.fn().mockResolvedValue(undefined),
    };
    // `createAffiliate` checks the member through UserReadPort, which asks the
    // model `exists` (#6465 Part 5a).
    const userModel = {
      exists: jest.fn().mockResolvedValue({ _id: userId }),
    };
    // `runOwnedMintAttempt` reads the offer catalogue before the provider
    // call. No offer is seeded here, so the read misses and minting falls
    // back to the identity ids, the path these tests exercise. The #3118 check
    // before the cache read finds no flagged row for the same reason. The
    // #3118 card check's `distinct` read finds no wrapped programme for the same
    // reason.
    const offerModel = {
      findOne: jest.fn(() => ({
        lean: jest.fn().mockResolvedValue(null),
      })),
      exists: jest.fn().mockResolvedValue(null),
      distinct: jest.fn().mockResolvedValue([]),
    };
    return new InvolveService(
      cache as never,
      offerModel as never,
      deeplinkModel,
      userModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      new MongoInvolveStorageIndexAdapter(offerModel as never, deeplinkModel),
      new MongoInvolveReadAdapter(
        offerModel as never,
        {} as never,
        {} as never,
        {} as never,
        deeplinkModel,
      ),
      new MongoUserReadAdapter(userModel as never),
      new MongoInvolveClickWriteAdapter(
        offerModel as never,
        deeplinkModel,
        userModel as never,
      ),
      new MongoAffiliateCatalogueAdapter(offerModel as never, {} as never),
      mintReservations,
      new MongoInvolveCatalogueSyncAdapter(offerModel as never, {} as never),
    );
  }

  /** The adapter, with every port method counted (#6465 Part 8). */
  function countedAdapter() {
    const adapter = new MongoInvolveMintReservationAdapter(deeplinkModel);
    const methods = [
      'acquire',
      'findById',
      'markProviderStarted',
      'persistProviderResult',
      'findDurableResult',
      'markReservationCommitted',
    ] as const;
    const calls = Object.fromEntries(
      methods.map((method) => [method, jest.spyOn(adapter, method)]),
    ) as Record<(typeof methods)[number], jest.SpyInstance>;
    return { adapter, calls };
  }

  it.each([
    ['general', ''],
    ['exact', 'https://merchant.example/coupon/339?code=SAFE'],
  ])(
    'two independent instances produce one %s provider call and one durable cache row',
    async (_label, destination) => {
      let releaseProvider!: () => void;
      const providerGate = new Promise<void>((resolve) => {
        releaseProvider = resolve;
      });
      mockedAxios.post.mockImplementation(async () => {
        await providerGate;
        return {
          data: {
            data: { tracking_link: 'https://invol.co/one-provider-call' },
          },
        } as never;
      });
      const firstService = makeService();
      const secondService = makeService();
      const dto = {
        offer_id: 339,
        merchant_id: 7339,
        deeplink: destination,
      };

      const first = firstService.createAffiliate(dto, userId.toHexString());
      const second = secondService.createAffiliate(dto, userId.toHexString());
      for (
        let index = 0;
        index < 200 && mockedAxios.post.mock.calls.length < 1;
        index++
      ) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const providerCallsBeforeRelease = mockedAxios.post.mock.calls.length;
      releaseProvider();

      expect(providerCallsBeforeRelease).toBe(1);
      await expect(Promise.all([first, second])).resolves.toHaveLength(2);
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
      await expect(deeplinkModel.countDocuments()).resolves.toBe(1);
      const reservations = connection.collection<AffiliateMintReservation>(
        AFFILIATE_MINT_RESERVATION_COLLECTION,
      );
      await expect(reservations.countDocuments()).resolves.toBe(1);
      await expect(reservations.findOne({})).resolves.toMatchObject({
        status: 'committed',
        destination_url: destination,
        tracked_deeplink: 'https://invol.co/one-provider-call',
      });
    },
  );

  it('two concurrent mints share one /deeplink/generate call through the port, and no transaction is open while it runs (#6465 Part 8)', async () => {
    let releaseProvider!: () => void;
    const providerGate = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    const transactionCommandsDuringProvider: number[] = [];
    mockedAxios.post.mockImplementation(async () => {
      transactionCommandsDuringProvider.push(
        sentCommands.filter((command) => command.inTransaction).length,
      );
      await providerGate;
      transactionCommandsDuringProvider.push(
        sentCommands.filter((command) => command.inTransaction).length,
      );
      return {
        data: { data: { tracking_link: 'https://invol.co/one-port-call' } },
      } as never;
    });
    const first = countedAdapter();
    const second = countedAdapter();
    const dto = {
      offer_id: 341,
      merchant_id: 7341,
      deeplink: 'https://merchant.example/coupon/341?code=PORT',
    };
    sentCommands.length = 0;

    const minted = Promise.all([
      makeService(first.adapter).createAffiliate(dto, userId.toHexString()),
      makeService(second.adapter).createAffiliate(dto, userId.toHexString()),
    ]);
    for (
      let index = 0;
      index < 200 && mockedAxios.post.mock.calls.length < 1;
      index++
    ) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    // Let the loser poll the live take a few times before the provider answers.
    await new Promise((resolve) => setTimeout(resolve, 100));
    releaseProvider();
    const [firstLink, secondLink] = await minted;

    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    expect(firstLink).toMatchObject({
      deeplink: 'https://invol.co/one-port-call',
    });
    expect(secondLink).toMatchObject({
      deeplink: 'https://invol.co/one-port-call',
    });
    // One take wins the reservation; the other finds it taken and waits.
    const takes = [first, second].map(({ calls }) => calls.acquire);
    expect(takes.map((take) => take.mock.calls.length)).toEqual([1, 1]);
    const outcomes = await Promise.all(
      takes.map((take) => take.mock.results[0].value),
    );
    expect(outcomes.map((outcome) => outcome.outcome).sort()).toEqual([
      'duplicate',
      'inserted',
    ]);
    const winner = outcomes[0].outcome === 'inserted' ? first : second;
    const loser = winner === first ? second : first;
    expect(winner.calls.markProviderStarted).toHaveBeenCalledTimes(1);
    expect(winner.calls.persistProviderResult).toHaveBeenCalledTimes(1);
    expect(loser.calls.markProviderStarted).not.toHaveBeenCalled();
    expect(loser.calls.persistProviderResult).not.toHaveBeenCalled();
    expect(loser.calls.findById.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(winner.calls.findDurableResult).toHaveBeenCalledTimes(1);
    expect(loser.calls.findDurableResult).toHaveBeenCalledTimes(1);
    // No transaction before, during or after the provider call.
    expect(transactionCommandsDuringProvider).toEqual([0, 0]);
    expect(sentCommands.filter((command) => command.inTransaction)).toEqual([]);
    expect(
      sentCommands.filter((command) =>
        ['startTransaction', 'commitTransaction', 'abortTransaction'].includes(
          command.name,
        ),
      ),
    ).toEqual([]);
    const reservations = connection.collection<AffiliateMintReservation>(
      AFFILIATE_MINT_RESERVATION_COLLECTION,
    );
    await expect(reservations.countDocuments()).resolves.toBe(1);
    await expect(reservations.findOne({})).resolves.toMatchObject({
      status: 'committed',
      tracked_deeplink: 'https://invol.co/one-port-call',
    });
    await expect(deeplinkModel.countDocuments()).resolves.toBe(1);
  });

  it('reconciles a durable provider result from the exact cache without a provider call', async () => {
    const service = makeService();
    await expect(service.ensureDestinationIdentityIndex()).resolves.toBe(true);
    const dto = {
      offer_id: 439,
      merchant_id: 7439,
      deeplink: 'https://merchant.example/reconcile?coupon=EXACT',
    };
    const identity = (service as any).destinationIdentity(
      dto,
      userId.toHexString(),
    );
    await deeplinkModel.create({
      offer_id: dto.offer_id,
      merchant_id: dto.merchant_id,
      user_id: userId,
      deeplink: 'https://invol.co/reconcile',
      source: 'involve',
      destination_url: identity.destination_url,
      destination_hash: identity.destination_hash,
      click_date: [new Date()],
    });
    const reservation: any = storedMintReservation(
      identity,
      'owner',
      'attempt',
    );
    reservation.status = 'provider_succeeded';
    reservation.provider_succeeded_at = new Date();
    reservation.tracked_deeplink = 'https://invol.co/reconcile';
    delete reservation.expires_at;
    const reservations = connection.collection<AffiliateMintReservation>(
      AFFILIATE_MINT_RESERVATION_COLLECTION,
    );
    await reservations.insertOne(reservation);

    await expect(
      service.createAffiliate(dto, userId.toHexString()),
    ).resolves.toBeTruthy();

    expect(mockedAxios.post).not.toHaveBeenCalled();
    await expect(
      reservations.findOne({ _id: reservation._id }),
    ).resolves.toMatchObject({
      status: 'committed',
      tracked_deeplink: 'https://invol.co/reconcile',
      committed_at: expect.any(Date),
      expires_at: expect.any(Date),
    });
  });

  itFastTtl(
    'Mongo TTL deletes only expired provider-unstarted reservations',
    async () => {
      const service = makeService();
      const reservations = connection.collection<AffiliateMintReservation>(
        AFFILIATE_MINT_RESERVATION_COLLECTION,
      );
      await reservations.createIndex(
        { expires_at: 1 },
        {
          name: AFFILIATE_MINT_RESERVATION_LEGACY_TTL_INDEX,
          expireAfterSeconds: 0,
          partialFilterExpression: {
            status: { $in: ['committed', 'pre_mint_failed'] },
          },
        },
      );
      await expect(service.ensureMintReservationRetentionIndex()).resolves.toBe(
        true,
      );
      const retentionIndexes = await reservations.indexes();
      expect(
        retentionIndexes.find(
          (index) => index.name === AFFILIATE_MINT_RESERVATION_TTL_INDEX,
        ),
      ).toMatchObject({
        key: { expires_at: 1 },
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
      });
      expect(
        retentionIndexes.some(
          (index) => index.name === AFFILIATE_MINT_RESERVATION_LEGACY_TTL_INDEX,
        ),
      ).toBe(false);
      const now = new Date();
      const base = {
        source: 'involve' as const,
        user_id: userId,
        offer_id: 539,
        merchant_id: 7539,
        destination_hash: 'a'.repeat(64),
        destination_url: 'https://merchant.example/ttl',
        owner_token: 'owner',
        attempt_token: 'attempt',
        lease_expires_at: new Date(now.getTime() + 60_000),
        created_at: now,
        updated_at: now,
      };
      await reservations.insertMany([
        {
          ...base,
          _id: '1'.repeat(64),
          status: 'reserved',
          expires_at: new Date(now.getTime() - 60_000),
        },
        {
          ...base,
          _id: '2'.repeat(64),
          status: 'reserved',
          expires_at: new Date(now.getTime() + 60_000),
        },
        {
          ...base,
          _id: '3'.repeat(64),
          status: 'provider_started',
          provider_started_at: now,
          expires_at: new Date(now.getTime() - 60_000),
        },
        {
          ...base,
          _id: '4'.repeat(64),
          status: 'provider_succeeded',
          provider_started_at: now,
          provider_succeeded_at: now,
          tracked_deeplink: 'https://invol.co/ttl',
          expires_at: new Date(now.getTime() - 60_000),
        },
      ]);

      const deadline = Date.now() + 15_000;
      while (
        Date.now() < deadline &&
        (await reservations.countDocuments({ _id: '1'.repeat(64) })) > 0
      ) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }

      await expect(
        reservations.countDocuments({ _id: '1'.repeat(64) }),
      ).resolves.toBe(0);
      await expect(
        reservations.countDocuments({
          _id: { $in: ['2'.repeat(64), '3'.repeat(64), '4'.repeat(64)] },
        }),
      ).resolves.toBe(3);
    },
    20_000,
  );
});
