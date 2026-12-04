import { mongo, Types, type ClientSession } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  mongoSessionOf,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { AggregatePolicyCommandDto } from './dto/aggregate-policy.dto';
import { MongoPolicyAggregateAdapter } from './policy-aggregate.mongo.adapter';
import { PolicyAggregateService } from './policy-aggregate.service';
import { parseAggregatePolicyJson } from './policy-write';

/**
 * #6462 Part 12: each method of `MongoPolicyAggregateAdapter` sends the call
 * `PolicyAggregateService` sent before the move, byte for byte. The model
 * stand-ins record each call with its chain; `wire` prints it with every key
 * in the order it was built (an ObjectId as `{ $oid }`, a date as
 * `{ $date }`, the run's session as `"<session>"`), so a reordered filter,
 * `$set` or option fails here, where `toEqual` would not see it. A real
 * driver session with an open transaction (no server is reached) makes the
 * token live, and `toBe` pins that the run's own session is the one sent.
 */

type Chain = { name: string; args: unknown[] };
type Call = { model: string; method: string; args: unknown[]; chain: Chain[] };

const NOW = new Date('2026-11-23T03:00:00.000Z');
const LEASE = new Date('2026-11-23T03:02:00.000Z');
const CATEGORY_HEX = '646212000000000000000d01';
const EXCLUDE_HEX = '646212000000000000000d02';
const ROW_ID = new Types.ObjectId('646212000000000000000d03');
const FENCE = {
  request_key: 'shape-key',
  payload_hash: 'f'.repeat(64),
  attempt_token: 'shape-attempt',
};

let session: ClientSession;
const client = new mongo.MongoClient('mongodb://127.0.0.1:9');

function wire(value: unknown): string {
  const plainOf = (item: unknown): unknown => {
    if (item === session) return '<session>';
    if (item instanceof Types.ObjectId) return { $oid: item.toHexString() };
    if (item instanceof Date) return { $date: item.toISOString() };
    if (Array.isArray(item)) return item.map(plainOf);
    if (item && typeof item === 'object') {
      return Object.fromEntries(
        Object.entries(item).map(([key, inner]) => [key, plainOf(inner)]),
      );
    }
    return item;
  };
  return JSON.stringify(plainOf(value));
}

/**
 * An answer per `<model>.<method>`: a value, an error to reject with, or a
 * function of the call's arguments.
 */
function harness(answers: Partial<Record<string, unknown>> = {}) {
  const calls: Call[] = [];
  /** Each read as it is sent (its `then`), named by its filter's keys. */
  const sent: string[] = [];
  const model = (name: string) => {
    const query =
      (method: string) =>
      (...args: unknown[]) => {
        const call: Call = { model: name, method, args, chain: [] };
        calls.push(call);
        const chain: Record<string, unknown> = {};
        for (const link of ['limit', 'session', 'lean']) {
          chain[link] = (...linkArgs: unknown[]) => {
            call.chain.push({ name: link, args: linkArgs });
            return chain;
          };
        }
        chain.then = (
          resolve: (value: unknown) => unknown,
          reject: (reason: unknown) => unknown,
        ) => {
          sent.push(
            `${name}.${method}[${Object.keys((args[0] ?? {}) as object).join(',')}]`,
          );
          const given = answers[`${name}.${method}`];
          const answer =
            typeof given === 'function'
              ? (given as (args: unknown[]) => unknown)(args)
              : given;
          return answer instanceof Error
            ? Promise.reject(answer).then(resolve, reject)
            : Promise.resolve(answer ?? null).then(resolve, reject);
        };
        return chain;
      };
    return {
      find: query('find'),
      findOne: query('findOne'),
      findOneAndUpdate: query('findOneAndUpdate'),
      create: async (...args: unknown[]) => {
        calls.push({ model: name, method: 'create', args, chain: [] });
        const answer = answers[`${name}.create`];
        if (answer instanceof Error) throw answer;
        return args[0];
      },
    };
  };
  const hello = jest.fn(async () => ({
    setName: 'rs0',
    logicalSessionTimeoutMinutes: 30,
  }));
  const connection = { db: { admin: () => ({ command: hello }) } };
  const adapter = new MongoPolicyAggregateAdapter(
    connection as never,
    model('Category') as never,
    model('Policy') as never,
    model('PolicyLifecycleCommand') as never,
    model('PolicyCategorySource') as never,
  );
  return { adapter, calls, sent, hello, connection };
}

const leaseRanOut = {
  $or: [
    { lease_expires_at: { $lte: NOW } },
    { lease_expires_at: { $exists: false } },
  ],
};
const activeLifecycle = {
  $or: [
    { lifecycle_status: 'active' },
    { lifecycle_status: { $exists: false } },
  ],
};
const lean = [{ name: 'lean', args: [] }];
const inSession = [
  { name: 'session', args: [] as unknown[] },
  { name: 'lean', args: [] },
];

describe('MongoPolicyAggregateAdapter: the calls it sends (#6462 Part 12)', () => {
  let tx: TransactionToken;

  beforeEach(() => {
    session = client.startSession();
    session.startTransaction();
    tx = mongoTokenFor(session);
    inSession[0].args = [session];
  });

  afterEach(async () => {
    await session.endSession();
  });

  afterAll(async () => {
    await client.close();
  });

  it('inspectTransactionCapability sends hello: 1 on its connection and answers the reply read', async () => {
    const { adapter, hello } = harness();

    await expect(adapter.inspectTransactionCapability()).resolves.toEqual({
      supported: true,
      topology: 'replica-set',
    });
    expect(hello.mock.calls).toEqual([[{ hello: 1 }]]);
  });

  it('inspectTransactionCapability answers unsupported, naming only the error class, when hello fails or no database is open', async () => {
    const failing = harness();
    failing.hello.mockRejectedValueOnce(
      new mongo.MongoServerError({ message: 'mongodb://user:secret@host' }),
    );
    await expect(
      failing.adapter.inspectTransactionCapability(),
    ).resolves.toEqual({
      supported: false,
      topology: 'unavailable',
      reason: 'MongoDB transaction capability check failed (MongoServerError)',
    });

    const closed = new MongoPolicyAggregateAdapter(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(closed.inspectTransactionCapability()).resolves.toEqual({
      supported: false,
      topology: 'unavailable',
      reason: 'MongoDB connection is not ready',
    });
  });

  it('expiredCommands sends commands.find(status $in, lease $or).limit(n).lean() and answers plain rows, ids as text', async () => {
    const { adapter, calls } = harness({
      'PolicyLifecycleCommand.find': [
        { _id: ROW_ID, category_id: ROW_ID, lease_expires_at: NOW },
      ],
    });

    const rows = await adapter.expiredCommands(NOW, 7);

    expect(wire(calls)).toBe(
      wire([
        {
          model: 'PolicyLifecycleCommand',
          method: 'find',
          args: [
            {
              status: { $in: ['processing', 'compensating'] },
              ...leaseRanOut,
            },
          ],
          chain: [
            { name: 'limit', args: [7] },
            { name: 'lean', args: [] },
          ],
        },
      ]),
    );
    expect(rows).toEqual([
      {
        _id: ROW_ID.toHexString(),
        category_id: ROW_ID.toHexString(),
        lease_expires_at: NOW,
      },
    ]);
  });

  it('commandByRequestKey sends findOne({ request_key: { $eq } }) with no session for null, and the run session alone with a token', async () => {
    const { adapter, calls } = harness({
      'PolicyLifecycleCommand.findOne': { _id: ROW_ID, request_key: 'k' },
    });

    expect(await adapter.commandByRequestKey('shape-key', null)).toEqual({
      _id: ROW_ID.toHexString(),
      request_key: 'k',
    });
    await adapter.commandByRequestKey('shape-key', tx);

    const filter = { request_key: { $eq: 'shape-key' } };
    expect(wire(calls)).toBe(
      wire([
        {
          model: 'PolicyLifecycleCommand',
          method: 'findOne',
          args: [filter],
          chain: lean,
        },
        {
          model: 'PolicyLifecycleCommand',
          method: 'findOne',
          args: [filter],
          chain: inSession,
        },
      ]),
    );
    expect(calls[1].chain[0].args[0]).toBe(session);
  });

  it('createCommand sends create([command, the category id an ObjectId], { session }) in the given key order', async () => {
    const { adapter, calls } = harness();
    const command = {
      request_key: 'shape-key',
      payload_hash: 'f'.repeat(64),
      category_id: CATEGORY_HEX,
      status: 'processing' as const,
      attempt_token: 'shape-attempt',
      lease_expires_at: LEASE,
      attempts: 1,
    };

    await adapter.createCommand(command, tx);

    expect(wire(calls)).toBe(
      wire([
        {
          model: 'PolicyLifecycleCommand',
          method: 'create',
          args: [
            [{ ...command, category_id: new Types.ObjectId(CATEGORY_HEX) }],
            { session },
          ],
          chain: [],
        },
      ]),
    );
    expect((calls[0].args[1] as { session: unknown }).session).toBe(session);
  });

  it('createCommand turns a duplicate key into DuplicateKeyError and poisons the token; any other error leaves as it is and the token lives', async () => {
    const duplicate = Object.assign(new Error('E11000 duplicate key'), {
      code: 11000,
    });
    const first = harness({ 'PolicyLifecycleCommand.create': duplicate });
    const command = {
      request_key: 'shape-key',
      payload_hash: 'f'.repeat(64),
      category_id: CATEGORY_HEX,
      status: 'processing' as const,
      attempt_token: 'shape-attempt',
      lease_expires_at: LEASE,
      attempts: 1,
    };

    const error = await first.adapter.createCommand(command, tx).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(DuplicateKeyError);
    expect((error as DuplicateKeyError).cause).toBe(duplicate);
    expect(() => mongoSessionOf(tx)).toThrow(error as Error);

    const other = Object.assign(new Error('operation exceeded time limit'), {
      code: 50,
    });
    const second = harness({ 'PolicyLifecycleCommand.create': other });
    const liveSession = client.startSession();
    liveSession.startTransaction();
    const live = mongoTokenFor(liveSession);
    await expect(second.adapter.createCommand(command, live)).rejects.toBe(
      other,
    );
    expect(mongoSessionOf(live)).toBe(liveSession);
    await liveSession.endSession();
  });

  const update = (
    filter: Record<string, unknown>,
    change: Record<string, unknown>,
    options: Record<string, unknown>,
  ) => ({
    model: 'PolicyLifecycleCommand',
    method: 'findOneAndUpdate',
    args: [filter, change, options],
    chain: lean,
  });

  it('failExpiredAttempt sends the fenced processing filter with the lease $or, $set status and error, $unset the lease, after, in the session', async () => {
    const { adapter, calls } = harness({
      'PolicyLifecycleCommand.findOneAndUpdate': { _id: ROW_ID },
    });

    expect(await adapter.failExpiredAttempt(FENCE, NOW, 'gone', tx)).toEqual({
      _id: ROW_ID.toHexString(),
    });

    expect(wire(calls)).toBe(
      wire([
        update(
          { ...FENCE, status: 'processing', ...leaseRanOut },
          {
            $set: { status: 'failed', last_error: 'gone' },
            $unset: { lease_expires_at: 1 },
          },
          { returnDocument: 'after', session },
        ),
      ]),
    );
    expect((calls[0].args[2] as { session: unknown }).session).toBe(session);
  });

  it('reclaimExpiredAttempt sends the fenced processing filter with the lease $or and no media, $set the claim, $unset three, $inc attempts, after, in the session', async () => {
    const { adapter, calls } = harness();

    await adapter.reclaimExpiredAttempt(
      FENCE,
      NOW,
      { attempt_token: 'next', lease_expires_at: LEASE },
      tx,
    );

    expect(wire(calls)).toBe(
      wire([
        update(
          {
            ...FENCE,
            status: 'processing',
            ...leaseRanOut,
            'planned_asset.object_key': { $exists: false },
            upload_state: { $exists: false },
          },
          {
            $set: { attempt_token: 'next', lease_expires_at: LEASE },
            $unset: {
              compensation_token: 1,
              compensation_claimed_at: 1,
              last_error: 1,
            },
            $inc: { attempts: 1 },
          },
          { returnDocument: 'after', session },
        ),
      ]),
    );
  });

  it('reclaimFailedAttempt sends the fenced failed filter with no media, $set processing and the claim, $unset three, $inc attempts, after, in the session', async () => {
    const { adapter, calls } = harness();

    await adapter.reclaimFailedAttempt(
      FENCE,
      { attempt_token: 'next', lease_expires_at: LEASE },
      tx,
    );

    expect(wire(calls)).toBe(
      wire([
        update(
          {
            ...FENCE,
            status: 'failed',
            'planned_asset.object_key': { $exists: false },
            upload_state: { $exists: false },
          },
          {
            $set: {
              status: 'processing',
              attempt_token: 'next',
              lease_expires_at: LEASE,
            },
            $unset: {
              compensation_token: 1,
              compensation_claimed_at: 1,
              last_error: 1,
            },
            $inc: { attempts: 1 },
          },
          { returnDocument: 'after', session },
        ),
      ]),
    );
  });

  const COMPENSATION = {
    compensation_token: 'comp',
    last_error: 'why',
    lease_expires_at: LEASE,
  };
  const compensating = {
    $set: {
      status: 'compensating',
      compensation_token: 'comp',
      last_error: 'why',
      lease_expires_at: LEASE,
    },
    $unset: { compensation_claimed_at: 1 },
  };

  it('beginCompensation sends the fenced processing filter alone, $set compensating with the claim, $unset the claim time, after, in the session', async () => {
    const { adapter, calls } = harness();

    await adapter.beginCompensation(FENCE, COMPENSATION, tx);

    expect(wire(calls)).toBe(
      wire([
        update({ ...FENCE, status: 'processing' }, compensating, {
          returnDocument: 'after',
          session,
        }),
      ]),
    );
  });

  it('moveExpiredToCompensation sends the fenced processing filter with the lease $or and the media $and/$or; the session only with a token', async () => {
    const { adapter, calls } = harness();

    await adapter.moveExpiredToCompensation(FENCE, NOW, COMPENSATION, null);
    await adapter.moveExpiredToCompensation(FENCE, NOW, COMPENSATION, tx);

    const filter = {
      ...FENCE,
      status: 'processing',
      ...leaseRanOut,
      $and: [
        {
          $or: [
            { 'planned_asset.object_key': { $exists: true } },
            { upload_state: { $exists: true } },
          ],
        },
      ],
    };
    expect(wire(calls)).toBe(
      wire([
        update(filter, compensating, { returnDocument: 'after' }),
        update(filter, compensating, { returnDocument: 'after', session }),
      ]),
    );
    expect((calls[1].args[2] as { session: unknown }).session).toBe(session);
  });

  it('renewExpiredCompensation sends the fenced compensating filter with the held token and the lease $or, $set the renewal; the session only with a token', async () => {
    const { adapter, calls } = harness();
    const renewal = { compensation_token: 'next', lease_expires_at: LEASE };

    await adapter.renewExpiredCompensation(FENCE, 'held', NOW, renewal, null);
    await adapter.renewExpiredCompensation(FENCE, 'held', NOW, renewal, tx);

    const filter = {
      ...FENCE,
      status: 'compensating',
      compensation_token: 'held',
      ...leaseRanOut,
    };
    const change = {
      $set: { compensation_token: 'next', lease_expires_at: LEASE },
      $unset: { compensation_claimed_at: 1 },
    };
    expect(wire(calls)).toBe(
      wire([
        update(filter, change, { returnDocument: 'after' }),
        update(filter, change, { returnDocument: 'after', session }),
      ]),
    );
  });

  it('activeCategory and categoryPolicy send their findOne by the category ObjectId, with no session, and answer plain rows', async () => {
    const { adapter, calls } = harness({
      'Category.findOne': { _id: ROW_ID },
      'Policy.findOne': { _id: ROW_ID, category_id: ROW_ID },
    });

    expect(await adapter.activeCategory(CATEGORY_HEX)).toEqual({
      _id: ROW_ID.toHexString(),
    });
    expect(await adapter.categoryPolicy(CATEGORY_HEX)).toEqual({
      _id: ROW_ID.toHexString(),
      category_id: ROW_ID.toHexString(),
    });

    const id = new Types.ObjectId(CATEGORY_HEX);
    expect(wire(calls)).toBe(
      wire([
        {
          model: 'Category',
          method: 'findOne',
          args: [{ _id: id, ...activeLifecycle }],
          chain: lean,
        },
        {
          model: 'Policy',
          method: 'findOne',
          args: [{ category_id: id }],
          chain: lean,
        },
      ]),
    );
  });

  it('the source reads send their findOne, the category $ne only with a category, and the session only with a token', async () => {
    const { adapter, calls } = harness();

    await adapter.tombstonedSource('src', null);
    await adapter.tombstonedSource('src', tx);
    await adapter.activeSourceOfAnotherCategory('src', CATEGORY_HEX, null);
    await adapter.activeSourceOfAnotherCategory('src', null, tx);

    const source = (filter: Record<string, unknown>, chain: Chain[]) => ({
      model: 'PolicyCategorySource',
      method: 'findOne',
      args: [filter],
      chain,
    });
    expect(wire(calls)).toBe(
      wire([
        source({ source_key: 'src', tombstoned: true }, lean),
        source({ source_key: 'src', tombstoned: true }, inSession),
        source(
          {
            source_key: 'src',
            active: true,
            category_id: { $ne: new Types.ObjectId(CATEGORY_HEX) },
          },
          lean,
        ),
        source({ source_key: 'src', active: true }, inSession),
      ]),
    );
  });

  it('the duplicate-name reads send the name and the excluded id before the lifecycle $or, the legacy read its projection, and the session only with a token', async () => {
    const { adapter, calls } = harness({
      'Category.find': [{ _id: ROW_ID, name: 'Legacy' }],
    });

    await adapter.activeCategoryNamed('travel', EXCLUDE_HEX, null);
    await adapter.activeCategoryNamed('travel', null, tx);
    expect(await adapter.activeLegacyCategoryNames(EXCLUDE_HEX, null)).toEqual([
      { _id: ROW_ID.toHexString(), name: 'Legacy' },
    ]);
    await adapter.activeLegacyCategoryNames(null, tx);

    const exclude = { _id: { $ne: new Types.ObjectId(EXCLUDE_HEX) } };
    const category = (
      method: string,
      args: unknown[],
      chain: Chain[],
    ): Call => ({ model: 'Category', method, args, chain });
    expect(wire(calls)).toBe(
      wire([
        category(
          'findOne',
          [{ name_normalized: 'travel', ...exclude, ...activeLifecycle }],
          lean,
        ),
        category(
          'findOne',
          [{ name_normalized: 'travel', ...activeLifecycle }],
          inSession,
        ),
        category(
          'find',
          [
            {
              name_normalized: { $exists: false },
              ...exclude,
              ...activeLifecycle,
            },
            { _id: 1, name: 1 },
          ],
          lean,
        ),
        category(
          'find',
          [
            { name_normalized: { $exists: false }, ...activeLifecycle },
            { _id: 1, name: 1 },
          ],
          inSession,
        ),
      ]),
    );
  });

  it('a store failure leaves each read and write as the store threw it', async () => {
    const down = Object.assign(new Error('store down'), { code: 6 });
    const { adapter } = harness({
      'PolicyLifecycleCommand.find': down,
      'PolicyLifecycleCommand.findOne': down,
      'PolicyLifecycleCommand.findOneAndUpdate': down,
      'Category.findOne': down,
      'Category.find': down,
      'Policy.findOne': down,
      'PolicyCategorySource.findOne': down,
    });

    for (const call of [
      () => adapter.expiredCommands(NOW, 1),
      () => adapter.commandByRequestKey('k', tx),
      () => adapter.failExpiredAttempt(FENCE, NOW, 'gone', tx),
      () =>
        adapter.reclaimExpiredAttempt(
          FENCE,
          NOW,
          { attempt_token: 'n', lease_expires_at: LEASE },
          tx,
        ),
      () =>
        adapter.reclaimFailedAttempt(
          FENCE,
          { attempt_token: 'n', lease_expires_at: LEASE },
          tx,
        ),
      () => adapter.beginCompensation(FENCE, COMPENSATION, tx),
      () => adapter.moveExpiredToCompensation(FENCE, NOW, COMPENSATION, tx),
      () =>
        adapter.renewExpiredCompensation(
          FENCE,
          'held',
          NOW,
          { compensation_token: 'n', lease_expires_at: LEASE },
          tx,
        ),
      () => adapter.activeCategory(CATEGORY_HEX),
      () => adapter.categoryPolicy(CATEGORY_HEX),
      () => adapter.tombstonedSource('src', tx),
      () => adapter.activeSourceOfAnotherCategory('src', CATEGORY_HEX, tx),
      () => adapter.activeCategoryNamed('travel', null, tx),
      () => adapter.activeLegacyCategoryNames(null, tx),
    ]) {
      await expect(call()).rejects.toBe(down);
    }
    expect(mongoSessionOf(tx)).toBe(session);
  });

  it('activeCategory and categoryPolicy build their read at once and send it only when it is awaited, once however often it is awaited', async () => {
    const { adapter, calls, sent } = harness({
      'Category.findOne': { _id: ROW_ID },
    });

    const category = adapter.activeCategory(CATEGORY_HEX);
    const policy = adapter.categoryPolicy(CATEGORY_HEX);
    expect(calls.map((call) => `${call.model}.${call.method}`)).toEqual([
      'Category.findOne',
      'Policy.findOne',
    ]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(sent).toEqual([]);

    await expect(category).resolves.toEqual({ _id: ROW_ID.toHexString() });
    await expect(category).resolves.toEqual({ _id: ROW_ID.toHexString() });
    await expect(policy).resolves.toBeNull();
    expect(sent).toEqual([
      'Category.findOne[_id,$or]',
      'Policy.findOne[category_id]',
    ]);
  });

  it('activeCategory and categoryPolicy throw at once when the model cannot build the read', () => {
    const unbuildable = {
      findOne: () => {
        throw new Error('the read cannot be built');
      },
    };
    const adapter = new MongoPolicyAggregateAdapter(
      {} as never,
      unbuildable as never,
      unbuildable as never,
      {} as never,
      {} as never,
    );

    // A rejection in place of the throw (an `async` method's) is held here,
    // so it fails this test, not the worker.
    const thrownBy = (read: () => Promise<unknown>): unknown => {
      try {
        void read().catch(() => undefined);
      } catch (error) {
        return error;
      }
      return undefined;
    };
    expect(thrownBy(() => adapter.activeCategory(CATEGORY_HEX))).toEqual(
      new Error('the read cannot be built'),
    );
    expect(thrownBy(() => adapter.categoryPolicy(CATEGORY_HEX))).toEqual(
      new Error('the read cannot be built'),
    );
  });

  it("the preflight of an edit sends the duplicate-name read, then the category and policy reads, then the legacy-name read, as main's Promise.all did", async () => {
    const { adapter, sent } = harness({
      'Category.findOne': (args: unknown[]) =>
        'name_normalized' in (args[0] as object) ? null : { _id: ROW_ID },
      'Category.find': [],
    });
    const service = new PolicyAggregateService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      () => new Types.ObjectId(),
      adapter,
    );
    const dto: AggregatePolicyCommandDto = {
      request_key: 'shape-preflight',
      category_id: CATEGORY_HEX,
      category_name: 'Travel Deals',
      icon_key: 'travel',
      policy: JSON.stringify({
        terms: { primary_locale: 'en', translations: { en: 'Terms' } },
      }),
    };
    const preflight = (
      service as unknown as {
        preflight(
          dto: AggregatePolicyCommandDto,
          name: string,
          nameNormalized: string,
          hashPolicy: ReturnType<typeof parseAggregatePolicyJson>,
        ): Promise<void>;
      }
    ).preflight.bind(service);

    await preflight(
      dto,
      'Travel Deals',
      'travel deals',
      parseAggregatePolicyJson(dto.policy, '000000000000000000000000'),
    );

    expect(sent).toEqual([
      'PolicyCategorySource.findOne[source_key,tombstoned]',
      'PolicyCategorySource.findOne[source_key,active,category_id]',
      'Category.findOne[name_normalized,_id,$or]',
      'Category.findOne[_id,$or]',
      'Policy.findOne[category_id]',
      'Category.find[name_normalized,_id,$or]',
    ]);
  });

  describe('the save commit (#6462 Part 12B)', () => {
    const id = new Types.ObjectId(CATEGORY_HEX);
    const ASSET = { url: 'https://media.example/b.png', object_key: 'k/b.png' };
    const writeOptions = (extra: Record<string, unknown> = {}) => ({
      ...extra,
      session,
    });
    const upsert = (
      model: string,
      filter: Record<string, unknown>,
      change: Record<string, unknown>,
      options: Record<string, unknown>,
    ) => ({
      model,
      method: 'findOneAndUpdate',
      args: [filter, change, options],
      chain: lean,
    });

    it('ownedCommand sends the fenced processing filter, with no media without an upload and the confirmed object key with one, in the session', async () => {
      const { adapter, calls } = harness({
        'PolicyLifecycleCommand.findOne': { _id: ROW_ID },
      });

      expect(await adapter.ownedCommand(FENCE, null, tx)).toEqual({
        _id: ROW_ID.toHexString(),
      });
      await adapter.ownedCommand(FENCE, { object_key: 'k/b.png' }, tx);

      expect(wire(calls)).toBe(
        wire([
          {
            model: 'PolicyLifecycleCommand',
            method: 'findOne',
            args: [
              {
                ...FENCE,
                status: 'processing',
                'planned_asset.object_key': { $exists: false },
                upload_state: { $exists: false },
              },
            ],
            chain: inSession,
          },
          {
            model: 'PolicyLifecycleCommand',
            method: 'findOne',
            args: [
              {
                ...FENCE,
                status: 'processing',
                upload_state: 'confirmed',
                'planned_asset.object_key': 'k/b.png',
              },
            ],
            chain: inSession,
          },
        ]),
      );
      expect((calls[0].chain[0].args[0] as unknown) === session).toBe(true);
    });

    it('activeCategoryInRun and categoryPolicyInRun send their findOne by the category ObjectId, in the session, and answer plain rows', async () => {
      const { adapter, calls } = harness({
        'Category.findOne': { _id: ROW_ID },
        'Policy.findOne': { _id: ROW_ID, category_id: ROW_ID },
      });

      expect(await adapter.activeCategoryInRun(CATEGORY_HEX, tx)).toEqual({
        _id: ROW_ID.toHexString(),
      });
      expect(await adapter.categoryPolicyInRun(CATEGORY_HEX, tx)).toEqual({
        _id: ROW_ID.toHexString(),
        category_id: ROW_ID.toHexString(),
      });

      expect(wire(calls)).toBe(
        wire([
          {
            model: 'Category',
            method: 'findOne',
            args: [{ _id: id, ...activeLifecycle }],
            chain: inSession,
          },
          {
            model: 'Policy',
            method: 'findOne',
            args: [{ category_id: id }],
            chain: inSession,
          },
        ]),
      );
    });

    it('createCategory sends create([category, the id an ObjectId, active at revision 1, the banner and its asset only when given], { session }) and answers the plain row', async () => {
      const { adapter, calls } = harness();

      const withBanner = await adapter.createCategory(
        {
          category_id: CATEGORY_HEX,
          name: 'Travel',
          name_normalized: 'travel',
          icon_key: 'travel',
          banner: { url: ASSET.url, asset: ASSET },
        },
        tx,
      );
      await adapter.createCategory(
        {
          category_id: CATEGORY_HEX,
          name: 'Travel',
          name_normalized: 'travel',
          icon_key: 'travel',
          banner: null,
        },
        tx,
      );

      const base = {
        _id: id,
        name: 'Travel',
        name_normalized: 'travel',
        icon_key: 'travel',
        lifecycle_status: 'active',
        revision: 1,
      };
      expect(wire(calls)).toBe(
        wire([
          {
            model: 'Category',
            method: 'create',
            args: [
              [{ ...base, banner: ASSET.url, banner_asset: ASSET }],
              { session },
            ],
            chain: [],
          },
          {
            model: 'Category',
            method: 'create',
            args: [[base], { session }],
            chain: [],
          },
        ]),
      );
      expect(withBanner._id).toBe(CATEGORY_HEX);
      expect(withBanner.banner_asset).toEqual(ASSET);
    });

    it('editCategory sends the active-category filter, $set in the built order with the banner last and only when given, $inc revision, after, in the session', async () => {
      const { adapter, calls } = harness({
        'Category.findOneAndUpdate': { _id: ROW_ID },
      });
      const edit = {
        name: 'Travel',
        name_normalized: 'travel',
        icon_key: 'travel',
      };

      expect(
        await adapter.editCategory(
          CATEGORY_HEX,
          { ...edit, banner: { url: ASSET.url, asset: ASSET } },
          tx,
        ),
      ).toEqual({ _id: ROW_ID.toHexString() });
      await adapter.editCategory(CATEGORY_HEX, { ...edit, banner: null }, tx);

      const set = { ...edit, lifecycle_status: 'active' };
      const filter = { _id: id, ...activeLifecycle };
      expect(wire(calls)).toBe(
        wire([
          upsert(
            'Category',
            filter,
            {
              $set: { ...set, banner: ASSET.url, banner_asset: ASSET },
              $inc: { revision: 1 },
            },
            { returnDocument: 'after', session },
          ),
          upsert(
            'Category',
            filter,
            { $set: set, $inc: { revision: 1 } },
            { returnDocument: 'after', session },
          ),
        ]),
      );
    });

    it('savePolicy sends the category filter, the change as given, and upsert, after, setDefaultsOnInsert, session in that order', async () => {
      const { adapter, calls } = harness({
        'Policy.findOneAndUpdate': { _id: ROW_ID, category_id: id },
      });
      const change = {
        $set: { terms: { a: 1 } },
        $unset: { banner: 1 as const },
      };

      expect(await adapter.savePolicy(CATEGORY_HEX, change, tx)).toEqual({
        _id: ROW_ID.toHexString(),
        category_id: CATEGORY_HEX,
      });

      expect(wire(calls)).toBe(
        wire([
          upsert('Policy', { category_id: id }, change, {
            upsert: true,
            returnDocument: 'after',
            setDefaultsOnInsert: true,
            session,
          }),
        ]),
      );
      expect(calls[0].args[1]).toBe(change);
    });

    it('savePolicy answers an empty row when the store answers none, as the service read it', async () => {
      const { adapter } = harness();

      expect(await adapter.savePolicy(CATEGORY_HEX, { $set: {} }, tx)).toEqual(
        {},
      );
    });

    it('saveSource sends the policy-admin identity filter, $set the request key and active, $setOnInsert the identity, upsert, after, session', async () => {
      const { adapter, calls } = harness();

      expect(
        await adapter.saveSource(CATEGORY_HEX, 'travel', 'req-1', tx),
      ).toBeUndefined();

      expect(wire(calls)).toBe(
        wire([
          upsert(
            'PolicyCategorySource',
            { category_id: id, source: 'policy-admin', source_key: 'travel' },
            {
              $set: { request_key: 'req-1', active: true },
              $setOnInsert: {
                category_id: id,
                source: 'policy-admin',
                source_key: 'travel',
                tombstoned: false,
                revision: 1,
              },
            },
            { upsert: true, returnDocument: 'after', session },
          ),
        ]),
      );
    });

    it('commitCommand sends the fenced processing filter, with the confirmed object key only with an upload, $set committed and the response, $unset four, after, in the session', async () => {
      const { adapter, calls } = harness({
        'PolicyLifecycleCommand.findOneAndUpdate': { _id: ROW_ID },
      });
      const response = { category: { name: 'Travel' } };

      expect(await adapter.commitCommand(FENCE, null, response, tx)).toEqual({
        _id: ROW_ID.toHexString(),
      });
      await adapter.commitCommand(
        FENCE,
        { object_key: 'k/b.png' },
        response,
        tx,
      );

      const change = {
        $set: { status: 'committed', response },
        $unset: {
          lease_expires_at: 1,
          compensation_token: 1,
          compensation_claimed_at: 1,
          last_error: 1,
        },
      };
      expect(wire(calls)).toBe(
        wire([
          update(
            { ...FENCE, status: 'processing' },
            change,
            writeOptions({ returnDocument: 'after' }),
          ),
          update(
            {
              ...FENCE,
              status: 'processing',
              upload_state: 'confirmed',
              'planned_asset.object_key': 'k/b.png',
            },
            change,
            writeOptions({ returnDocument: 'after' }),
          ),
        ]),
      );
      expect(calls[0].args[1]).toEqual(change);
    });

    it('each write that can meet a unique key turns a duplicate into DuplicateKeyError and poisons the token; any other error leaves as it is and the token lives', async () => {
      const duplicate = Object.assign(new Error('E11000 duplicate key'), {
        code: 11000,
      });
      const other = Object.assign(new Error('operation exceeded time limit'), {
        code: 50,
      });
      const edit = {
        name: 'Travel',
        name_normalized: 'travel',
        icon_key: 'travel',
        banner: null,
      };
      const writes: Array<
        [
          string,
          (
            adapter: MongoPolicyAggregateAdapter,
            t: TransactionToken,
          ) => Promise<unknown>,
        ]
      > = [
        [
          'Category.create',
          (adapter, t) =>
            adapter.createCategory({ ...edit, category_id: CATEGORY_HEX }, t),
        ],
        [
          'Category.findOneAndUpdate',
          (adapter, t) => adapter.editCategory(CATEGORY_HEX, edit, t),
        ],
        [
          'Policy.findOneAndUpdate',
          (adapter, t) => adapter.savePolicy(CATEGORY_HEX, { $set: {} }, t),
        ],
        [
          'PolicyCategorySource.findOneAndUpdate',
          (adapter, t) => adapter.saveSource(CATEGORY_HEX, 'travel', 'r', t),
        ],
      ];

      for (const [key, write] of writes) {
        const poisoned = client.startSession();
        poisoned.startTransaction();
        const token = mongoTokenFor(poisoned);
        const error = await write(
          harness({ [key]: duplicate }).adapter,
          token,
        ).then(
          () => undefined,
          (reason: unknown) => reason,
        );
        expect(error).toBeInstanceOf(DuplicateKeyError);
        expect((error as DuplicateKeyError).cause).toBe(duplicate);
        expect(() => mongoSessionOf(token)).toThrow(error as Error);
        await poisoned.endSession();

        const live = client.startSession();
        live.startTransaction();
        const liveToken = mongoTokenFor(live);
        await expect(
          write(harness({ [key]: other }).adapter, liveToken),
        ).rejects.toBe(other);
        expect(mongoSessionOf(liveToken)).toBe(live);
        await live.endSession();
      }
    });

    it('every read and write of the commit leaves a store failure as the store threw it', async () => {
      const down = Object.assign(new Error('store down'), { code: 6 });
      const { adapter } = harness({
        'PolicyLifecycleCommand.findOne': down,
        'PolicyLifecycleCommand.findOneAndUpdate': down,
        'Category.findOne': down,
        'Category.findOneAndUpdate': down,
        'Category.create': down,
        'Policy.findOne': down,
        'Policy.findOneAndUpdate': down,
        'PolicyCategorySource.findOneAndUpdate': down,
      });
      const edit = {
        name: 'n',
        name_normalized: 'n',
        icon_key: 'travel',
        banner: null,
      };

      for (const call of [
        () => adapter.ownedCommand(FENCE, null, tx),
        () => adapter.activeCategoryInRun(CATEGORY_HEX, tx),
        () => adapter.categoryPolicyInRun(CATEGORY_HEX, tx),
        () =>
          adapter.createCategory({ ...edit, category_id: CATEGORY_HEX }, tx),
        () => adapter.editCategory(CATEGORY_HEX, edit, tx),
        () => adapter.savePolicy(CATEGORY_HEX, { $set: {} }, tx),
        () => adapter.saveSource(CATEGORY_HEX, 'n', 'r', tx),
        () => adapter.commitCommand(FENCE, null, {}, tx),
      ]) {
        await expect(call()).rejects.toBe(down);
      }
      expect(mongoSessionOf(tx)).toBe(session);
    });
  });

  describe('the save upload (#6462 Part 12C)', () => {
    const ASSET = {
      provider: 'r2',
      ownership: 'command-owned',
      owner_key: FENCE.request_key,
      owner_attempt_token: FENCE.attempt_token,
      url: 'https://media.example/b.png',
      bucket: 'media',
      object_key: 'k/b.png',
      sha256: 'b'.repeat(64),
      original_name: 'b.png',
    };

    it('planUpload sends the fenced processing filter with no media, $set the asset as given, planned and the lease, after, in the session', async () => {
      const { adapter, calls } = harness({
        'PolicyLifecycleCommand.findOneAndUpdate': { _id: ROW_ID },
      });

      expect(
        await adapter.planUpload(
          FENCE,
          { asset: ASSET, lease_expires_at: LEASE },
          tx,
        ),
      ).toEqual({ _id: ROW_ID.toHexString() });

      expect(wire(calls)).toBe(
        wire([
          update(
            {
              ...FENCE,
              status: 'processing',
              'planned_asset.object_key': { $exists: false },
              upload_state: { $exists: false },
            },
            {
              $set: {
                planned_asset: ASSET,
                upload_state: 'planned',
                lease_expires_at: LEASE,
              },
            },
            { returnDocument: 'after', session },
          ),
        ]),
      );
      expect(
        (calls[0].args[1] as { $set: Record<string, unknown> }).$set,
      ).toEqual({
        planned_asset: ASSET,
        upload_state: 'planned',
        lease_expires_at: LEASE,
      });
      expect((calls[0].args[2] as { session: unknown }).session).toBe(session);
    });

    it('confirmUpload sends the fenced processing filter with the planned object key, $set confirmed and the lease, after, in the session', async () => {
      const { adapter, calls } = harness({
        'PolicyLifecycleCommand.findOneAndUpdate': { _id: ROW_ID },
      });

      expect(
        await adapter.confirmUpload(
          FENCE,
          { object_key: 'k/b.png' },
          LEASE,
          tx,
        ),
      ).toEqual({ _id: ROW_ID.toHexString() });

      expect(wire(calls)).toBe(
        wire([
          update(
            {
              ...FENCE,
              status: 'processing',
              upload_state: 'planned',
              'planned_asset.object_key': 'k/b.png',
            },
            { $set: { upload_state: 'confirmed', lease_expires_at: LEASE } },
            { returnDocument: 'after', session },
          ),
        ]),
      );
      expect((calls[0].args[2] as { session: unknown }).session).toBe(session);
    });

    it('both answer null when no command matched, and leave a store failure, a duplicate included, as the store threw it with the token alive', async () => {
      const none = harness().adapter;
      expect(
        await none.planUpload(
          FENCE,
          { asset: ASSET, lease_expires_at: LEASE },
          tx,
        ),
      ).toBeNull();
      expect(
        await none.confirmUpload(FENCE, { object_key: 'k/b.png' }, LEASE, tx),
      ).toBeNull();

      const down = Object.assign(new Error('store down'), { code: 6 });
      const duplicate = Object.assign(new Error('E11000 duplicate key'), {
        code: 11000,
      });
      for (const failure of [down, duplicate]) {
        const { adapter } = harness({
          'PolicyLifecycleCommand.findOneAndUpdate': failure,
        });
        await expect(
          adapter.planUpload(
            FENCE,
            { asset: ASSET, lease_expires_at: LEASE },
            tx,
          ),
        ).rejects.toBe(failure);
        await expect(
          adapter.confirmUpload(FENCE, { object_key: 'k/b.png' }, LEASE, tx),
        ).rejects.toBe(failure);
      }
      expect(mongoSessionOf(tx)).toBe(session);
    });
  });
});
