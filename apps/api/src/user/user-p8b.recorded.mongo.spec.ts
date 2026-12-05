import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { StoredMediaService } from 'src/media/stored-media.service';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import {
  ReferralClaim,
  ReferralClaimSchema,
} from './schemas/referral-claim.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User, UserSchema } from './schemas/user.schema';
import { MongoUserAccountAdapter } from './user-account.mongo.adapter';
import { UserAccountPort } from './user-account.port';
import { UserService } from './user.service';

/**
 * #6399 Part 8b, PR A. Records the referral phone-verified recovery in
 * `UserService.enqueueReferralPhoneVerifiedRecovery` on its MODEL fallback,
 * before Part 8b, PR B replaces that fallback with a `MongoQuestOutboxAdapter`
 * built over the same model.
 *
 * Every other recording of this path binds `QuestOutboxPort`, so none of them
 * reaches the `QuestOutbox.updateOne` upsert this PR records. Here the service
 * is built through Nest with the real `User`, `QuestOutbox` and
 * `ReferralClaim` models of one connection and NO `QuestOutboxPort`. A second
 * service has neither the `QuestOutbox` model nor the port (step 07).
 *
 * 05:00 UTC on 5 Dec 2026 is the frozen clock. Each step sets it before it
 * seeds, so the row's `occurred_at` and `available_at` and the schema stamps
 * are fixed. Ids are synthetic with a `6399b8` prefix; ObjectIds minted
 * during a step start from that step's counter. The upserted outbox row's
 * `_id` is the server's, so it is left out of the rows. Commands drop `$db`,
 * `lsid` and `txnNumber`.
 *
 * Decoys in every step: another member's `users` row (seeded first, so a
 * dropped `_id` filter hits it) and another member's `quest_outbox` row under
 * the same `source_type` with a different `source_event_id` (so a dropped
 * `source_event_id` clause matches it). Both must stay unchanged.
 */
const RECORDED_AT = new Date('2026-12-05T05:00:00.000Z');

const MEMBER = new Types.ObjectId('6399b8000000000000000001');
const INVITER = new Types.ObjectId('6399b8000000000000000002');
const DECOY = new Types.ObjectId('6399b8000000000000000003');
const CLAIM = new Types.ObjectId('6399b8000000000000000011');
const OUTBOX_EXISTING = new Types.ObjectId('6399b8000000000000000021');
const OUTBOX_DECOY = new Types.ObjectId('6399b8000000000000000022');
const FIXTURE_IDS = new Set(
  [MEMBER, INVITER, DECOY, CLAIM, OUTBOX_EXISTING, OUTBOX_DECOY].map((id) =>
    id.toHexString(),
  ),
);
/** The full member ids a log line must never carry (only the last six). */
const MEMBER_IDS = [MEMBER, INVITER, DECOY].map((id) => id.toHexString());

const USERS = 'users';
const OUTBOX = 'quest_outbox';
const CLAIMS = 'referralclaims';
const SOURCE_TYPE = 'account_registration';
const recoveryEventId = (id: Types.ObjectId) =>
  `account:${id.toHexString()}:phone_verified:v1`;

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const RECORDED_DIR = path.join(__dirname, '../test-support/recorded/user-p8b');

function pinObjectIds(step: number): void {
  const ctor = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  ctor.PROCESS_UNIQUE = Uint8Array.from([0x63, 0x99, 0xb8, step & 0xff, 0x0b]);
  ctor.index = 0;
}

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (Array.isArray(value)) return Array.prototype.map.call(value, plain);
  if (value && typeof value === 'object') {
    const bson = value as {
      _bsontype?: string;
      toHexString?: () => string;
      toJSON?: () => unknown;
      $__?: unknown;
    };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      const hex = bson.toHexString();
      // A fixture id stays; any other id was minted by the server.
      return {
        $oid: FIXTURE_IDS.has(hex) ? hex : 'assigned-by-the-server',
      };
    }
    if (bson.$__ && typeof bson.toJSON === 'function') {
      return plain(bson.toJSON());
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = plain(inner);
    }
    return out;
  }
  return value;
}

/**
 * The command with each array copied by index and each cast sub-document read
 * through `toObject`, for the shared summary (as in user-p7: a cast Mongoose
 * array's own `map` can recurse until the stack overflows).
 */
function plainCommand(value: unknown): unknown {
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (let i = 0; i < value.length; i += 1) out.push(plainCommand(value[i]));
    return out;
  }
  if (!value || typeof value !== 'object') return value;
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof Map ||
    (value as { _bsontype?: unknown })._bsontype
  ) {
    return value;
  }
  const cast = value as { $__?: unknown; toObject?: () => unknown };
  if (cast.$__ && typeof cast.toObject === 'function') {
    return plainCommand(cast.toObject());
  }
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    out[key] = plainCommand(inner);
  }
  return out;
}

function commandLog(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const seen: unknown[] = [];
  const names = new Set(collections);
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        // A listener that throws fails the write it watches. A summary that
        // fails is logged as a row instead, so the replay shows it.
        let rows: unknown[];
        try {
          rows = summarizeMongoCommand(
            event.commandName,
            plainCommand(event.command) as Record<string, unknown>,
          );
        } catch (error) {
          rows = [
            {
              op: event.commandName,
              collection: event.command[event.commandName],
              summaryFailed:
                error instanceof Error ? error.message : String(error),
            },
          ];
        }
        for (const row of rows) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push(row);
          }
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
    },
  };
}

/** Upserted rows lay their keys out differently each run. Sort them. */
function withSortedKeys(inner: EffectSource): EffectSource {
  const sorted = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sorted);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, inside]) => [key, sorted(inside)]),
      );
    }
    return value;
  };
  return {
    begin: () => inner.begin(),
    end: async () => sorted(await inner.end()),
  };
}

async function settled(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { result: plain(await run()) };
  } catch (error) {
    const err = error as { name?: string; message?: string; code?: unknown };
    return {
      threw: err.name ?? 'Error',
      message: err.message ?? '',
      code: err.code ?? null,
    };
  }
}

describeLocalMongo(
  'user.service referral phone-verified recovery on the QuestOutbox model fallback, recorded (#6399 Part 8b, PR A)',
  () => {
    jest.setTimeout(180_000);
    let connection: Connection;
    /** Unmonitored: the row reads of the recorder never reach the command log. */
    let side: Connection;
    let users: Model<User>;
    let outbox: Model<QuestOutbox>;
    let claims: Model<ReferralClaim>;
    /** The QuestOutbox model and no QuestOutboxPort: the fallback at 1860. */
    let service: UserService;
    /** Neither the QuestOutbox model nor the port. */
    let bare: UserService;

    const conn = () => connection;
    const sideConn = () => side;
    const replay = recordedServiceCalls(RECORDED_DIR, {
      effects: {
        logs: everyLogEffect(),
        users: changedRowsIn(sideConn, USERS, { omitInsertedId: true }),
        outbox: withSortedKeys(
          changedRowsIn(sideConn, OUTBOX, { omitInsertedId: true }),
        ),
        claims: changedRowsIn(sideConn, CLAIMS),
        commands: commandLog(conn, [USERS, OUTBOX, CLAIMS]),
      },
    });

    async function buildService(
      withOutboxModel: boolean,
    ): Promise<UserService> {
      const moduleRef = await Test.createTestingModule({
        providers: [
          UserService,
          { provide: getModelToken(User.name), useValue: users },
          { provide: getModelToken(UserMyCashback.name), useValue: {} },
          {
            provide: getModelToken(QuestTaskActivity.name),
            useValue: { deleteMany: jest.fn() },
          },
          {
            provide: getModelToken(WithdrawMethod.name),
            useValue: { deleteMany: jest.fn() },
          },
          { provide: StoredMediaService, useValue: {} },
          {
            provide: GoGoPassAccountLifecycleService,
            useValue: { prepareAnonymization: jest.fn() },
          },
          { provide: getModelToken(ReferralClaim.name), useValue: claims },
          ...(withOutboxModel
            ? [{ provide: getModelToken(QuestOutbox.name), useValue: outbox }]
            : []),
          {
            provide: UserAccountPort,
            useValue: new MongoUserAccountAdapter(users),
          },
        ],
      }).compile();
      return moduleRef.get(UserService);
    }

    beforeAll(async () => {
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
      const database = `recorded_user_p8b_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      side = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      users = connection.model(User.name, UserSchema);
      outbox = connection.model(QuestOutbox.name, QuestOutboxSchema);
      claims = connection.model(ReferralClaim.name, ReferralClaimSchema);
      for (const model of [users, outbox, claims] as Model<unknown>[]) {
        await model.createCollection();
        await model.createIndexes();
      }
      service = await buildService(true);
      bare = await buildService(false);
    });

    afterAll(async () => {
      const left = replay.unreplayed();
      const total = existsSync(RECORDED_DIR)
        ? readdirSync(RECORDED_DIR).filter((name) => name.endsWith('.json'))
            .length
        : 0;
      // A step run on its own replays one file. The full suite replays all.
      if (total - left.length !== 1) expect(left).toEqual([]);
      jest.useRealTimers();
      await side?.close();
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    /** Clears every row and lifts step 03's validator. */
    async function empty(): Promise<void> {
      await connection.db!.command({ collMod: OUTBOX, validator: {} });
      await Promise.all([
        users.deleteMany({}),
        outbox.deleteMany({}),
        claims.deleteMany({}),
      ]);
    }

    async function seed(member: Record<string, unknown> = {}): Promise<void> {
      // The decoy goes in first. A dropped `_id` filter then hits this row.
      await users.create({
        _id: DECOY,
        id_firebase: 'firebase-p8b-decoy',
        email: 'decoy.p8b@example.test',
        username: 'decoy_p8b',
        referred_by: INVITER.toHexString(),
      });
      await users.create({
        _id: INVITER,
        id_firebase: 'firebase-p8b-inviter',
        email: 'inviter.p8b@example.test',
        username: 'inviter_p8b',
      });
      await users.create({
        _id: MEMBER,
        id_firebase: 'firebase-p8b-member',
        email: 'member.p8b@example.test',
        username: 'member_p8b',
        referred_by: INVITER.toHexString(),
        ...member,
      });
      // Another friend's recovery row, same source_type, its own event id.
      await outbox.create({
        _id: OUTBOX_DECOY,
        source_type: SOURCE_TYPE,
        source_event_id: recoveryEventId(DECOY),
        aggregate_id: DECOY.toHexString(),
        event_type: 'phone_verified',
        transition_version: 1,
        occurred_at: RECORDED_AT,
        payload: {
          user_id: DECOY.toHexString(),
          referrer_id: INVITER.toHexString(),
          base_referral_reconciliation_required: true,
        },
        status: 'pending',
        attempts: 0,
        available_at: RECORDED_AT,
      });
    }

    function itStep(
      file: string,
      title: string,
      args: Record<string, unknown>,
      run: () => Promise<unknown>,
      prepare: () => Promise<void>,
    ): void {
      const step = Number(file.split('-', 1)[0]);
      it(`${file} ${title}`, () =>
        replay(
          file,
          { service: 'UserService', method: 'claimVerifiedPhone', args },
          async () => {
            pinObjectIds(step);
            return settled(run);
          },
          async () => {
            jest.setSystemTime(RECORDED_AT);
            pinObjectIds(step);
            await empty();
            await prepare();
          },
        ));
    }

    const referred = {
      id: MEMBER.toHexString(),
      referredBy: INVITER.toHexString(),
      questOutboxPort: 'absent',
    };

    itStep(
      '01-fallback-inserts-the-recovery-row',
      'without the port, the model upserts one recovery row for a referred member',
      { ...referred, phone: '+66800000081', questOutboxModel: 'present' },
      () => service.claimVerifiedPhone(MEMBER, '+66800000081'),
      () => seed(),
    );

    itStep(
      '02-fallback-leaves-an-existing-row-unchanged',
      'an upsert onto a stored row under the same key leaves it as it was and logs nothing',
      { ...referred, phone: '+66800000082', questOutboxModel: 'present' },
      () => service.claimVerifiedPhone(MEMBER, '+66800000082'),
      async () => {
        await seed();
        await outbox.create({
          _id: OUTBOX_EXISTING,
          source_type: SOURCE_TYPE,
          source_event_id: recoveryEventId(MEMBER),
          aggregate_id: MEMBER.toHexString(),
          event_type: 'phone_verified',
          transition_version: 1,
          occurred_at: new Date('2026-11-20T05:00:00.000Z'),
          payload: {
            user_id: MEMBER.toHexString(),
            referrer_id: INVITER.toHexString(),
            stored_before: 'the earlier recovery',
          },
          status: 'completed',
          attempts: 1,
          available_at: new Date('2026-11-20T05:00:00.000Z'),
          completed_at: new Date('2026-11-20T05:01:00.000Z'),
        });
      },
    );

    itStep(
      '03-fallback-refused-write-is-logged-and-the-claim-lands',
      'a store refusal of the upsert is logged with the last six id characters and the phone claim still answers',
      {
        ...referred,
        phone: '+66800000083',
        questOutboxModel: 'present',
        outboxValidator: 'refuses every insert',
      },
      () => service.claimVerifiedPhone(MEMBER, '+66800000083'),
      async () => {
        await seed();
        // A server-side refusal (code 121) of the inserted row.
        await connection.db!.command({
          collMod: OUTBOX,
          validator: { refused_by_the_p8b_recording: { $exists: true } },
          validationLevel: 'strict',
          validationAction: 'error',
        });
      },
    );

    itStep(
      '04-member-without-an-inviter-queues-nothing',
      'a member with no referred_by sends no claim read and no outbox command',
      {
        id: MEMBER.toHexString(),
        phone: '+66800000084',
        questOutboxPort: 'absent',
        questOutboxModel: 'present',
      },
      () => service.claimVerifiedPhone(MEMBER, '+66800000084'),
      async () => {
        await seed();
        await users.collection.updateOne(
          { _id: MEMBER },
          { $unset: { referred_by: '' } },
        );
      },
    );

    itStep(
      '05-credit-resting-on-the-inviter-word-queues-nothing',
      'an approved automatic claim resting on the inviter report holds the recovery',
      {
        ...referred,
        phone: '+66800000085',
        questOutboxModel: 'present',
        claim: 'approved, decided_by auto, evidence inviter_reported',
      },
      () => service.claimVerifiedPhone(MEMBER, '+66800000085'),
      async () => {
        await seed();
        await claims.create({
          _id: CLAIM,
          claimant_id: MEMBER,
          inviter_id: INVITER,
          named_by: 'user_id',
          evidence: 'inviter_reported',
          status: 'approved',
          decided_by: 'auto',
          decided_at: RECORDED_AT,
        });
      },
    );

    itStep(
      '06-own-id-as-inviter-queues-nothing',
      'a member whose referred_by is their own id queues nothing',
      {
        id: MEMBER.toHexString(),
        referredBy: MEMBER.toHexString(),
        phone: '+66800000086',
        questOutboxPort: 'absent',
        questOutboxModel: 'present',
      },
      () => service.claimVerifiedPhone(MEMBER, '+66800000086'),
      () => seed({ referred_by: MEMBER.toHexString() }),
    );

    itStep(
      '07-no-model-and-no-port-queues-nothing',
      'a service with neither the model nor the port claims the phone and queues nothing',
      { ...referred, phone: '+66800000087', questOutboxModel: 'absent' },
      () => bare.claimVerifiedPhone(MEMBER, '+66800000087'),
      () => seed(),
    );

    it('no recorded log line carries a full member id', () => {
      expect(existsSync(RECORDED_DIR)).toBe(true);
      for (const file of readdirSync(RECORDED_DIR).filter((name) =>
        name.endsWith('.json'),
      )) {
        const data = JSON.parse(
          readFileSync(path.join(RECORDED_DIR, file), 'utf8'),
        ) as { effects: { logs?: unknown[] } };
        const logs = JSON.stringify(data.effects.logs ?? []);
        for (const id of MEMBER_IDS) {
          expect({ file, id, inLogs: logs.includes(id) }).toEqual({
            file,
            id,
            inLogs: false,
          });
        }
      }
    });
  },
);
