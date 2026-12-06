import {
  ValidationPipe,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import mongoose, { Types, type Connection } from 'mongoose';
import request from 'supertest';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { pinObjectIds } from 'src/test-support/pdpa-recorded-commands';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';

import { LegalDocumentModule } from './legal-document.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

/**
 * #6396 Part 8. The four remaining model calls are the User update, the
 * TermsAcceptance upsert and the two TermsDecision inserts. The terms and
 * member reads are already on their ports and appear as surrounding calls.
 */
const NOW = new Date('2026-11-29T05:00:00.000Z');
const BEFORE = new Date('2026-10-01T05:00:00.000Z');
const REVISIONS = 'legal_document_revisions';
const USERS = 'users';
const ACCEPTANCES = 'terms_acceptances';
const DECISIONS = 'terms_decisions';
const COLLECTIONS = new Set([REVISIONS, USERS, ACCEPTANCES, DECISIONS]);
const RECORDING_DIR = path.join(
  __dirname,
  '../test-support/recorded/legal-documents-p8',
);
const ACCEPT = '/legal-documents/terms/acceptances';
const DECLINE = '/legal-documents/terms/declines';
const CURRENT = { version: '9.9', contentSha256: '1'.repeat(64) };
const OLD_HASH = '2'.repeat(64);
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

function id(n: number): Types.ObjectId {
  return new Types.ObjectId(n.toString(16).padStart(24, '0'));
}

const MEMBER = id(1);
const OTHER_MEMBER = id(2);

/** Preserve sort key order and distinguish BSON values from JSON strings. */
function commandValue(value: unknown): unknown {
  if (value instanceof Map) return { $sort: [...value.entries()] };
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (Array.isArray(value)) return value.map(commandValue);
  if (!value || typeof value !== 'object') return value;
  const bson = value as { _bsontype?: string; toHexString?: () => string };
  if (bson._bsontype === 'ObjectId') return { $oid: bson.toHexString?.() };
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [key, commandValue(field)]),
  );
}

function termsCommands(connection: () => Connection): EffectSource {
  const seen: unknown[] = [];
  const transactions = new Map<string, number>();
  const listener = ({
    commandName,
    command,
  }: {
    commandName: string;
    command: Record<string, unknown>;
  }) => {
    const {
      $clusterTime: _clusterTime,
      $db: _db,
      $readPreference: _readPreference,
      lsid,
      txnNumber,
      ...fields
    } = command;
    const collection = command[commandName];
    const transactionKey = JSON.stringify([lsid, txnNumber]);
    if (
      !COLLECTIONS.has(String(collection)) &&
      !(fields.autocommit === false && transactions.has(transactionKey))
    ) {
      return;
    }
    const record: Record<string, unknown> = { commandName };
    if (fields.autocommit === false) {
      if (!transactions.has(transactionKey)) {
        transactions.set(transactionKey, transactions.size + 1);
      }
      record.transaction = transactions.get(transactionKey);
    }
    seen.push({ ...record, fields: commandValue(fields) });
  };
  return {
    begin() {
      seen.length = 0;
      transactions.clear();
      connection().getClient().on('commandStarted', listener);
    },
    end() {
      connection().getClient().off('commandStarted', listener);
      return seen.splice(0);
    },
  };
}

describeLocalMongo(
  'legal documents member decisions, recorded (#6396 Part 8)',
  () => {
    let app: INestApplication;
    let connection: Connection;
    let reader: Connection;
    const readFrom = () => reader;
    const commands = termsCommands(() => connection);
    const replay = recordedServiceCalls(RECORDING_DIR, {
      effects: {
        commands,
        users: changedRowsIn(readFrom, USERS),
        // The server, which does not share the pinned counter, mints the upsert id.
        terms_acceptances: changedRowsIn(readFrom, ACCEPTANCES, {
          omitInsertedId: true,
        }),
        terms_decisions: changedRowsIn(readFrom, DECISIONS),
      },
    });

    beforeAll(async () => {
      const uri = localMongoDatabaseUri(
        baseMongoUri!,
        `recorded_terms_${randomUUID().replaceAll('-', '')}`,
      );
      const moduleRef = await Test.createTestingModule({
        imports: [
          MongooseModule.forRoot(uri, { monitorCommands: true }),
          LegalDocumentModule,
          AdminGuardAccountsModule,
          MemberGuardAccountsModule,
        ],
      })
        .overrideGuard(FirebaseAuthGuard)
        .useValue({
          canActivate(context: ExecutionContext) {
            const req = context.switchToHttp().getRequest<{
              header(name: string): string | undefined;
              user?: { sub: string };
            }>();
            req.user = { sub: req.header('x-recorded-member') ?? '' };
            return true;
          },
        })
        .overrideGuard(RateLimitGuard)
        .useValue({ canActivate: () => true })
        .compile();
      app = moduleRef.createNestApplication({ logger: false });
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      app.useGlobalFilters(new SanitisedExceptionFilter());
      await app.init();
      connection = app.get<Connection>(getConnectionToken());
      await Promise.all(
        Object.values(connection.models).map((model) => model.init()),
      );
      reader = await mongoose.createConnection(uri).asPromise();
    }, 120_000);

    afterAll(async () => {
      try {
        if (connection) await connection.dropDatabase();
      } finally {
        try {
          await reader?.close();
        } finally {
          await app?.close();
        }
      }
      checkEveryStepReplayed(
        replay.unreplayed(),
        RECORDING_DIR,
        jestRunFilter(),
      );
    });

    async function prepare(
      members: Types.ObjectId[],
      extra?: () => Promise<void>,
    ) {
      for (const name of COLLECTIONS) {
        await connection.collection(name).deleteMany({});
      }
      await connection.collection(REVISIONS).insertOne({
        _id: id(3),
        slug: 'terms-of-service',
        type: 'terms_of_service',
        version: CURRENT.version,
        content_sha256: CURRENT.contentSha256,
        publication_status: 'published',
        effective_at: BEFORE,
      });
      for (const member of members) {
        await connection.collection(USERS).insertOne({
          _id: member,
          id_firebase: `synthetic-member-${member.toHexString()}`,
          terms_version_accepted: '1.0',
          terms_content_sha256_accepted: OLD_HASH,
          terms_accepted_at: BEFORE,
          updatedAt: BEFORE,
        });
      }
      await extra?.();
    }

    async function seedAcceptance(
      n: number,
      user: Types.ObjectId,
      version = CURRENT.version,
      hash = CURRENT.contentSha256,
    ) {
      await connection.collection(ACCEPTANCES).insertOne({
        _id: id(n),
        user_id: user,
        version,
        content_sha256: hash,
        accepted_at: BEFORE,
        source: 'registration',
      });
    }

    async function seedDecision() {
      await connection.collection(DECISIONS).insertOne({
        _id: id(8),
        user_id: MEMBER,
        version: CURRENT.version,
        content_sha256: CURRENT.contentSha256,
        decision: 'not_now',
        decided_at: BEFORE,
        source: 'reauthentication_notice',
      });
    }

    function step(
      name: string,
      route: typeof ACCEPT | typeof DECLINE,
      expectedStatus: number,
      {
        member = MEMBER.toHexString(),
        members = [OTHER_MEMBER, MEMBER],
        payload = CURRENT,
        seed,
        refuseWritesTo,
      }: {
        member?: string;
        members?: Types.ObjectId[];
        payload?: typeof CURRENT;
        seed?: () => Promise<void>;
        refuseWritesTo?: typeof ACCEPTANCES | typeof DECISIONS;
      } = {},
    ) {
      it(name, async () => {
        await prepare(members, seed);
        if (refuseWritesTo) {
          // Let the earlier writes run, then have MongoDB reject this one.
          await connection.db!.command({
            collMod: refuseWritesTo,
            validator: { required_by_recording_only: { $exists: true } },
          });
        }
        // Mock Date only. The HTTP server and MongoDB driver keep their timers.
        jest.useFakeTimers({
          now: NOW,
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
        const objectId = Types.ObjectId as unknown as {
          index: number;
          PROCESS_UNIQUE: Uint8Array;
        };
        const { index, PROCESS_UNIQUE } = objectId;
        try {
          pinObjectIds(Number(name.slice(0, 2)));
          await replay(
            name,
            { method: 'POST', path: route, member, payload },
            async () => {
              const response = await request(app.getHttpServer())
                .post(route)
                .set('x-recorded-member', member)
                .send(payload);
              expect(response.status).toBe(expectedStatus);
              return { status: response.status, body: response.body };
            },
          );
        } finally {
          objectId.index = index;
          objectId.PROCESS_UNIQUE = PROCESS_UNIQUE;
          jest.useRealTimers();
          // Detach the listener even if the request or an expectation threw.
          await commands.end();
          if (refuseWritesTo) {
            await connection.db!.command({
              collMod: refuseWritesTo,
              validator: {},
            });
          }
        }
      });
    }

    step(
      '01-accept-inserts-for-the-caller-with-three-key-decoys',
      ACCEPT,
      201,
      {
        seed: async () => {
          await seedAcceptance(4, OTHER_MEMBER);
          await seedAcceptance(5, MEMBER, '1.0');
          await seedAcceptance(6, MEMBER, CURRENT.version, OLD_HASH);
        },
      },
    );
    step(
      '02-accept-keeps-the-matched-acceptance-and-appends-a-decision',
      ACCEPT,
      201,
      {
        seed: async () => {
          await seedAcceptance(7, MEMBER);
          await seedDecision();
        },
      },
    );
    step(
      '03-accept-missing-member-aborts-before-the-audit-writes',
      ACCEPT,
      404,
      {
        members: [OTHER_MEMBER],
      },
    );
    step('04-accept-stale-version-sends-no-write', ACCEPT, 409, {
      payload: { ...CURRENT, version: '1.0' },
    });
    step('05-accept-stale-hash-sends-no-write', ACCEPT, 409, {
      payload: { ...CURRENT, contentSha256: OLD_HASH },
    });
    step('06-accept-invalid-member-sends-no-command', ACCEPT, 400, {
      member: 'invalid-member',
    });
    step(
      '07-acceptance-write-refusal-rolls-back-the-member-update',
      ACCEPT,
      500,
      {
        refuseWritesTo: ACCEPTANCES,
      },
    );
    step(
      '08-decision-write-refusal-rolls-back-member-and-acceptance',
      ACCEPT,
      500,
      {
        refuseWritesTo: DECISIONS,
      },
    );
    step('09-decline-appends-a-decision-without-accepting', DECLINE, 201, {
      seed: seedDecision,
    });
    step('10-decline-missing-member-sends-no-write', DECLINE, 404, {
      members: [OTHER_MEMBER],
    });
    step('11-decline-stale-version-sends-no-write', DECLINE, 409, {
      payload: { ...CURRENT, version: '1.0' },
    });
    step('12-decline-stale-hash-sends-no-write', DECLINE, 409, {
      payload: { ...CURRENT, contentSha256: OLD_HASH },
    });
    step('13-decline-invalid-member-sends-no-command', DECLINE, 400, {
      member: 'invalid-member',
    });
    step('14-decline-decision-write-refusal-leaves-no-row', DECLINE, 500, {
      refuseWritesTo: DECISIONS,
    });
  },
);
