import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import mongoose, { Types, type Connection } from 'mongoose';

import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  changedRowsIn,
  type RecordedRowChange,
} from 'src/test-support/recorded-rows';
import {
  mongoCommandLog,
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';

import { ReferralReconcileCron } from './referral-reconcile.cron';
import { ReferralReconcileService } from './referral-reconcile.service';
import {
  ReferralClaim,
  ReferralClaimSchema,
} from './schemas/referral-claim.schema';
import {
  ReferralFunnelDay,
  ReferralFunnelDaySchema,
} from './schemas/referral-funnel-day.schema';
import {
  ReferralVisit,
  ReferralVisitSchema,
} from './schemas/referral-visit.schema';
import { User, UserSchema } from './schemas/user.schema';

const mongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = mongoUri ? describe : describe.skip;
const NOW = new Date('2099-01-15T17:30:00.000Z');
const NEXT_NIGHT = new Date('2099-01-16T17:30:00.000Z');
const JOINED = new Date('2099-01-10T05:00:00.000Z');
const ARRIVED = new Date(JOINED.getTime() - 1);
const AFTER_JOIN = new Date(JOINED.getTime() + 1);
const CODE = 'K7M2QX';
const SECOND_CODE = 'B8R3VY';
const id = (n: number) =>
  new Types.ObjectId(`646703${n.toString(16).padStart(18, '0')}`);
const INVITER = id(1);
const SECOND_INVITER = id(2);
const FRIEND = id(3);
const LEGACY_FRIEND = id(4);
const DECOY = id(5);
const ACTIVATIONS = 'affiliate_mint_reservations';
const CONVERSIONS = 'conversions';
const COLLECTIONS = [
  'users',
  'referralvisits',
  'referralfunneldays',
  'referralclaims',
  'quest_outbox',
  ACTIVATIONS,
  CONVERSIONS,
];

function plainCommand(value: unknown): unknown {
  // A Mongoose array's own map method can recurse through its references.
  if (Array.isArray(value)) return Array.from(value as unknown[], plainCommand);
  if (value instanceof Date || value instanceof RegExp) return value;
  if (value instanceof Map) {
    return Array.from(value, ([key, entry]) => [key, plainCommand(entry)]);
  }
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toObject?: () => unknown };
    if (bson._bsontype) return value;
    if (typeof bson.toObject === 'function')
      return plainCommand(bson.toObject());
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, plainCommand(entry)]),
    );
  }
  return value;
}

function commandRows(op: string, raw: Record<string, unknown>) {
  const command = plainCommand(raw) as Record<string, unknown>;
  if (op === 'distinct') {
    const [query] = summarizeMongoCommand('find', {
      find: command.distinct,
      filter: command.query,
    });
    return [
      {
        op,
        collection: command.distinct,
        key: command.key,
        filter: (query as { filter: unknown }).filter,
      },
    ];
  }
  const sort = command.sort;
  if (sort && typeof sort === 'object' && !Array.isArray(sort))
    command.sort = Object.entries(sort);
  return summarizeMongoCommand(op, command);
}

function orderedInsertedRows(
  connection: () => Connection,
  collection: string,
  key: (row: Record<string, unknown>) => unknown,
): EffectSource {
  const source = changedRowsIn(connection, collection, {
    omitInsertedId: true,
  });
  return {
    begin: () => source.begin(),
    async end() {
      const changes = (await source.end()) as RecordedRowChange[];
      const inserts = changes.filter(({ op }) => op === 'inserted');
      inserts.sort((a, b) =>
        JSON.stringify(key(a.row)).localeCompare(JSON.stringify(key(b.row))),
      );
      return [...inserts, ...changes.filter(({ op }) => op !== 'inserted')];
    },
  };
}

describeMongo('nightly referral reconcile recordings (#6467 Part 3)', () => {
  jest.setTimeout(60_000);
  let served: Connection;
  let observed: Connection;
  let module: TestingModule;
  let cron: ReferralReconcileCron;
  let reconcile: ReferralReconcileService;
  let runSpy: jest.SpyInstance;
  let fixtureEnv: NodeJS.ProcessEnv;
  let restoreEnv: (() => void) | undefined;
  const commandErrors: unknown[] = [];
  const logLines: { level: string; message: string }[] = [];
  const commands = mongoCommandLog(
    () => served,
    COLLECTIONS,
    (op, command) => {
      try {
        return commandRows(op, command);
      } catch (error) {
        // Throw after the call so the observer cannot prevent a driver command.
        commandErrors.push(error);
        return [];
      }
    },
  );
  const connection = () => observed;
  const replay = recordedServiceCalls(
    path.join(__dirname, '../test-support/recorded/referral-reconcile'),
    {
      effects: {
        commands,
        serviceRuns: {
          begin: () => runSpy.mockClear(),
          end: () => runSpy.mock.calls.length,
        },
        logs: {
          begin: () => {
            logLines.length = 0;
          },
          end: () => [...logLines],
        },
        users: changedRowsIn(connection, 'users'),
        visits: changedRowsIn(connection, 'referralvisits'),
        funnels: orderedInsertedRows(
          connection,
          'referralfunneldays',
          (row) => [row.day, row.device, row.consent_granted, row.step],
        ),
        claims: orderedInsertedRows(
          connection,
          'referralclaims',
          (row) => row.claimant_id,
        ),
        outbox: orderedInsertedRows(connection, 'quest_outbox', (row) => [
          row.source_type,
          row.source_event_id,
        ]),
        activations: changedRowsIn(connection, ACTIVATIONS),
        conversions: changedRowsIn(connection, CONVERSIONS),
      },
    },
  );

  beforeAll(async () => {
    const database = `referral_reconcile_${randomUUID().replaceAll('-', '')}`;
    const uri = localMongoDatabaseUri(mongoUri!, database);
    const options = { autoCreate: false, autoIndex: false };
    served = await mongoose
      .createConnection(uri, { ...options, monitorCommands: true })
      .asPromise();
    observed = await mongoose.createConnection(uri, options).asPromise();
    const models = [
      served.model(User.name, UserSchema),
      served.model(ReferralVisit.name, ReferralVisitSchema),
      served.model(ReferralClaim.name, ReferralClaimSchema),
      served.model(ReferralFunnelDay.name, ReferralFunnelDaySchema),
      served.model(QuestOutbox.name, QuestOutboxSchema),
    ];
    for (const model of models) {
      await model.createCollection();
      await model.createIndexes();
    }
    await served.createCollection(ACTIVATIONS);
    await served.createCollection(CONVERSIONS);
    module = await Test.createTestingModule({
      providers: [
        ReferralReconcileService,
        ReferralReconcileCron,
        { provide: getConnectionToken(), useValue: served },
        ...models.map((model) => ({
          provide: getModelToken(model.modelName),
          useValue: model,
        })),
      ],
    }).compile();
    cron = module.get(ReferralReconcileCron);
    reconcile = module.get(ReferralReconcileService);
  });

  beforeEach(async () => {
    for (const name of COLLECTIONS)
      await observed.collection(name).deleteMany({});
    fixtureEnv = Object.assign(
      Object.create(process.env) as NodeJS.ProcessEnv,
      {
        CRON_ENABLED: 'true',
        SCHEDULER_LOCK_ENABLED: '0',
        REFERRAL_RECONCILE_APPLY: undefined,
      },
    );
    const replaced = jest.replaceProperty(process, 'env', fixtureEnv);
    restoreEnv = () => replaced.restore();
    jest.useFakeTimers({
      now: NOW,
      doNotFake: [
        'nextTick',
        'setImmediate',
        'clearImmediate',
        'queueMicrotask',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'hrtime',
        'performance',
      ],
    });
    commandErrors.length = 0;
    runSpy = jest.spyOn(reconcile, 'run');
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((message) => {
        logLines.push({ level, message: String(message) });
      });
    }
  });

  afterEach(() => {
    if (served?.readyState === 1) commands.end();
    jest.restoreAllMocks();
    jest.useRealTimers();
    restoreEnv?.();
    expect(commandErrors).toEqual([]);
  });

  afterAll(async () => {
    try {
      if (module) expect(replay.unreplayed()).toEqual([]);
    } finally {
      try {
        await module?.close();
        if (observed?.readyState === 1) await observed.dropDatabase();
      } finally {
        await Promise.all([observed?.close(), served?.close()]);
      }
    }
  });

  async function member(_id: Types.ObjectId, overrides: Partial<User> = {}) {
    await observed.collection('users').insertOne({
      _id,
      id_firebase: `fixture-member-${_id.toHexString().slice(-2)}`,
      createdAt: JOINED,
      updatedAt: JOINED,
      ...overrides,
    });
  }

  async function visit(n: number, overrides: Partial<ReferralVisit> = {}) {
    await observed.collection('referralvisits').insertOne({
      _id: id(n),
      view_id: `fixture-view-${n}`,
      referral_code: CODE,
      link_shape: 'ref',
      consent_granted: true,
      device: 'android',
      first_seen_at: ARRIVED,
      last_seen_at: ARRIVED,
      converted_at: JOINED,
      converted_user_id: FRIEND,
      steps_reached: ['signup_completed'],
      trail: [],
      createdAt: ARRIVED,
      updatedAt: JOINED,
      ...overrides,
    });
  }

  async function seedRecoverableFriends() {
    await member(INVITER, { referral_code: CODE });
    await member(SECOND_INVITER, { referral_code: SECOND_CODE });
    await member(FRIEND, { verified_phone_e164: '+12025550117' }); // Fictional number.
    await member(LEGACY_FRIEND, { referred_by: '' });
    await member(DECOY, { referred_by: String(SECOND_INVITER) });
    await visit(21, {
      device: 'ios',
      consent_granted: false,
      first_seen_at: JOINED,
      last_seen_at: JOINED,
    });
    await visit(22);
    await visit(23, {
      converted_user_id: LEGACY_FRIEND,
      link_shape: 'referral_id',
      referral_code: String(SECOND_INVITER),
    });
    await visit(24, { converted_user_id: DECOY });
    await observed.collection(ACTIVATIONS).insertMany([
      { _id: id(31), user_id: FRIEND, status: 'provider_succeeded' },
      { _id: id(32), user_id: DECOY, status: 'pending' },
    ]);
    await observed.collection(CONVERSIONS).insertMany([
      { _id: id(41), user_id: LEGACY_FRIEND, conversion_status: 'paid' },
      { _id: id(42), user_id: DECOY, conversion_status: 'pending' },
    ]);
  }

  async function recordCron(name: string, apply?: string) {
    fixtureEnv.REFERRAL_RECONCILE_APPLY = apply;
    const state = reconcile as unknown as {
      friendState(userId: Types.ObjectId): Promise<unknown>;
    };
    const friendState = state.friendState.bind(reconcile);
    const observation = jest
      .spyOn(state, 'friendState')
      .mockImplementation(async (userId) => {
        try {
          return await commands.concurrently(() => friendState(userId));
        } catch (error) {
          // The nightly job catches errors. An observer failure must still
          // fail the fixture rather than be recorded as a production error.
          commandErrors.push(error);
          throw error;
        }
      });
    try {
      await replay(
        name,
        {
          entry: 'cron',
          cronEnabled: fixtureEnv.CRON_ENABLED,
          apply: apply ?? null,
          at: new Date(),
        },
        () => cron.run(),
      );
    } finally {
      observation.mockRestore();
    }
  }

  it('01-off-cron-does-not-dispatch', async () => {
    await seedRecoverableFriends();
    fixtureEnv.CRON_ENABLED = 'false';
    await recordCron('01-off-cron-does-not-dispatch', 'true');
  });

  it('02-off-service-does-not-read', async () => {
    await seedRecoverableFriends();
    fixtureEnv.CRON_ENABLED = 'false';
    fixtureEnv.REFERRAL_RECONCILE_APPLY = 'true';
    await replay(
      '02-off-service-does-not-read',
      { entry: 'service', cronEnabled: 'false', apply: 'true', at: NOW },
      () => reconcile.run(),
    );
  });

  it('03-dry-reports-recoverable-friends-without-writing', async () => {
    await seedRecoverableFriends();
    await recordCron('03-dry-reports-recoverable-friends-without-writing');
  });

  it('04-apply-credits-code-and-legacy-id-and-advances-steps', async () => {
    await seedRecoverableFriends();
    await recordCron(
      '04-apply-credits-code-and-legacy-id-and-advances-steps',
      'true',
    );
  });

  it('05-apply-again-preserves-credit-and-tally', async () => {
    await seedRecoverableFriends();
    fixtureEnv.REFERRAL_RECONCILE_APPLY = 'true';
    await cron.run();
    jest.setSystemTime(NEXT_NIGHT);
    await recordCron('05-apply-again-preserves-credit-and-tally', 'true');
  });

  it('06-ignores-late-self-cyclic-and-unknown-invitations', async () => {
    await member(INVITER, { referral_code: CODE });
    await member(SECOND_INVITER, {
      referral_code: SECOND_CODE,
      referred_by: String(FRIEND),
    });
    await member(FRIEND);
    await member(LEGACY_FRIEND, { referral_code: 'C6T4XP' });
    await member(DECOY);
    const unknown = id(6);
    await member(unknown);
    await visit(21, { referral_code: SECOND_CODE });
    await visit(22, {
      converted_user_id: LEGACY_FRIEND,
      referral_code: 'C6T4XP',
    });
    await visit(23, {
      converted_user_id: DECOY,
      first_seen_at: AFTER_JOIN,
      last_seen_at: AFTER_JOIN,
    });
    await visit(24, { converted_user_id: unknown, referral_code: 'D3F2GY' });
    await recordCron(
      '06-ignores-late-self-cyclic-and-unknown-invitations',
      'true',
    );
  });

  it('07-refused-outbox-and-claim-keep-the-credited-member', async () => {
    await member(INVITER, { referral_code: CODE });
    await member(FRIEND);
    await visit(21);
    const collections = ['quest_outbox', 'referralclaims'];
    const validate = (collection: string, validator: object) =>
      observed.db!.command({ collMod: collection, validator });
    try {
      for (const collection of collections) {
        await validate(collection, { fixture_accept_write: true });
      }
      await recordCron(
        '07-refused-outbox-and-claim-keep-the-credited-member',
        'true',
      );
    } finally {
      for (const collection of collections) await validate(collection, {});
    }
  });

  it('08-loop-through-a-merged-account-is-refused', async () => {
    // The inviter's `referred_by` names a closed account that was merged into
    // the friend. Only the hop's merge pointer turns that chain from clear
    // into one that reaches the friend.
    const closed = id(7);
    await member(INVITER, {
      referral_code: CODE,
      referred_by: String(closed),
    });
    await member(closed, { merged_into_user_id: FRIEND });
    await member(FRIEND);
    await visit(21);
    await recordCron('08-loop-through-a-merged-account-is-refused', 'true');
  });
});
