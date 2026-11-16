import { ExecutionContext, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import path from 'node:path';

import mongoose, { Types, type Connection, type Model } from 'mongoose';
import { google } from 'googleapis';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';

import { PlayIntegrityAction } from './play-integrity-action.decorator';
import { MongoPlayIntegrityAdapter } from './play-integrity.mongo.adapter';
import {
  PlayIntegrityChallengeService,
  hashPlayIntegrityNonce,
} from './play-integrity-challenge.service';
import { PlayIntegrityDecoder } from './play-integrity-decoder';
import { PlayIntegrityGuard } from './play-integrity.guard';
import { PlayIntegrityMemberDataService } from './play-integrity-member-data.service';
import { PlayIntegrityVerdictRecorder } from './play-integrity-verdict-recorder';
import {
  installRecordedNonce,
  loggerLines,
  playIntegrityTrace,
} from './play-integrity-recorded-trace';
import {
  PLAY_INTEGRITY_CHALLENGE_COLLECTION,
  PLAY_INTEGRITY_CHALLENGE_TTL_MS,
  PlayIntegrityChallenge,
  PlayIntegrityChallengeSchema,
} from './schemas/play-integrity-challenge.schema';
import {
  PLAY_INTEGRITY_VERDICT_COLLECTION,
  PlayIntegrityVerdict,
  PlayIntegrityVerdictSchema,
} from './schemas/play-integrity-verdict.schema';

jest.mock('googleapis', () => {
  const decodeIntegrityToken = jest.fn();
  return {
    google: {
      auth: { GoogleAuth: jest.fn() },
      playintegrity: jest.fn(() => ({ v1: { decodeIntegrityToken } })),
    },
  };
});

/**
 * #6399 Part 2. `play-integrity` has one route (recorded beside this file)
 * and these service calls. Google is the mocked `decodeIntegrityToken`.
 * The decode never runs inside a store call: a step that decodes lists the
 * mock invocation beside the driver commands, which stay the consume and
 * the verdict insert.
 *
 * 12:00 on 15 Nov 2026 in Bangkok is the frozen clock. Dates passed in are
 * absolute instants. Commands drop `$db`, `lsid` and `txnNumber`, and an
 * insert document drops its generated `_id`.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const EXPIRES = new Date(
  RECORDED_AT.getTime() + PLAY_INTEGRITY_CHALLENGE_TTL_MS,
);
const VERDICT_EXPIRES = new Date(
  RECORDED_AT.getTime() + 90 * 24 * 60 * 60 * 1000,
);
const USER = '64b0000000000000000000a1';
const OTHER = '64b0000000000000000000a2';
const SEEDED_NONCE = 'N'.repeat(43);
const CHALLENGE_ID = new Types.ObjectId('64b0000000000000000000c1');
const OTHER_CHALLENGE_ID = new Types.ObjectId('64b0000000000000000000c2');
const VERDICT_ID = new Types.ObjectId('64b0000000000000000000d1');
const OTHER_VERDICT_ID = new Types.ObjectId('64b0000000000000000000d2');

/** A fixture key. Not a credential. The mock never sends it anywhere. */
const FAKE_ACCOUNT = JSON.stringify({
  type: 'service_account',
  project_id: 'recorded-play-integrity',
  private_key: 'recorded-not-a-real-key',
  client_email: 'play-integrity-recorded@example.com',
});

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

function decodeMock(): jest.Mock {
  const client = google.playintegrity({ version: 'v1' });
  return client.v1!.decodeIntegrityToken as jest.Mock;
}

function googleSummary(): unknown[] {
  return decodeMock().mock.calls.map((call) => {
    const request = call[0] as {
      packageName?: string;
      requestBody?: { integrityToken?: string };
    };
    const token = request?.requestBody?.integrityToken;
    return {
      packageName: request?.packageName ?? null,
      hasToken: typeof token === 'string' && token.length > 0,
    };
  });
}

function throwingModel() {
  const fail = async () => {
    throw new Error('mongo down');
  };
  return {
    create: fail,
    findOneAndUpdate: () => ({ exec: fail }),
    find: () => ({ lean: fail }),
    deleteMany: fail,
  };
}

class GuardRoute {
  @PlayIntegrityAction('withdraw.bank_transfer')
  bankTransfer() {}
}

function guardContext(request: {
  headers?: Record<string, string>;
  user?: { sub?: string };
}): ExecutionContext {
  return {
    getHandler: () => GuardRoute.prototype.bankTransfer,
    getClass: () => GuardRoute,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function thrown(error: unknown): unknown {
  if (error instanceof HttpException) {
    return {
      name: error.name,
      status: error.getStatus(),
      body: error.getResponse(),
    };
  }
  return { name: error instanceof Error ? error.name : 'unknown' };
}

describeLocalMongo(
  'play-integrity services, recorded output and row effects (#6399)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let challenges: Model<PlayIntegrityChallenge>;
    let verdicts: Model<PlayIntegrityVerdict>;
    let challengeService: PlayIntegrityChallengeService;
    let failingChallenges: PlayIntegrityChallengeService;
    let recorder: PlayIntegrityVerdictRecorder;
    let failingRecorder: PlayIntegrityVerdictRecorder;
    let memberData: PlayIntegrityMemberDataService;
    let failingMemberData: PlayIntegrityMemberDataService;
    let restoreNonce: () => void;
    const pendingRecords: Promise<unknown>[] = [];

    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/play-integrity-services'),
      {
        effects: {
          logs: loggerLines('log'),
          warnings: loggerLines('warn'),
          errors: loggerLines('error'),
          trace: playIntegrityTrace(() => connection),
        },
      },
    );

    const call = (
      service: string,
      method: string,
      input: Record<string, unknown>,
    ) => ({ service, method, ...input });

    async function outcome(run: () => Promise<unknown>): Promise<unknown> {
      try {
        const value = await run();
        return value === undefined ? { returned: 'undefined' } : value;
      } catch (error) {
        return { threw: error instanceof Error ? error.name : 'unknown' };
      }
    }

    async function empty() {
      await challenges.deleteMany({});
      await verdicts.deleteMany({});
    }

    async function seedChallenge(
      overrides: Record<string, unknown> = {},
    ): Promise<void> {
      await challenges.collection.insertOne({
        _id: CHALLENGE_ID,
        nonce_hash: hashPlayIntegrityNonce(SEEDED_NONCE),
        user_id: new Types.ObjectId(USER),
        action: 'withdraw.bank_transfer',
        status: 'issued',
        expires_at: EXPIRES,
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
        ...overrides,
      });
    }

    beforeAll(async () => {
      restoreNonce = installRecordedNonce();
      jest.useFakeTimers({
        now: RECORDED_AT,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      delete process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON;
      delete process.env.PLAY_INTEGRITY_GCP_PROJECT_ID;
      delete process.env.PLAY_INTEGRITY_MODE;
      const database = `recorded_play_integrity_${process.pid}_${Date.now()}`;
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
      if (challenges.collection.name !== PLAY_INTEGRITY_CHALLENGE_COLLECTION) {
        throw new Error(
          `challenge collection is ${challenges.collection.name}`,
        );
      }
      if (verdicts.collection.name !== PLAY_INTEGRITY_VERDICT_COLLECTION) {
        throw new Error(`verdict collection is ${verdicts.collection.name}`);
      }
      const port = new MongoPlayIntegrityAdapter(challenges, verdicts);
      const failingPort = new MongoPlayIntegrityAdapter(
        throwingModel() as never,
        throwingModel() as never,
      );
      challengeService = new PlayIntegrityChallengeService(port);
      failingChallenges = new PlayIntegrityChallengeService(failingPort);
      recorder = new PlayIntegrityVerdictRecorder(port);
      const original = recorder.record.bind(recorder);
      recorder.record = (entry) => {
        const result = original(entry);
        pendingRecords.push(Promise.resolve(result));
        return result;
      };
      failingRecorder = new PlayIntegrityVerdictRecorder(failingPort);
      memberData = new PlayIntegrityMemberDataService(port);
      failingMemberData = new PlayIntegrityMemberDataService(failingPort);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      restoreNonce?.();
      jest.useRealTimers();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    beforeEach(() => {
      decodeMock().mockReset();
      delete process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON;
      delete process.env.PLAY_INTEGRITY_MODE;
    });

    it('issues a nonce bound to an idempotency key', () =>
      replay(
        '01-issue-with-key',
        call('PlayIntegrityChallengeService', 'issue', {
          userId: USER,
          action: 'withdraw.bank_transfer',
          idempotencyKey: 'bank-key-0001',
          now: RECORDED_AT.toISOString(),
        }),
        () =>
          outcome(() =>
            challengeService.issue({
              userId: USER,
              action: 'withdraw.bank_transfer',
              idempotencyKey: 'bank-key-0001',
              now: RECORDED_AT,
            }),
          ),
        empty,
      ));

    it('issues a nonce with no idempotency key', () =>
      replay(
        '02-issue-no-key',
        call('PlayIntegrityChallengeService', 'issue', {
          userId: USER,
          action: 'withdraw.method_create',
          now: RECORDED_AT.toISOString(),
        }),
        () =>
          outcome(() =>
            challengeService.issue({
              userId: USER,
              action: 'withdraw.method_create',
              now: RECORDED_AT,
            }),
          ),
        empty,
      ));

    it('a second insert of the same nonce hash throws', () =>
      replay(
        '03-issue-duplicate',
        call('PlayIntegrityChallengeService', 'issue', {
          userId: USER,
          action: 'withdraw.create',
          twice: true,
        }),
        () =>
          outcome(async () => {
            const first = await challengeService.issue({
              userId: USER,
              action: 'withdraw.create',
              now: RECORDED_AT,
            });
            let second: unknown = null;
            try {
              await challengeService.issue({
                userId: USER,
                action: 'withdraw.create',
                now: RECORDED_AT,
              });
            } catch (error) {
              second = error instanceof Error ? error.name : 'unknown';
            }
            return { nonceLength: first.nonce.length, second };
          }),
        empty,
      ));

    it('an issue whose store throws propagates the error name', () =>
      replay(
        '04-issue-store-failure',
        call('PlayIntegrityChallengeService', 'issue', {
          userId: USER,
          action: 'withdraw.create',
        }),
        () =>
          outcome(() =>
            failingChallenges.issue({
              userId: USER,
              action: 'withdraw.create',
              now: RECORDED_AT,
            }),
          ),
        empty,
      ));

    it('consumes a fresh nonce once', () =>
      replay(
        '05-consume-found',
        call('PlayIntegrityChallengeService', 'consume', {
          nonce: SEEDED_NONCE,
          userId: USER,
          action: 'withdraw.bank_transfer',
          now: RECORDED_AT.toISOString(),
        }),
        () =>
          outcome(() =>
            challengeService.consume({
              nonce: SEEDED_NONCE,
              userId: USER,
              action: 'withdraw.bank_transfer',
              now: RECORDED_AT,
            }),
          ),
        async () => {
          await empty();
          await seedChallenge();
        },
      ));

    it('a nonce that was never issued is NONCE_INVALID', () =>
      replay(
        '06-consume-missing',
        call('PlayIntegrityChallengeService', 'consume', {
          nonce: 'Z'.repeat(43),
          userId: USER,
          action: 'withdraw.bank_transfer',
        }),
        () =>
          outcome(() =>
            challengeService.consume({
              nonce: 'Z'.repeat(43),
              userId: USER,
              action: 'withdraw.bank_transfer',
              now: RECORDED_AT,
            }),
          ),
        empty,
      ));

    it('an expired nonce stays issued', () =>
      replay(
        '07-consume-expired',
        call('PlayIntegrityChallengeService', 'consume', {
          nonce: SEEDED_NONCE,
          userId: USER,
          action: 'withdraw.bank_transfer',
          now: EXPIRES.toISOString(),
        }),
        () =>
          outcome(() =>
            challengeService.consume({
              nonce: SEEDED_NONCE,
              userId: USER,
              action: 'withdraw.bank_transfer',
              now: EXPIRES,
            }),
          ),
        async () => {
          await empty();
          await seedChallenge();
        },
      ));

    it("another member's nonce is NONCE_INVALID", () =>
      replay(
        '08-consume-other-member',
        call('PlayIntegrityChallengeService', 'consume', {
          nonce: SEEDED_NONCE,
          userId: OTHER,
          action: 'withdraw.bank_transfer',
        }),
        () =>
          outcome(() =>
            challengeService.consume({
              nonce: SEEDED_NONCE,
              userId: OTHER,
              action: 'withdraw.bank_transfer',
              now: RECORDED_AT,
            }),
          ),
        async () => {
          await empty();
          await seedChallenge();
        },
      ));

    it('a nonce minted for another action is NONCE_INVALID', () =>
      replay(
        '09-consume-other-action',
        call('PlayIntegrityChallengeService', 'consume', {
          nonce: SEEDED_NONCE,
          userId: USER,
          action: 'withdraw.payout_details',
        }),
        () =>
          outcome(() =>
            challengeService.consume({
              nonce: SEEDED_NONCE,
              userId: USER,
              action: 'withdraw.payout_details',
              now: RECORDED_AT,
            }),
          ),
        async () => {
          await empty();
          await seedChallenge();
        },
      ));

    it('a mismatched idempotency key burns the nonce', () =>
      replay(
        '10-consume-binding-mismatch',
        call('PlayIntegrityChallengeService', 'consume', {
          nonce: SEEDED_NONCE,
          userId: USER,
          action: 'withdraw.bank_transfer',
          idempotencyKey: 'bank-key-9999',
        }),
        () =>
          outcome(() =>
            challengeService.consume({
              nonce: SEEDED_NONCE,
              userId: USER,
              action: 'withdraw.bank_transfer',
              idempotencyKey: 'bank-key-9999',
              now: RECORDED_AT,
            }),
          ),
        async () => {
          await empty();
          await seedChallenge({ idempotency_key: 'bank-key-0001' });
        },
      ));

    it('a padded idempotency key matches the bound one', () =>
      replay(
        '11-consume-binding-match',
        call('PlayIntegrityChallengeService', 'consume', {
          nonce: SEEDED_NONCE,
          userId: USER,
          action: 'withdraw.bank_transfer',
          idempotencyKey: ' bank-key-0001 ',
        }),
        () =>
          outcome(() =>
            challengeService.consume({
              nonce: SEEDED_NONCE,
              userId: USER,
              action: 'withdraw.bank_transfer',
              idempotencyKey: ' bank-key-0001 ',
              now: RECORDED_AT,
            }),
          ),
        async () => {
          await empty();
          await seedChallenge({ idempotency_key: 'bank-key-0001' });
        },
      ));

    it('an invalid member id does not query', () =>
      replay(
        '12-consume-invalid-member',
        call('PlayIntegrityChallengeService', 'consume', {
          nonce: SEEDED_NONCE,
          userId: 'not-an-object-id',
          action: 'withdraw.bank_transfer',
        }),
        () =>
          outcome(() =>
            challengeService.consume({
              nonce: SEEDED_NONCE,
              userId: 'not-an-object-id',
              action: 'withdraw.bank_transfer',
              now: RECORDED_AT,
            }),
          ),
        async () => {
          await empty();
          await seedChallenge();
        },
      ));

    it('a consume whose store throws propagates the error name', () =>
      replay(
        '13-consume-store-failure',
        call('PlayIntegrityChallengeService', 'consume', {
          nonce: SEEDED_NONCE,
          userId: USER,
          action: 'withdraw.bank_transfer',
        }),
        () =>
          outcome(() =>
            failingChallenges.consume({
              nonce: SEEDED_NONCE,
              userId: USER,
              action: 'withdraw.bank_transfer',
              now: RECORDED_AT,
            }),
          ),
        empty,
      ));

    it('records a verdict row and a masked log line', () =>
      replay(
        '14-record-found',
        call('PlayIntegrityVerdictRecorder', 'record', {
          userId: USER,
          action: 'withdraw.bank_transfer',
          idempotencyKey: 'bank-key-0001',
          mode: 'enforce',
          outcome: 'fail',
          blocked: true,
        }),
        () =>
          outcome(() =>
            recorder.record({
              userId: USER,
              action: 'withdraw.bank_transfer',
              idempotencyKey: 'bank-key-0001',
              mode: 'enforce',
              outcome: 'fail',
              blocked: true,
              reasons: ['DEVICE_INTEGRITY_MISSING'],
              riskSignals: ['LICENSING_UNEVALUATED'],
              remediation: 'GET_INTEGRITY',
              decodeMs: 412,
              signals: {
                app_recognition: 'PLAY_RECOGNIZED',
                device_labels: ['MEETS_BASIC_INTEGRITY'],
                apps_detected: [],
                location_spoofing: [],
              },
              now: RECORDED_AT,
            }),
          ),
        empty,
      ));

    it('an unusable member id is logged and not stored', () =>
      replay(
        '15-record-invalid-member',
        call('PlayIntegrityVerdictRecorder', 'record', {
          userId: 'not-an-object-id',
          action: 'withdraw.create',
          mode: 'shadow',
          outcome: 'missing',
        }),
        () =>
          outcome(() =>
            recorder.record({
              userId: 'not-an-object-id',
              action: 'withdraw.create',
              mode: 'shadow',
              outcome: 'missing',
              blocked: false,
              reasons: [],
              riskSignals: [],
              now: RECORDED_AT,
            }),
          ),
        empty,
      ));

    it('a malformed idempotency key is not stored', () =>
      replay(
        '16-record-bad-key',
        call('PlayIntegrityVerdictRecorder', 'record', {
          userId: USER,
          idempotencyKey: 'has spaces',
          action: 'withdraw.create',
        }),
        () =>
          outcome(() =>
            recorder.record({
              userId: USER,
              action: 'withdraw.create',
              idempotencyKey: 'has spaces',
              mode: 'shadow',
              outcome: 'missing',
              blocked: false,
              reasons: [],
              riskSignals: [],
              now: RECORDED_AT,
            }),
          ),
        empty,
      ));

    it('a verdict write that throws still resolves', () =>
      replay(
        '17-record-store-failure',
        call('PlayIntegrityVerdictRecorder', 'record', {
          userId: USER,
          action: 'withdraw.create',
          mode: 'shadow',
          outcome: 'outage',
        }),
        () =>
          outcome(() =>
            failingRecorder.record({
              userId: USER,
              action: 'withdraw.create',
              mode: 'shadow',
              outcome: 'outage',
              blocked: false,
              reasons: ['DECODER_UNAVAILABLE'],
              riskSignals: [],
              now: RECORDED_AT,
            }),
          ),
        empty,
      ));

    it('gather returns one member and leaves the other unread in the export', () =>
      replay(
        '18-gather-found',
        call('PlayIntegrityMemberDataService', 'gatherForUser', {
          userId: USER,
        }),
        () => outcome(() => memberData.gatherForUser(USER)),
        async () => {
          await empty();
          await seedChallenge({
            idempotency_key: 'bank-key-0001',
            status: 'consumed',
            consumed_at: RECORDED_AT,
          });
          await challenges.collection.insertOne({
            _id: OTHER_CHALLENGE_ID,
            nonce_hash: hashPlayIntegrityNonce('O'.repeat(43)),
            user_id: new Types.ObjectId(OTHER),
            action: 'withdraw.create',
            status: 'issued',
            expires_at: EXPIRES,
            createdAt: RECORDED_AT,
            updatedAt: RECORDED_AT,
          });
          await verdicts.collection.insertOne({
            _id: VERDICT_ID,
            user_id: new Types.ObjectId(USER),
            action: 'withdraw.bank_transfer',
            idempotency_key: 'bank-key-0001',
            mode: 'enforce',
            outcome: 'fail',
            blocked: true,
            reasons: ['DEVICE_INTEGRITY_MISSING'],
            risk_signals: ['LICENSING_UNEVALUATED'],
            remediation: 'GET_INTEGRITY',
            client_error_code: -12,
            decode_ms: 412,
            signals: {
              app_recognition: 'PLAY_RECOGNIZED',
              app_version_code: '91',
              cert_match: true,
              device_labels: ['MEETS_BASIC_INTEGRITY'],
              device_activity_level: 'LEVEL_1',
              sdk_version: 34,
              licensing: 'LICENSED',
              play_protect: 'NO_ISSUES',
              apps_detected: [],
              location_spoofing: [],
              is_testing_response: false,
            },
            expires_at: VERDICT_EXPIRES,
            createdAt: RECORDED_AT,
            updatedAt: RECORDED_AT,
          });
          await verdicts.collection.insertOne({
            _id: OTHER_VERDICT_ID,
            user_id: new Types.ObjectId(OTHER),
            action: 'withdraw.create',
            mode: 'shadow',
            outcome: 'missing',
            blocked: false,
            reasons: [],
            risk_signals: [],
            signals: {
              device_labels: [],
              apps_detected: [],
              location_spoofing: [],
            },
            expires_at: VERDICT_EXPIRES,
            createdAt: RECORDED_AT,
            updatedAt: RECORDED_AT,
          });
        },
      ));

    it('gather of a member with no rows is empty', () =>
      replay(
        '19-gather-missing',
        call('PlayIntegrityMemberDataService', 'gatherForUser', {
          userId: OTHER,
        }),
        () => outcome(() => memberData.gatherForUser(OTHER)),
        empty,
      ));

    it('gather of an invalid id does not query', () =>
      replay(
        '20-gather-invalid-member',
        call('PlayIntegrityMemberDataService', 'gatherForUser', {
          userId: 'not-an-object-id',
        }),
        () => outcome(() => memberData.gatherForUser('not-an-object-id')),
        empty,
      ));

    it('gather whose store throws propagates the error name', () =>
      replay(
        '21-gather-store-failure',
        call('PlayIntegrityMemberDataService', 'gatherForUser', {
          userId: USER,
        }),
        () => outcome(() => failingMemberData.gatherForUser(USER)),
        empty,
      ));

    it('purge deletes that member and leaves the other', () =>
      replay(
        '22-purge-found',
        call('PlayIntegrityMemberDataService', 'purgeForUser', {
          userId: USER,
        }),
        () =>
          outcome(async () => {
            const result = await memberData.purgeForUser(
              new Types.ObjectId(USER),
            );
            return {
              result,
              otherChallenges: await challenges.countDocuments({
                user_id: new Types.ObjectId(OTHER),
              }),
              otherVerdicts: await verdicts.countDocuments({
                user_id: new Types.ObjectId(OTHER),
              }),
            };
          }),
        async () => {
          await empty();
          await seedChallenge();
          await challenges.collection.insertOne({
            _id: OTHER_CHALLENGE_ID,
            nonce_hash: hashPlayIntegrityNonce('O'.repeat(43)),
            user_id: new Types.ObjectId(OTHER),
            action: 'withdraw.create',
            status: 'issued',
            expires_at: EXPIRES,
            createdAt: RECORDED_AT,
            updatedAt: RECORDED_AT,
          });
          await verdicts.collection.insertOne({
            _id: VERDICT_ID,
            user_id: new Types.ObjectId(USER),
            action: 'withdraw.create',
            mode: 'shadow',
            outcome: 'missing',
            blocked: false,
            reasons: [],
            risk_signals: [],
            signals: {
              device_labels: [],
              apps_detected: [],
              location_spoofing: [],
            },
            expires_at: VERDICT_EXPIRES,
            createdAt: RECORDED_AT,
            updatedAt: RECORDED_AT,
          });
          await verdicts.collection.insertOne({
            _id: OTHER_VERDICT_ID,
            user_id: new Types.ObjectId(OTHER),
            action: 'withdraw.create',
            mode: 'shadow',
            outcome: 'missing',
            blocked: false,
            reasons: [],
            risk_signals: [],
            signals: {
              device_labels: [],
              apps_detected: [],
              location_spoofing: [],
            },
            expires_at: VERDICT_EXPIRES,
            createdAt: RECORDED_AT,
            updatedAt: RECORDED_AT,
          });
        },
      ));

    it('purge of a member with no rows deletes nothing', () =>
      replay(
        '23-purge-missing',
        call('PlayIntegrityMemberDataService', 'purgeForUser', {
          userId: USER,
        }),
        () => outcome(() => memberData.purgeForUser(new Types.ObjectId(USER))),
        empty,
      ));

    it('purge whose store throws propagates the error name', () =>
      replay(
        '24-purge-store-failure',
        call('PlayIntegrityMemberDataService', 'purgeForUser', {
          userId: USER,
        }),
        () =>
          outcome(() =>
            failingMemberData.purgeForUser(new Types.ObjectId(USER)),
          ),
        empty,
      ));

    it('decode with no key does not call Google', () =>
      replay(
        '25-decode-unconfigured',
        call('PlayIntegrityDecoder', 'decode', { configured: false }),
        () =>
          outcome(async () => {
            const decoder = new PlayIntegrityDecoder();
            return {
              result: await decoder.decode('recorded-token'),
              google: googleSummary(),
            };
          }),
        empty,
      ));

    it('decode returns the mocked payload and does not write a row', () =>
      replay(
        '26-decode-mocked-payload',
        call('PlayIntegrityDecoder', 'decode', {
          configured: true,
          payload: true,
        }),
        () =>
          outcome(async () => {
            process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON = FAKE_ACCOUNT;
            decodeMock().mockResolvedValue({
              data: {
                tokenPayloadExternal: {
                  requestDetails: { nonce: 'recorded-payload-nonce' },
                },
              },
            });
            const decoder = new PlayIntegrityDecoder();
            return {
              result: await decoder.decode('recorded-token'),
              google: googleSummary(),
            };
          }),
        empty,
      ));

    it('decode with no payload warns and writes nothing', () =>
      replay(
        '27-decode-no-payload',
        call('PlayIntegrityDecoder', 'decode', {
          configured: true,
          payload: false,
        }),
        () =>
          outcome(async () => {
            process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON = FAKE_ACCOUNT;
            decodeMock().mockResolvedValue({ data: {} });
            const decoder = new PlayIntegrityDecoder();
            return {
              result: await decoder.decode('recorded-token'),
              google: googleSummary(),
            };
          }),
        empty,
      ));

    it('a mocked decode 400 is token_invalid and writes nothing', () =>
      replay(
        '28-decode-token-invalid',
        call('PlayIntegrityDecoder', 'decode', {
          configured: true,
          status: 400,
        }),
        () =>
          outcome(async () => {
            process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON = FAKE_ACCOUNT;
            const error = new Error('refused');
            Object.assign(error, {
              status: 400,
              response: {
                config: {
                  url: 'https://playintegrity.googleapis.com/v1/token:decode',
                },
              },
            });
            decodeMock().mockRejectedValue(error);
            const decoder = new PlayIntegrityDecoder();
            return {
              result: await decoder.decode('recorded-token'),
              google: googleSummary(),
            };
          }),
        empty,
      ));

    async function activate(
      mode: string,
      request: { headers?: Record<string, string>; user?: { sub?: string } },
      options: {
        failingStore?: boolean;
        account?: boolean;
      } = {},
    ) {
      process.env.PLAY_INTEGRITY_MODE = mode;
      if (options.account) {
        process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON = FAKE_ACCOUNT;
      }
      decodeMock().mockResolvedValue({
        data: {
          tokenPayloadExternal: {
            requestDetails: { nonce: 'not-the-issued-nonce' },
          },
        },
      });
      const decoder = new PlayIntegrityDecoder();
      const guard = new PlayIntegrityGuard(
        new Reflector(),
        options.failingStore ? failingChallenges : challengeService,
        decoder,
        recorder,
      );
      pendingRecords.length = 0;
      try {
        const allowed = await guard.canActivate(guardContext(request));
        await Promise.all(pendingRecords.splice(0));
        return { allowed, google: googleSummary() };
      } catch (error) {
        await Promise.all(pendingRecords.splice(0));
        return { threw: thrown(error), google: googleSummary() };
      }
    }

    it('the guard in off mode does not write or call Google', () =>
      replay(
        '29-guard-off',
        call('PlayIntegrityGuard', 'canActivate', { mode: 'off' }),
        () =>
          activate('off', {
            user: { sub: USER },
            headers: {
              'x-play-integrity-token': 'recorded-token',
              'x-play-integrity-nonce': SEEDED_NONCE,
            },
          }),
        empty,
      ));

    it('shadow with no token records missing and does not call Google', () =>
      replay(
        '30-guard-shadow-missing',
        call('PlayIntegrityGuard', 'canActivate', {
          mode: 'shadow',
          token: false,
        }),
        () => activate('shadow', { user: { sub: USER }, headers: {} }),
        empty,
      ));

    it('a malformed nonce fails before the store and before Google', () =>
      replay(
        '31-guard-malformed',
        call('PlayIntegrityGuard', 'canActivate', {
          mode: 'shadow',
          nonce: 'short',
        }),
        () =>
          activate('shadow', {
            user: { sub: USER },
            headers: {
              'x-play-integrity-token': 'recorded-token',
              'x-play-integrity-nonce': 'short',
            },
          }),
        async () => {
          await empty();
          await seedChallenge();
        },
      ));

    it('a store failure on consume is an outage and does not call Google', () =>
      replay(
        '32-guard-store-failure',
        call('PlayIntegrityGuard', 'canActivate', {
          mode: 'shadow',
          store: 'down',
        }),
        () =>
          activate(
            'shadow',
            {
              user: { sub: USER },
              headers: {
                'x-play-integrity-token': 'recorded-token',
                'x-play-integrity-nonce': SEEDED_NONCE,
              },
            },
            { failingStore: true },
          ),
        empty,
      ));

    it('an unconfigured decoder runs after consume and does not call Google', () =>
      replay(
        '33-guard-decoder-unconfigured',
        call('PlayIntegrityGuard', 'canActivate', {
          mode: 'shadow',
          decoder: 'unconfigured',
        }),
        () =>
          activate('shadow', {
            user: { sub: USER },
            headers: {
              'x-play-integrity-token': 'recorded-token',
              'x-play-integrity-nonce': SEEDED_NONCE,
            },
          }),
        async () => {
          await empty();
          await seedChallenge();
        },
      ));

    it('a mocked Google payload is decoded after the nonce is consumed', () =>
      replay(
        '34-guard-mocked-google',
        call('PlayIntegrityGuard', 'canActivate', {
          mode: 'shadow',
          google: 'mocked',
        }),
        () =>
          activate(
            'shadow',
            {
              user: { sub: USER },
              headers: {
                'x-play-integrity-token': 'recorded-token',
                'x-play-integrity-nonce': SEEDED_NONCE,
              },
            },
            { account: true },
          ),
        async () => {
          await empty();
          await seedChallenge();
        },
      ));

    it('require with no token throws and records missing', () =>
      replay(
        '35-guard-require-missing',
        call('PlayIntegrityGuard', 'canActivate', {
          mode: 'require',
          token: false,
        }),
        () => activate('require', { user: { sub: USER }, headers: {} }),
        empty,
      ));
  },
);
