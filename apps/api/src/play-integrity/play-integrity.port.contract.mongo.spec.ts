import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';

import { MongoPlayIntegrityAdapter } from './play-integrity.mongo.adapter';
import { describePlayIntegrityPortContract } from './play-integrity.port.contract';
import {
  PLAY_INTEGRITY_CHALLENGE_COLLECTION,
  PlayIntegrityChallenge,
  PlayIntegrityChallengeSchema,
} from './schemas/play-integrity-challenge.schema';
import {
  PLAY_INTEGRITY_VERDICT_COLLECTION,
  PlayIntegrityVerdict,
  PlayIntegrityVerdictSchema,
} from './schemas/play-integrity-verdict.schema';

/**
 * #6399 Part 2. The Play Integrity port on a real replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The two TTL indexes are created from the schemas and pinned here: field
 * `expires_at`, `expireAfterSeconds` 0. A later Postgres adapter does not
 * get those indexes. It needs a retention sweep in their place.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoPlayIntegrityAdapter on a real MongoDB (#6399)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_play_integrity_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let challenges: Model<PlayIntegrityChallenge>;
    let verdicts: Model<PlayIntegrityVerdict>;
    let brokenChallenges: Model<PlayIntegrityChallenge>;
    let brokenVerdicts: Model<PlayIntegrityVerdict>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      challenges = connection.model(
        PlayIntegrityChallenge.name,
        PlayIntegrityChallengeSchema,
      );
      verdicts = connection.model(
        PlayIntegrityVerdict.name,
        PlayIntegrityVerdictSchema,
      );
      await challenges.createCollection();
      await challenges.createIndexes();
      await verdicts.createCollection();
      await verdicts.createIndexes();
      await createFailingView(
        connection,
        challenges.collection.name,
        'play_integrity_challenges_failing',
      );
      await createFailingView(
        connection,
        verdicts.collection.name,
        'play_integrity_verdicts_failing',
      );
      brokenChallenges = connection.model(
        `${PlayIntegrityChallenge.name}Failing`,
        PlayIntegrityChallengeSchema,
        'play_integrity_challenges_failing',
      );
      brokenVerdicts = connection.model(
        `${PlayIntegrityVerdict.name}Failing`,
        PlayIntegrityVerdictSchema,
        'play_integrity_verdicts_failing',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describePlayIntegrityPortContract('MongoDB', () => ({
      port: () => new MongoPlayIntegrityAdapter(challenges, verdicts),
      reset: async () => {
        await challenges.deleteMany({});
        await verdicts.deleteMany({});
      },
      storedChallenges: () =>
        storedRows(connection, challenges.collection.name),
      storedVerdicts: () => storedRows(connection, verdicts.collection.name),
      brokenPort: () =>
        new MongoPlayIntegrityAdapter(brokenChallenges, brokenVerdicts),
    }));

    it('keeps both collections and both expiry indexes', async () => {
      expect(challenges.collection.name).toBe(
        PLAY_INTEGRITY_CHALLENGE_COLLECTION,
      );
      expect(verdicts.collection.name).toBe(PLAY_INTEGRITY_VERDICT_COLLECTION);
      const challengeIndexes = await challenges.collection.indexes();
      const verdictIndexes = await verdicts.collection.indexes();
      expect(challengeIndexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'ttl_play_integrity_challenge_expires_at',
            key: { expires_at: 1 },
            expireAfterSeconds: 0,
          }),
          expect.objectContaining({
            name: 'uniq_play_integrity_challenge_nonce_hash',
            key: { nonce_hash: 1 },
            unique: true,
          }),
        ]),
      );
      expect(verdictIndexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'ttl_play_integrity_verdict_expires_at',
            key: { expires_at: 1 },
            expireAfterSeconds: 0,
          }),
        ]),
      );
    });

    it("consume sends today's maxTimeMS and sort", async () => {
      await challenges.deleteMany({});
      const adapter = new MongoPlayIntegrityAdapter(challenges, verdicts);
      const nonceHash = 'ab'.repeat(32);
      const now = new Date('2026-11-15T05:00:00.000Z');
      await adapter.insertChallenge({
        nonceHash,
        userId: '64b0000000000000000000a1',
        action: 'withdraw.bank_transfer',
        idempotencyKey: 'bank-key-0001',
        expiresAt: new Date('2026-11-15T05:05:00.000Z'),
      });
      const seen: Array<{ maxTimeMS: unknown; sort: unknown }> = [];
      const listener = (event: {
        commandName: string;
        command: {
          findAndModify?: string;
          maxTimeMS?: unknown;
          sort?: unknown;
        };
      }) => {
        if (event.commandName !== 'findAndModify') return;
        if (event.command.findAndModify !== PLAY_INTEGRITY_CHALLENGE_COLLECTION)
          return;
        seen.push({
          maxTimeMS: event.command.maxTimeMS,
          sort: event.command.sort,
        });
      };
      connection.getClient().on('commandStarted', listener);
      try {
        await adapter.consumeIssuedChallenge({
          nonceHash,
          userId: '64b0000000000000000000a1',
          action: 'withdraw.bank_transfer',
          now,
        });
      } finally {
        connection.getClient().off('commandStarted', listener);
      }
      expect(seen).toEqual([{ maxTimeMS: undefined, sort: undefined }]);
    });
  },
);
