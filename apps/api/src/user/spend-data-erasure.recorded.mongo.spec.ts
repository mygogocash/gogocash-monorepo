import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { Logger, type Provider } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  SpendBankConnection,
  SpendBankConnectionSchema,
} from 'src/spend-data/schemas/spend-bank-connection.schema';
import {
  SpendCategory,
  SpendCategorySchema,
} from 'src/spend-data/schemas/spend-category.schema';
import {
  SpendImportJob,
  SpendImportJobSchema,
} from 'src/spend-data/schemas/spend-import-job.schema';
import { SpendTx, SpendTxSchema } from 'src/spend-data/schemas/spend-tx.schema';
import {
  SpendWallet,
  SpendWalletSchema,
} from 'src/spend-data/schemas/spend-wallet.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';

import { SaltEdgeCustomerClient } from './salt-edge-customer.client';
import { SPEND_DATA_ERASURE_PORT_PROVIDER } from './spend-data-erasure.mongo.adapter';
import { SpendDataErasureService } from './spend-data-erasure.service';

/**
 * #6404 Part 7, PR A: what the retained GoGoSpend erasure
 * (`SpendDataErasureService.purgeForUser`) sends and changes on a real
 * MongoDB replica set, recorded before its seven model calls move behind
 * `SpendDataErasurePort` in PR B. PR B adds one entry to `erasureProviders`
 * and replays these recordings unedited.
 *
 * Each step records the call and its answer (a rejection as a value), the
 * driver commands in full on the five collections and the views a failure
 * step uses, the rows the step changed, the Salt Edge stand-in's calls with
 * how many store commands had started when each ran, and every Nest log
 * line. The five deletes start in one `Promise.all`, so they are one
 * `concurrently` round, which also proves they started together.
 *
 * A store failure is a model on a view, never a spy on Mongoose, so the same
 * failure reaches the adapter after the move: the read-only view refuses
 * every write, and the failing view refuses the read. The import-job model
 * serves the in-flight update and the job delete, so the step that refuses
 * only the delete hands in that model with `deleteMany` sent to the job
 * view (`deletesThroughView`); the update still reaches the collection.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */

type Fields = Record<string, unknown>;
type Answer = boolean | { error: string } | { nonError: unknown };
type StepPlan = {
  /** The Salt Edge client: the stand-in (default), or none injected. */
  saltEdge?: 'stub' | 'none';
  /** What the stand-in's `isConfigured` answers (default true). */
  configured?: boolean;
  /** What `deleteCustomer` answers per id (default true). */
  answers?: Record<string, Answer>;
  /** The one call the store refuses, if any. */
  refuse?: 'connection-read' | 'job-update' | Collection;
  /** The `concurrently` rounds: C1, C2, then the five deletes. */
  groups: readonly number[];
};

const mongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = mongoUri ? describe : describe.skip;
const recordings = path.join(
  __dirname,
  '../test-support/recorded/spend-data-erasure',
);
const base = new Date('2099-03-10T03:00:00.000Z');
const old = new Date('2099-01-05T00:00:00.000Z');

const COLLECTIONS = [
  'spend_import_jobs',
  'spend_txs',
  'spend_wallets',
  'spend_categories',
  'spend_bank_connections',
] as const;
type Collection = (typeof COLLECTIONS)[number];
const readOnlyView = (collection: Collection) => `${collection}_read_only`;
const FAILING_READ_VIEW = 'spend_bank_connections_failing_read';
const LOGGED = new Set<string>([
  ...COLLECTIONS,
  ...COLLECTIONS.map(readOnlyView),
  FAILING_READ_VIEW,
]);

/** The five models, in the service's constructor order. */
const MODELS = [
  {
    name: SpendImportJob.name,
    schema: SpendImportJobSchema,
    collection: 'spend_import_jobs',
  },
  {
    name: SpendWallet.name,
    schema: SpendWalletSchema,
    collection: 'spend_wallets',
  },
  {
    name: SpendCategory.name,
    schema: SpendCategorySchema,
    collection: 'spend_categories',
  },
  { name: SpendTx.name, schema: SpendTxSchema, collection: 'spend_txs' },
  {
    name: SpendBankConnection.name,
    schema: SpendBankConnectionSchema,
    collection: 'spend_bank_connections',
  },
] as const;
type ModelSet = Record<string, Model<unknown>>;

function fixtureId(row: number) {
  return new Types.ObjectId(`6404a7${row.toString(16).padStart(18, '0')}`);
}

// THIRD < MEMBER < OTHER, and every decoy is stored before the member's rows.
const THIRD = fixtureId(0x10);
const MEMBER = fixtureId(0x20);
const OTHER = fixtureId(0x30);
const MEMBER_HEX = MEMBER.toHexString();

/**
 * The one provider list every step builds its module from. PR B adds
 * `SPEND_DATA_ERASURE_PORT_PROVIDER` here, and nothing else changes.
 */
function erasureProviders(
  models: ModelSet,
  saltEdge: object | undefined,
): Provider[] {
  return [
    SpendDataErasureService,
    SPEND_DATA_ERASURE_PORT_PROVIDER,
    ...MODELS.map(({ name }) => ({
      provide: getModelToken(name),
      useValue: models[name],
    })),
    ...(saltEdge
      ? [{ provide: SaltEdgeCustomerClient, useValue: saltEdge }]
      : []),
  ];
}

/**
 * The import-job model with only `deleteMany` sent to its read-only view:
 * the in-flight update still writes the collection, and the job delete is
 * refused by the server.
 */
function deletesThroughView(
  real: Model<unknown>,
  view: Model<unknown>,
): Model<unknown> {
  return new Proxy(real, {
    get(target, key) {
      if (key === 'deleteMany') return view.deleteMany.bind(view);
      const value: unknown = Reflect.get(target, key);
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

// Document keys stay as pairs so their order is part of replay equality.
const WIRE_METADATA = new Set([
  'lsid',
  'txnNumber',
  'autocommit',
  'startTransaction',
  '$db',
  '$clusterTime',
  'operationTime',
  '$readPreference',
]);
function wireValue(value: unknown): unknown {
  if (Array.isArray(value)) return Array.from(value as unknown[], wireValue);
  if (value instanceof Map)
    return Array.from(value, ([key, entry]) => [key, wireValue(entry)]);
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof Types.ObjectId) return { $oid: value.toHexString() };
  if (value && typeof value === 'object') {
    return Object.entries(value).map(([key, entry]) => [key, wireValue(entry)]);
  }
  return value;
}

/** A driver command on a logged collection, whole, without session fields. */
function erasureCommand(op: string, raw: Fields): unknown[] {
  const collection = raw[op];
  if (typeof collection !== 'string' || !LOGGED.has(collection)) return [];
  return [
    {
      op,
      collection,
      arguments: Object.entries(raw)
        .filter(([field]) => field !== op && !WIRE_METADATA.has(field))
        .map(([key, value]) => [key, wireValue(value)]),
    },
  ];
}

/** The first argument of a log line, cut before its first stack frame. */
function firstLine(message: unknown): string {
  return String(message).split('\n    at ')[0];
}

describeMongo('SpendDataErasureService before the #6404 Part 7 move', () => {
  jest.setTimeout(60_000);
  const database = `spend_erasure_${randomUUID().replaceAll('-', '')}`;
  let served: Connection;
  let observed: Connection;
  let realModels: ModelSet;
  let readOnlyModels: Record<Collection, Model<unknown>>;
  let failingReadModel: Model<unknown>;
  let testing: TestingModule | undefined;
  let service: SpendDataErasureService;
  let plan: StepPlan;

  /** Store commands started on a logged collection during the step. */
  let commandsStarted = 0;
  /** Delete commands of the step, by request id, and how many were answered. */
  const deletesStarted = new Set<number>();
  let deletesAnswered = 0;
  const harnessErrors: unknown[] = [];
  const calls: Fields[] = [];

  const commands = mongoCommandLog(
    () => served,
    [...LOGGED],
    (op, raw) => {
      try {
        return erasureCommand(op, raw);
      } catch (error) {
        harnessErrors.push(error);
        return [];
      }
    },
  );
  const logs: Array<{ level: string; context: unknown; message: string }> = [];
  const loggerSpies: jest.SpyInstance[] = [];
  const replay = recordedServiceCalls(recordings, {
    effects: {
      ...Object.fromEntries(
        COLLECTIONS.map((name) => [name, changedRowsIn(() => observed, name)]),
      ),
      calls: {
        begin: () => {
          calls.length = 0;
          commandsStarted = 0;
          deletesStarted.clear();
          deletesAnswered = 0;
        },
        end: () => calls.splice(0),
      },
      logs: {
        begin() {
          logs.length = 0;
          for (const level of [
            'log',
            'error',
            'warn',
            'debug',
            'verbose',
            'fatal',
          ] as const) {
            loggerSpies.push(
              jest.spyOn(Logger.prototype, level).mockImplementation(function (
                this: { context?: unknown },
                message: unknown,
              ) {
                logs.push({
                  level,
                  context: this.context ?? null,
                  message: firstLine(message),
                });
              }),
            );
          }
        },
        end() {
          for (const spy of loggerSpies.splice(0)) spy.mockRestore();
          return logs.splice(0);
        },
      },
      // Last, so it starts after every other source has read and stops first.
      commands,
    },
  });

  beforeAll(async () => {
    const uri = localMongoDatabaseUri(mongoUri!, database);
    const options = { autoCreate: false, autoIndex: false };
    served = await mongoose
      .createConnection(uri, { ...options, monitorCommands: true })
      .asPromise();
    observed = await mongoose.createConnection(uri, options).asPromise();

    realModels = {};
    for (const { name, schema, collection } of MODELS) {
      const model = served.model<unknown>(name, schema, collection);
      await model.createCollection();
      await model.createIndexes();
      realModels[name] = model;
    }
    readOnlyModels = {} as Record<Collection, Model<unknown>>;
    for (const { name, schema, collection } of MODELS) {
      await observed.db!.createCollection(readOnlyView(collection), {
        viewOn: collection,
        pipeline: [],
      });
      readOnlyModels[collection] = served.model<unknown>(
        `${name}ReadOnly`,
        schema,
        readOnlyView(collection),
      );
    }
    await createFailingView(
      observed,
      'spend_bank_connections',
      FAILING_READ_VIEW,
    );
    failingReadModel = served.model<unknown>(
      `${SpendBankConnection.name}FailingRead`,
      SpendBankConnectionSchema,
      FAILING_READ_VIEW,
    );

    const client = served.getClient();
    client.on('commandStarted', (event) => {
      if (erasureCommand(event.commandName, event.command).length > 0) {
        commandsStarted += 1;
      }
      if (event.commandName === 'delete') deletesStarted.add(event.requestId);
    });
    const answered = (event: { requestId: number }) => {
      if (deletesStarted.has(event.requestId)) deletesAnswered += 1;
    };
    client.on('commandSucceeded', answered);
    client.on('commandFailed', answered);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    loggerSpies.length = 0;
    jest.useRealTimers();
    await testing?.close();
    testing = undefined;
    expect(harnessErrors.splice(0)).toEqual([]);
  });

  afterAll(async () => {
    try {
      checkEveryStepReplayed(replay.unreplayed(), recordings, jestRunFilter());
    } finally {
      await testing?.close();
      await observed?.dropDatabase();
      await observed?.close();
      await served?.close();
    }
  });

  /**
   * After a refused delete, `Promise.all` rejects while the other four may
   * still be in flight: wait until the client has answered all five, so the
   * row effects and the command log are not racy. No delete started means
   * none will (the rejection came before the `Promise.all`).
   */
  async function settleDeletes(): Promise<void> {
    if (deletesStarted.size === 0) return;
    const deadline = Date.now() + 10_000;
    while (deletesStarted.size < 5 || deletesAnswered < deletesStarted.size) {
      if (Date.now() > deadline) {
        harnessErrors.push(
          new Error(
            `settleDeletes: ${deletesAnswered} of ${deletesStarted.size} deletes answered`,
          ),
        );
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  function describeError(error: unknown): Fields {
    if (!(error instanceof Error)) return { thrown: String(error) };
    const { code, codeName } = error as Error & {
      code?: unknown;
      codeName?: unknown;
    };
    return {
      name: error.name,
      ...(code !== undefined ? { code } : {}),
      ...(codeName !== undefined ? { codeName } : {}),
      message: error.message.replaceAll(database, '<db>'),
    };
  }

  function saltEdgeStub(configured: boolean, answers: Record<string, Answer>) {
    return {
      isConfigured: () => {
        calls.push({
          method: 'isConfigured',
          commandsStartedBefore: commandsStarted,
        });
        return configured;
      },
      deleteCustomer: async (customerId: string) => {
        calls.push({
          method: 'deleteCustomer',
          customerId,
          commandsStartedBefore: commandsStarted,
        });
        const answer = Object.prototype.hasOwnProperty.call(answers, customerId)
          ? answers[customerId]
          : true;
        if (typeof answer === 'boolean') return answer;
        if ('error' in answer) throw new Error(answer.error);
        throw answer.nonError;
      },
    };
  }

  function modelsFor(refuse: StepPlan['refuse']): ModelSet {
    const models = { ...realModels };
    if (refuse === 'connection-read') {
      models[SpendBankConnection.name] = failingReadModel;
    } else if (refuse === 'job-update') {
      models[SpendImportJob.name] = readOnlyModels.spend_import_jobs;
    } else if (refuse === 'spend_import_jobs') {
      models[SpendImportJob.name] = deletesThroughView(
        realModels[SpendImportJob.name],
        readOnlyModels.spend_import_jobs,
      );
    } else if (refuse) {
      const entry = MODELS.find(({ collection }) => collection === refuse)!;
      models[entry.name] = readOnlyModels[refuse];
    }
    return models;
  }

  async function insert(collection: Collection, ...rows: Fields[]) {
    if (rows.length > 0) await observed.collection(collection).insertMany(rows);
  }

  // Row shapes as the removed import and bank link wrote them, timestamps
  // included. `n` keeps every unique key distinct.
  function job(owner: unknown, n: number, status: string, fields: Fields = {}) {
    return {
      _id: fixtureId(0x1000 + n),
      user_id: owner,
      mapper: 'spendee',
      import_hash: `fx-hash-${n}`,
      status,
      error_code: null,
      parsed_sum_minor: 12050,
      file_sum_minor: 12050,
      row_ok: 1,
      row_reject: 0,
      started_at: old,
      attempts: 1,
      finished_at: null,
      payload: Buffer.from(`date,amount\n2099-01-04,${n}\n`),
      filename: `fx-${n}.csv`,
      createdAt: old,
      updatedAt: old,
      ...fields,
    };
  }
  function tx(owner: unknown, n: number) {
    return {
      _id: fixtureId(0x2000 + n),
      user_id: owner,
      wallet_id: fixtureId(0x3000 + n),
      category_id: fixtureId(0x4000 + n),
      type: 'expense',
      amount_minor: 12050 + n,
      occurred_on: '2099-01-04',
      note: '',
      merchant: `Fx merchant ${n}`,
      external_ref: '',
      tags: [],
      source: 'manual',
      import_id: null,
      fingerprint: `fx-fp-${n}`,
      createdAt: old,
      updatedAt: old,
    };
  }
  function wallet(owner: unknown, n: number) {
    return {
      _id: fixtureId(0x3000 + n),
      user_id: owner,
      name: `Fx wallet ${n}`,
      kind: 'cash',
      currency: 'THB',
      source: 'manual',
      import_id: null,
      createdAt: old,
      updatedAt: old,
    };
  }
  function category(owner: unknown, n: number) {
    return {
      _id: fixtureId(0x4000 + n),
      user_id: owner,
      name: `Fx category ${n}`,
      type: 'expense',
      source: 'manual',
      createdAt: old,
      updatedAt: old,
    };
  }
  function connection(owner: unknown, n: number, fields: Fields = {}) {
    return {
      _id: fixtureId(0x5000 + n),
      user_id: owner,
      saltedge_customer_id: `fx-cus-${String(n).padStart(2, '0')}`,
      connection_id: `fx-conn-${n}`,
      provider_code: 'fx_provider',
      status: 'active',
      createdAt: old,
      updatedAt: old,
      ...fields,
    };
  }

  /**
   * THIRD's, OTHER's and the hex-string rows, in every collection, stored
   * before the member's. THIRD holds a running job (only `user_id` keeps it
   * out of the update), OTHER a queued one, and the hex-string row stores
   * MEMBER's id as text, which no command matches.
   */
  async function seedDecoys() {
    await insert(
      'spend_import_jobs',
      job(THIRD, 1, 'running'),
      job(OTHER, 2, 'queued'),
      job(MEMBER_HEX, 3, 'running'),
    );
    await insert('spend_txs', tx(THIRD, 1), tx(OTHER, 2), tx(MEMBER_HEX, 3));
    await insert(
      'spend_wallets',
      wallet(THIRD, 1),
      wallet(OTHER, 2),
      wallet(MEMBER_HEX, 3),
    );
    await insert(
      'spend_categories',
      category(THIRD, 1),
      category(OTHER, 2),
      category(MEMBER_HEX, 3),
    );
    await insert(
      'spend_bank_connections',
      connection(THIRD, 91, { saltedge_customer_id: 'fx-cus-third' }),
      connection(OTHER, 92, { saltedge_customer_id: 'fx-cus-other' }),
      connection(MEMBER_HEX, 93, { saltedge_customer_id: 'fx-cus-hex' }),
    );
  }

  /** The member's jobs: the in-flight one (if any) beside a finished and a failed one. */
  async function seedMemberJobs(inFlight: 'running' | 'queued' | null) {
    await insert(
      'spend_import_jobs',
      ...(inFlight ? [job(MEMBER, 10, inFlight)] : []),
      job(MEMBER, 11, 'succeeded', { finished_at: old, payload: null }),
      job(MEMBER, 12, 'failed', {
        error_code: 'PARSE_ABORTED',
        finished_at: old,
        payload: null,
      }),
    );
  }

  /** The member's rows in the four collections besides the jobs. */
  async function seedMemberDiary() {
    await insert('spend_txs', tx(MEMBER, 10), tx(MEMBER, 11));
    await insert('spend_wallets', wallet(MEMBER, 10));
    await insert('spend_categories', category(MEMBER, 10));
  }

  /** Decoys, then the member's rows everywhere, with the given bank links. */
  async function seedMember(
    connections: Fields[] = [connection(MEMBER, 1), connection(MEMBER, 2)],
    inFlight: 'running' | 'queued' | null = 'running',
  ) {
    await seedDecoys();
    await seedMemberJobs(inFlight);
    await seedMemberDiary();
    await insert('spend_bank_connections', ...connections);
  }

  function step(
    number: number,
    label: string,
    stepPlan: StepPlan,
    arrange: () => Promise<void>,
  ) {
    const name = `${String(number).padStart(3, '0')}-${label}`;
    const now = new Date(base.getTime() + number * 60_000);
    it(name, async () => {
      await replay(
        name,
        { method: 'purgeForUser', userId: MEMBER_HEX },
        async () => {
          // The service's rejection is captured inside the round, so a
          // refusal by the command log itself still fails the step.
          const rejection = await commands.concurrently(
            async () => {
              try {
                await service.purgeForUser(MEMBER);
                return undefined;
              } catch (error) {
                await settleDeletes();
                return describeError(error);
              }
            },
            { groups: plan.groups },
          );
          return rejection === undefined ? undefined : { rejected: rejection };
        },
        async () => {
          plan = stepPlan;
          jest.useFakeTimers({
            now,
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
          // No step may reach Salt Edge over the network.
          jest.spyOn(globalThis, 'fetch').mockImplementation(async () => {
            calls.push({ method: 'fetch' });
            throw new Error('Fixture: no network');
          });
          let saltEdge: object | undefined;
          if (stepPlan.saltEdge === 'none') {
            delete process.env.SALT_EDGE_APP_ID;
            delete process.env.SALT_EDGE_SECRET;
            const realIsConfigured =
              SaltEdgeCustomerClient.prototype.isConfigured;
            jest
              .spyOn(SaltEdgeCustomerClient.prototype, 'isConfigured')
              .mockImplementation(function (this: SaltEdgeCustomerClient) {
                const configured = realIsConfigured.call(this);
                calls.push({
                  method: 'client.isConfigured',
                  answered: configured,
                  commandsStartedBefore: commandsStarted,
                });
                return configured;
              });
          } else {
            saltEdge = saltEdgeStub(
              stepPlan.configured ?? true,
              stepPlan.answers ?? {},
            );
          }
          testing = await Test.createTestingModule({
            providers: erasureProviders(modelsFor(stepPlan.refuse), saltEdge),
          }).compile();
          service = testing.get(SpendDataErasureService);
          for (const collection of COLLECTIONS) {
            await observed.collection(collection).deleteMany({});
          }
          await arrange();
        },
      );
    });
  }

  const configuredRounds = [1, 1, 5] as const;

  step(
    1,
    'configured-revokes-two-customers-and-erases-a-running-job',
    { groups: configuredRounds },
    () => seedMember(),
  );
  step(2, 'configured-erases-a-queued-job', { groups: configuredRounds }, () =>
    seedMember(undefined, 'queued'),
  );
  step(3, 'no-in-flight-job-marks-nothing', { groups: configuredRounds }, () =>
    seedMember(undefined, null),
  );
  step(
    4,
    'configured-without-bank-connection-revokes-nothing',
    { groups: configuredRounds },
    () => seedMember([]),
  );
  step(
    5,
    'not-configured-sends-no-connection-read',
    { configured: false, groups: [1, 5] },
    () => seedMember(),
  );
  step(
    6,
    'no-client-injected-and-salt-edge-unset',
    { saltEdge: 'none', groups: [1, 5] },
    () => seedMember(),
  );
  step(
    7,
    'blank-empty-and-missing-customer-ids-are-skipped',
    { groups: configuredRounds },
    () =>
      seedMember([
        connection(MEMBER, 1, { saltedge_customer_id: '   ' }),
        connection(MEMBER, 2, { saltedge_customer_id: '' }),
        (() => {
          const row: Fields = connection(MEMBER, 3);
          delete row.saltedge_customer_id;
          return row;
        })(),
      ]),
  );
  step(
    8,
    'padded-customer-id-is-revoked-untrimmed',
    { groups: configuredRounds },
    () =>
      seedMember([
        connection(MEMBER, 1, { saltedge_customer_id: ' fx-cus-p ' }),
        connection(MEMBER, 2, { saltedge_customer_id: 'fx-cus-q' }),
      ]),
  );
  step(
    9,
    'revoke-error-is-logged-and-the-purge-continues',
    {
      answers: { 'fx-cus-01': { error: 'saltedge_406' } },
      groups: configuredRounds,
    },
    () => seedMember(),
  );
  step(
    10,
    'revoke-non-error-rejection-is-logged-as-text',
    {
      answers: { 'fx-cus-02': { nonError: 'fixture non-error refusal' } },
      groups: configuredRounds,
    },
    () => seedMember(),
  );
  step(
    11,
    'revoke-answering-false-logs-nothing',
    { answers: { 'fx-cus-01': false }, groups: configuredRounds },
    () => seedMember(),
  );
  step(
    12,
    'numeric-customer-id-rejects-before-any-revoke',
    { groups: [1] },
    () =>
      seedMember([
        connection(MEMBER, 1),
        connection(MEMBER, 2, { saltedge_customer_id: 4040 }),
      ]),
  );
  step(
    13,
    'connection-read-fails',
    { refuse: 'connection-read', groups: [1] },
    () => seedMember(),
  );
  step(
    14,
    'in-flight-job-update-refused',
    { refuse: 'job-update', groups: [1, 1] },
    () => seedMember(),
  );
  step(
    15,
    'import-job-delete-refused',
    { refuse: 'spend_import_jobs', groups: configuredRounds },
    () => seedMember(),
  );
  step(
    16,
    'tx-delete-refused',
    { refuse: 'spend_txs', groups: configuredRounds },
    () => seedMember(),
  );
  step(
    17,
    'wallet-delete-refused',
    { refuse: 'spend_wallets', groups: configuredRounds },
    () => seedMember(),
  );
  step(
    18,
    'category-delete-refused',
    { refuse: 'spend_categories', groups: configuredRounds },
    () => seedMember(),
  );
  step(
    19,
    'bank-connection-delete-refused',
    { refuse: 'spend_bank_connections', groups: configuredRounds },
    () => seedMember(),
  );
  // The data as step 19 left it: only the member's bank links remain.
  step(
    20,
    'retry-after-a-refused-bank-connection-delete',
    { groups: configuredRounds },
    async () => {
      await seedDecoys();
      await insert(
        'spend_bank_connections',
        connection(MEMBER, 1),
        connection(MEMBER, 2),
      );
    },
  );
  step(21, 'member-with-no-rows', { groups: configuredRounds }, () =>
    seedDecoys(),
  );
});
