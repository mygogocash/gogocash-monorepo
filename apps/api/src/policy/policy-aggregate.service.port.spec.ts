import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { AggregatePolicyCommandDto } from './dto/aggregate-policy.dto';
import type { PolicyAggregatePort } from './policy-aggregate.port';
import { PolicyAggregateService } from './policy-aggregate.service';
import { parseAggregatePolicyJson } from './policy-write';
import { FakePolicyAggregateStore } from './testing/fake-policy-aggregate-store';

/**
 * #6462 Part 12: how `PolicyAggregateService` uses `PolicyAggregatePort` and
 * the integrity fence's token, on the in-memory store. CI runs this; the
 * replica-set specs show the same on MongoDB. Each gate the moved calls sit
 * behind has a case where it alone decides an answer or a row, and each
 * moved call has a case where it alone fails with a plain store error: the
 * service rejects with that error and calls nothing after it.
 *
 * The integrity fence's run is a real run of the in-memory store, so a write
 * that leaves the token behind lands outside it. `commitAggregate` (Part 13,
 * still on its own session) is replaced on the instance by a stand-in that
 * answers a response, and the media cleanup's compensation makes the change
 * the real one makes (a compensating command with no media left becomes
 * `failed`), so a claim that compensates goes on to its next pass.
 */

const NOW = new Date('2026-11-23T03:00:00.000Z');
const COMMAND_LEASE_MS = 2 * 60_000;
const COMPENSATION_LEASE_MS = 60_000;
const NEW_CATEGORY_ID = new Types.ObjectId('646212000000000000000e01');
const CATEGORY_ID = new Types.ObjectId('646212000000000000000e02');
const OTHER_ID = new Types.ObjectId('646212000000000000000e03');
const KEY = 'port-spec-command';
const HASH = 'd'.repeat(64);
const ATTEMPT = 'attempt-a';
const RESPONSE = {
  request_key: KEY,
  category: { _id: NEW_CATEGORY_ID.toHexString() },
  policy: {},
};
const STORE_DOWN = Object.assign(new Error('store down'), { code: 6 });
const ASSET = { object_key: 'categories/x/object.png', url: 'https://x' };

const NEW_POLICY = JSON.stringify({
  category_id: '__new__',
  terms: { primary_locale: 'en', translations: { en: 'Terms' } },
  banner: { primary_locale: 'en', translations: { en: 'Banner' } },
});
const BANNER_ONLY = JSON.stringify({
  category_id: CATEGORY_ID.toHexString(),
  banner: { primary_locale: 'en', translations: { en: 'Banner' } },
});

const dto = (
  fields: Partial<AggregatePolicyCommandDto> = {},
): AggregatePolicyCommandDto => ({
  request_key: KEY,
  category_name: 'Travel Deals',
  icon_key: 'travel',
  policy: NEW_POLICY,
  ...fields,
});

type Row = Record<string, unknown>;
type Method = keyof PolicyAggregatePort;
type Call = { method: string; tx: unknown };

type Internals = {
  readCommittedReplay(
    requestKey: string,
    payloadHash: string,
  ): Promise<unknown>;
  preflight(
    dto: AggregatePolicyCommandDto,
    name: string,
    nameNormalized: string,
    hashPolicy: ReturnType<typeof parseAggregatePolicyJson>,
  ): Promise<void>;
  claimCommand(
    dto: AggregatePolicyCommandDto,
    payloadHash: string,
    initialAttemptToken: string,
  ): Promise<Row>;
  beginCompensation(fence: Row, error: unknown): Promise<unknown>;
};

/** Where each method takes its token: its last argument, if it takes one. */
const TOKEN_ARGUMENT: Partial<Record<Method, number>> = {
  commandByRequestKey: 1,
  createCommand: 1,
  failExpiredAttempt: 3,
  reclaimExpiredAttempt: 3,
  reclaimFailedAttempt: 2,
  beginCompensation: 2,
  moveExpiredToCompensation: 3,
  renewExpiredCompensation: 4,
  tombstonedSource: 1,
  activeSourceOfAnotherCategory: 2,
  activeCategoryNamed: 2,
  activeLegacyCategoryNames: 1,
};

type Options = {
  /** The one method that rejects with `STORE_DOWN`, when `when` holds. */
  fail?: Method;
  when?: (args: unknown[]) => boolean;
  /** Runs before the method answers. */
  before?: Partial<Record<Method, (args: unknown[]) => void>>;
  /** Runs after the method answered: a rival write, say. */
  after?: Partial<Record<Method, (store: FakePolicyAggregateStore) => void>>;
  /** Overrides an answer; `undefined` lets the store answer. */
  answer?: Partial<Record<Method, (args: unknown[]) => unknown>>;
  /** The fence's run throws after `fn` resolved. */
  failAfterWriter?: boolean;
};

function harness(options: Options = {}) {
  const fake = new FakePolicyAggregateStore();
  const calls: Call[] = [];
  const store = new Proxy(fake, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      const method = prop as Method;
      return (...args: unknown[]) => {
        const at = TOKEN_ARGUMENT[method];
        calls.push({ method, tx: at === undefined ? undefined : args[at] });
        options.before?.[method]?.(args);
        if (method === options.fail && (options.when?.(args) ?? true)) {
          return Promise.reject(STORE_DOWN);
        }
        const override = options.answer?.[method]?.(args);
        const answered =
          override !== undefined
            ? Promise.resolve(override)
            : Promise.resolve(
                (value as (...a: unknown[]) => unknown).apply(target, args),
              );
        return answered.then((result) => {
          options.after?.[method]?.(target);
          return result;
        });
      };
    },
  }) as PolicyAggregatePort;
  const tokens: TransactionToken[] = [];
  const categoryIntegrity = {
    assertReady: jest.fn(async () => undefined),
    withIntegrityMutationWithTx: jest.fn(
      (fn: (tx: TransactionToken) => Promise<unknown>) =>
        fake.transactions().run(async (tx) => {
          tokens.push(tx);
          const result = await fn(tx);
          if (options.failAfterWriter) {
            throw new Error('the run fails after the writer');
          }
          return result;
        }),
    ),
  };
  const mediaCleanup = {
    compensateLifecycleCommand: jest.fn(
      async (requestKey: string, compensationToken: string) => {
        const row = fake.commands.find((r) => r.request_key === requestKey);
        if (
          row?.status !== 'compensating' ||
          row.compensation_token !== compensationToken
        ) {
          return false;
        }
        row.status = 'failed';
        for (const field of [
          'planned_asset',
          'upload_state',
          'compensation_token',
          'lease_expires_at',
        ]) {
          delete row[field];
        }
        return true;
      },
    ),
  };
  const service = new PolicyAggregateService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    categoryIntegrity as never,
    {} as never,
    mediaCleanup as never,
    { consumeOnce: () => false } as never,
    () => NEW_CATEGORY_ID,
    store,
  );
  const commit = jest.fn(async (): Promise<unknown> => ({
    response: RESPONSE,
    postCommitCleanup: [],
  }));
  Object.assign(service, { commitAggregate: commit });
  const stored = (key = KEY) =>
    fake.commands.find((row) => row.request_key === key);
  const sent = () => calls.map((call) => call.method);
  return {
    service,
    internals: service as unknown as Internals,
    fake,
    calls,
    sent,
    tokens,
    categoryIntegrity,
    mediaCleanup,
    commit,
    stored,
  };
}

const command = (fields: Row = {}): Row => ({
  _id: new Types.ObjectId(),
  request_key: KEY,
  payload_hash: HASH,
  category_id: CATEGORY_ID,
  operation: 'aggregate-save',
  status: 'processing',
  attempt_token: ATTEMPT,
  lease_expires_at: new Date(NOW.getTime() - 1_000),
  attempts: 1,
  ...fields,
});

const claim = (h: ReturnType<typeof harness>, fields = {}) =>
  h.internals.claimCommand(dto(fields), HASH, 'initial-attempt');

const settle = (run: Promise<unknown>) =>
  run.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );

beforeEach(() => {
  jest.useFakeTimers({
    now: NOW,
    doNotFake: [
      'nextTick',
      'setImmediate',
      'queueMicrotask',
      'setTimeout',
      'setInterval',
      'clearTimeout',
      'clearInterval',
    ],
  });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('PolicyAggregateService on the port: the capability probe (#6462 Part 12)', () => {
  it('asks the store once, answers from the cache until 15 s have passed, and asks again at 15 s or when forced', async () => {
    const h = harness();
    const asked = () =>
      h.sent().filter((method) => method === 'inspectTransactionCapability')
        .length;

    await expect(h.service.getTransactionCapability()).resolves.toEqual({
      supported: true,
      topology: 'replica-set',
    });
    expect(asked()).toBe(1);
    jest.setSystemTime(NOW.getTime() + 14_999);
    await h.service.getTransactionCapability();
    expect(asked()).toBe(1);
    await h.service.getTransactionCapability(true);
    expect(asked()).toBe(2);
    jest.setSystemTime(NOW.getTime() + 14_999 + 15_000);
    await h.service.getTransactionCapability();
    expect(asked()).toBe(3);
  });

  it('refuses a save with 503 POLICY_TRANSACTIONS_UNSUPPORTED when the store cannot run transactions, before any command read', async () => {
    const h = harness();
    h.fake.answerCapability({
      supported: false,
      topology: 'standalone',
      reason: 'MongoDB is not a replica set or mongos',
    });

    await expect(h.service.execute(dto())).rejects.toMatchObject({
      status: 503,
      response: expect.objectContaining({
        code: 'POLICY_TRANSACTIONS_UNSUPPORTED',
        topology: 'standalone',
      }),
    });
    expect(h.sent()).toEqual(['inspectTransactionCapability']);
  });

  it('a probe that rejects fails the save with its error, before any command read', async () => {
    const h = harness({ fail: 'inspectTransactionCapability' });

    await expect(h.service.execute(dto())).rejects.toBe(STORE_DOWN);
    expect(h.sent()).toEqual(['inspectTransactionCapability']);
  });
});

describe('PolicyAggregateService on the port: recovery (#6462 Part 12)', () => {
  it('asks the store for at least 1 and at most 100 expired commands, 25 by default', async () => {
    const asked: unknown[] = [];
    const h = harness({
      before: { expiredCommands: (args) => asked.push(args[1]) },
    });

    for (const limit of [0, -5, 1, 25, 100, 101, 1_000]) {
      await h.service.recoverExpiredCommands(limit);
    }
    await h.service.recoverExpiredCommands();
    expect(asked).toEqual([1, 1, 1, 25, 100, 100, 100, 25]);
  });

  it('recovers one command for a limit of 0, and 100 of 101 for a limit of 101', async () => {
    const one = harness();
    one.fake.store('commands', [
      command({ request_key: 'r-1' }),
      command({ request_key: 'r-2' }),
    ]);
    await expect(one.service.recoverExpiredCommands(0)).resolves.toBe(1);

    const many = harness();
    many.fake.store(
      'commands',
      Array.from({ length: 101 }, (_, index) =>
        command({ request_key: `r-${index}` }),
      ),
    );
    await expect(many.service.recoverExpiredCommands(101)).resolves.toBe(100);
    expect(
      many.fake.commands.filter((row) => row.status === 'processing'),
    ).toHaveLength(1);
  });

  it('fails an expired processing command without media inside the run, and counts it', async () => {
    const h = harness();
    h.fake.store('commands', [command()]);

    await expect(h.service.recoverExpiredCommands()).resolves.toBe(1);
    expect(h.stored()).toEqual(
      expect.objectContaining({
        status: 'failed',
        last_error: 'Expired policy save recovered without media',
      }),
    );
    expect(h.stored()).not.toHaveProperty('lease_expires_at');
    expect(h.calls.find((c) => c.method === 'failExpiredAttempt')?.tx).toBe(
      h.tokens[0],
    );
  });

  it.each([
    ['a planned object key alone', { planned_asset: ASSET }],
    ['an upload state alone', { upload_state: 'planned' }],
  ])(
    'moves an expired processing command with %s to compensating inside the run, counts it and compensates it',
    async (_label, media) => {
      const h = harness();
      h.fake.store('commands', [command(media)]);

      await expect(h.service.recoverExpiredCommands()).resolves.toBe(1);
      const [, token] = h.mediaCleanup.compensateLifecycleCommand.mock
        .calls[0] as [string, string];
      expect(token).toMatch(/^[0-9a-f-]{36}$/);
      expect(
        h.calls.find((c) => c.method === 'moveExpiredToCompensation')?.tx,
      ).toBe(h.tokens[0]);
      // The compensation stand-in found it compensating with that token.
      expect(h.stored()!.status).toBe('failed');
    },
  );

  it('renews an expired compensating command inside the run with a 60 s lease, counts it and compensates it', async () => {
    const h = harness();
    h.fake.store('commands', [
      command({ status: 'compensating', compensation_token: 'held' }),
    ]);
    let renewed: Row | undefined;
    h.mediaCleanup.compensateLifecycleCommand.mockImplementationOnce(
      async () => {
        renewed = { ...h.stored()! };
        return true;
      },
    );

    await expect(h.service.recoverExpiredCommands()).resolves.toBe(1);
    expect(renewed?.compensation_token).not.toBe('held');
    expect(renewed?.lease_expires_at).toEqual(
      new Date(NOW.getTime() + COMPENSATION_LEASE_MS),
    );
    expect(h.mediaCleanup.compensateLifecycleCommand).toHaveBeenCalledWith(
      KEY,
      renewed?.compensation_token,
    );
  });

  it('skips a listed command with no attempt token, and still recovers the next one', async () => {
    const h = harness();
    h.fake.store('commands', [
      command({ request_key: 'no-fence', attempt_token: '' }),
      command({ request_key: 'fenced' }),
    ]);

    await expect(h.service.recoverExpiredCommands()).resolves.toBe(1);
    expect(h.stored('no-fence')!.status).toBe('processing');
    expect(h.stored('fenced')!.status).toBe('failed');
  });

  it('counts nothing and sends no renewal for a compensating command with no compensation token', async () => {
    const h = harness();
    h.fake.store('commands', [command({ status: 'compensating' })]);

    await expect(h.service.recoverExpiredCommands()).resolves.toBe(0);
    expect(h.sent()).not.toContain('renewExpiredCompensation');
    expect(h.mediaCleanup.compensateLifecycleCommand).not.toHaveBeenCalled();
  });

  it.each([
    ['processing without media', {}],
    ['processing with media', { planned_asset: ASSET }],
    ['compensating', { status: 'compensating', compensation_token: 'held' }],
  ])(
    'counts nothing and compensates nothing when a rival took the %s attempt after the list (its write matches nothing)',
    async (_label, fields) => {
      const h = harness({
        after: {
          expiredCommands: (store) => {
            store.commands[0].attempt_token = 'rival-attempt';
          },
        },
      });
      h.fake.store('commands', [command(fields)]);

      await expect(h.service.recoverExpiredCommands()).resolves.toBe(0);
      expect(h.mediaCleanup.compensateLifecycleCommand).not.toHaveBeenCalled();
      expect(h.stored()).toEqual({
        ...command(fields),
        _id: h.stored()!._id,
        attempt_token: 'rival-attempt',
      });
    },
  );

  it.each([
    ['expiredCommands', {}, []],
    ['failExpiredAttempt', {}, ['expiredCommands', 'failExpiredAttempt']],
    [
      'moveExpiredToCompensation',
      { planned_asset: ASSET },
      ['expiredCommands', 'moveExpiredToCompensation'],
    ],
    [
      'renewExpiredCompensation',
      { status: 'compensating', compensation_token: 'held' },
      ['expiredCommands', 'renewExpiredCompensation'],
    ],
  ] as const)(
    'a store failure of %s alone fails the recovery with that error, and nothing after it runs',
    async (method, fields, sentBefore) => {
      const h = harness({ fail: method });
      h.fake.store('commands', [command(fields)]);
      const before = h.fake.commands.map((row) => ({ ...row }));

      await expect(h.service.recoverExpiredCommands()).rejects.toBe(STORE_DOWN);
      expect(h.sent()).toEqual(
        sentBefore.length === 0 ? ['expiredCommands'] : [...sentBefore],
      );
      expect(h.mediaCleanup.compensateLifecycleCommand).not.toHaveBeenCalled();
      expect(h.fake.commands).toEqual(before);
    },
  );
});

describe('PolicyAggregateService on the port: the replay read (#6462 Part 12)', () => {
  it('answers nothing for a missing key, reading with no token', async () => {
    const h = harness();
    h.fake.store('commands', [command({ request_key: `${KEY}-other` })]);

    await expect(h.internals.readCommittedReplay(KEY, HASH)).resolves.toBe(
      undefined,
    );
    expect(h.calls).toEqual([{ method: 'commandByRequestKey', tx: null }]);
  });

  it('refuses a key stored for another payload with 409', async () => {
    const h = harness();
    h.fake.store('commands', [command({ payload_hash: 'e'.repeat(64) })]);

    await expect(h.internals.readCommittedReplay(KEY, HASH)).rejects.toThrow(
      'request_key was already used for a different policy payload',
    );
  });

  it('answers the stored response of a committed command, and nothing for a committed one without a response or a failed one with a response', async () => {
    const committed = harness();
    committed.fake.store('commands', [
      command({ status: 'committed', response: RESPONSE }),
    ]);
    await expect(
      committed.internals.readCommittedReplay(KEY, HASH),
    ).resolves.toEqual(RESPONSE);

    for (const fields of [
      { status: 'committed' },
      { status: 'failed', response: RESPONSE },
    ]) {
      const h = harness();
      h.fake.store('commands', [command(fields)]);
      await expect(h.internals.readCommittedReplay(KEY, HASH)).resolves.toBe(
        undefined,
      );
    }
  });

  it('a store failure of the replay read fails the save with that error, before any preflight read', async () => {
    const h = harness({
      fail: 'commandByRequestKey',
      when: (args) => args[1] === null,
    });

    await expect(h.service.execute(dto())).rejects.toBe(STORE_DOWN);
    expect(h.sent()).toEqual([
      'inspectTransactionCapability',
      'commandByRequestKey',
    ]);
  });
});

describe('PolicyAggregateService on the port: the preflight (#6462 Part 12)', () => {
  const run = (h: ReturnType<typeof harness>, fields = {}) => {
    const request = dto(fields);
    return h.internals.preflight(
      request,
      'Travel Deals',
      'travel deals',
      parseAggregatePolicyJson(request.policy, '000000000000000000000000'),
    );
  };
  const source = (fields: Row = {}): Row => ({
    _id: new Types.ObjectId(),
    category_id: OTHER_ID,
    source: 'policy-admin',
    source_key: 'travel deals',
    request_key: 'seed',
    active: true,
    tombstoned: false,
    ...fields,
  });
  const category = (fields: Row = {}): Row => ({
    _id: CATEGORY_ID,
    name: 'Travel Deals',
    name_normalized: 'travel deals',
    lifecycle_status: 'active',
    ...fields,
  });

  it('refuses a retired identity with 409, reading with no token', async () => {
    const h = harness();
    h.fake.store('sources', [source({ tombstoned: true, active: false })]);

    await expect(run(h)).rejects.toThrow(
      'Category identity "travel deals" was retired and cannot be recreated.',
    );
    expect(h.calls).toEqual([{ method: 'tombstonedSource', tx: null }]);
  });

  it("refuses an identity active on another category with 409, and lets the category's own identity through on an edit", async () => {
    const created = harness();
    created.fake.store('sources', [source({ category_id: CATEGORY_ID })]);
    await expect(run(created)).rejects.toThrow(
      'Category identity "travel deals" already belongs to another category.',
    );

    const edited = harness();
    edited.fake.store('sources', [source({ category_id: CATEGORY_ID })]);
    edited.fake.store('categories', [category()]);
    await expect(
      run(edited, {
        category_id: CATEGORY_ID.toHexString(),
        policy: BANNER_ONLY,
      }),
    ).rejects.toThrow('Terms & conditions are required for a new policy.');

    const taken = harness();
    taken.fake.store('sources', [source()]);
    taken.fake.store('categories', [category()]);
    await expect(
      run(taken, { category_id: CATEGORY_ID.toHexString() }),
    ).rejects.toThrow('already belongs to another category');
  });

  it('refuses a new category whose name an active category holds, or a legacy category holds once normalised, with 409', async () => {
    const exact = harness();
    exact.fake.store('categories', [category()]);
    await expect(run(exact)).rejects.toThrow(
      'A category named "Travel Deals" already exists.',
    );
    expect(exact.sent()).not.toContain('activeLegacyCategoryNames');

    const legacy = harness();
    legacy.fake.store('categories', [
      {
        _id: OTHER_ID,
        name: '  \uFF34\uFF32\uFF21\uFF36\uFF25\uFF2C   Deals ',
      },
    ]);
    await expect(run(legacy)).rejects.toThrow(
      'A category named "Travel Deals" already exists.',
    );
  });

  it.each([
    ['a name that is not text', { name: 42 }],
    ['a name of spaces', { name: '   ' }],
  ])(
    'refuses with 409 when a legacy category holds %s',
    async (_label, fields) => {
      const h = harness();
      h.fake.store('categories', [{ _id: OTHER_ID, ...fields }]);

      await expect(run(h)).rejects.toThrow(
        'Legacy category identity data is invalid; repair it before saving policies.',
      );
    },
  );

  it('lets a new category through when every legacy name differs', async () => {
    const h = harness();
    h.fake.store('categories', [{ _id: OTHER_ID, name: 'Food' }]);

    await expect(run(h)).resolves.toBeUndefined();
    expect(h.calls).toEqual([
      { method: 'tombstonedSource', tx: null },
      { method: 'activeSourceOfAnotherCategory', tx: null },
      { method: 'activeCategoryNamed', tx: null },
      { method: 'activeLegacyCategoryNames', tx: null },
    ]);
  });

  it('refuses an edit of a missing or inactive category with 404', async () => {
    for (const stored of [[], [category({ lifecycle_status: 'retired' })]]) {
      const h = harness();
      h.fake.store('categories', stored);
      await expect(
        run(h, { category_id: CATEGORY_ID.toHexString() }),
      ).rejects.toThrow('Category not found or inactive');
    }
  });

  it("refuses an edit to another active category's name with 409, and lets the category keep its own", async () => {
    const taken = harness();
    taken.fake.store('categories', [
      category({ name: 'Travel', name_normalized: 'travel' }),
      category({ _id: OTHER_ID }),
    ]);
    await expect(
      run(taken, { category_id: CATEGORY_ID.toHexString() }),
    ).rejects.toThrow('A category named "Travel Deals" already exists.');

    const own = harness();
    own.fake.store('categories', [category()]);
    await expect(
      run(own, { category_id: CATEGORY_ID.toHexString() }),
    ).resolves.toBeUndefined();
  });

  it('lets a banner-only edit through when the category has a policy, and asks for terms when it has none', async () => {
    const withPolicy = harness();
    withPolicy.fake.store('categories', [category()]);
    withPolicy.fake.store('policies', [
      { _id: new Types.ObjectId(), category_id: CATEGORY_ID },
    ]);
    await expect(
      run(withPolicy, {
        category_id: CATEGORY_ID.toHexString(),
        policy: BANNER_ONLY,
      }),
    ).resolves.toBeUndefined();

    const without = harness();
    without.fake.store('categories', [category()]);
    without.fake.store('policies', [
      { _id: new Types.ObjectId(), category_id: OTHER_ID },
    ]);
    await expect(
      run(without, {
        category_id: CATEGORY_ID.toHexString(),
        policy: BANNER_ONLY,
      }),
    ).rejects.toThrow('Terms & conditions are required for a new policy.');
  });

  it('sends the three edit reads together, each with no token, the active category first', async () => {
    const h = harness();
    h.fake.store('categories', [category()]);

    await run(h, { category_id: CATEGORY_ID.toHexString() });

    expect(h.calls).toEqual([
      { method: 'tombstonedSource', tx: null },
      { method: 'activeSourceOfAnotherCategory', tx: null },
      { method: 'activeCategory', tx: undefined },
      { method: 'activeCategoryNamed', tx: null },
      { method: 'categoryPolicy', tx: undefined },
      { method: 'activeLegacyCategoryNames', tx: null },
    ]);
  });

  it.each([
    ['tombstonedSource', {}],
    ['activeSourceOfAnotherCategory', {}],
    ['activeCategoryNamed', {}],
    ['activeLegacyCategoryNames', {}],
    ['activeCategory', { category_id: CATEGORY_ID.toHexString() }],
    ['categoryPolicy', { category_id: CATEGORY_ID.toHexString() }],
  ] as const)(
    'a store failure of %s alone fails the save with that error, and no claim runs',
    async (method, fields) => {
      const h = harness({ fail: method });
      // The edit's own category; a new one finds no category of its name, so
      // the legacy read runs too.
      if ('category_id' in fields) h.fake.store('categories', [category()]);

      await expect(h.service.execute(dto(fields))).rejects.toBe(STORE_DOWN);
      expect(
        h.categoryIntegrity.withIntegrityMutationWithTx,
      ).not.toHaveBeenCalled();
      expect(h.fake.commands).toEqual([]);
    },
  );
});

describe('PolicyAggregateService on the port: the claim (#6462 Part 12)', () => {
  it('creates a new command inside the run: processing, attempt 1, a 2 minute lease, the category from the request or a new id', async () => {
    const created = harness();
    await expect(claim(created)).resolves.toEqual({
      request_key: KEY,
      payload_hash: HASH,
      category_id: NEW_CATEGORY_ID.toHexString(),
      status: 'processing',
      attempt_token: 'initial-attempt',
      lease_expires_at: new Date(NOW.getTime() + COMMAND_LEASE_MS),
      attempts: 1,
    });
    expect(created.stored()).toEqual(
      expect.objectContaining({
        category_id: NEW_CATEGORY_ID,
        status: 'processing',
        attempts: 1,
      }),
    );
    expect(created.calls).toEqual([
      { method: 'commandByRequestKey', tx: created.tokens[0] },
      { method: 'createCommand', tx: created.tokens[0] },
    ]);

    const edited = harness();
    await claim(edited, { category_id: CATEGORY_ID.toHexString() });
    expect(edited.stored()!.category_id).toEqual(CATEGORY_ID);
  });

  it('reads the key again on the next pass after a duplicate ends the run, and answers what it finds', async () => {
    let first = true;
    const h = harness({
      answer: {
        // The first read in the run misses the stored command; the next
        // read answers it.
        commandByRequestKey: () => {
          if (!first) return undefined;
          first = false;
          return null;
        },
      },
    });
    h.fake.store('commands', [
      command({ lease_expires_at: new Date(NOW.getTime() + 60_000) }),
    ]);
    const outcome = await settle(claim(h));

    expect(outcome).toEqual({
      error: expect.objectContaining({
        message: 'This policy save is still processing',
      }),
    });
    expect(h.tokens).toHaveLength(2);
    expect(h.sent()).toEqual([
      'commandByRequestKey',
      'createCommand',
      'commandByRequestKey',
    ]);
  });

  it('a store failure of the create that is no duplicate fails the claim with that error after one pass', async () => {
    const h = harness({ fail: 'createCommand' });

    await expect(claim(h)).rejects.toBe(STORE_DOWN);
    expect(h.tokens).toHaveLength(1);
    expect(h.fake.commands).toEqual([]);
  });

  it('a DuplicateKeyError is the only error the claim reads past', async () => {
    const duplicate = new DuplicateKeyError();
    const h = harness();
    let passes = 0;
    h.categoryIntegrity.withIntegrityMutationWithTx.mockImplementation(
      async () => {
        passes += 1;
        throw passes < 8 ? duplicate : new Error('not a duplicate');
      },
    );

    await expect(claim(h)).rejects.toThrow('not a duplicate');
    expect(passes).toBe(8);
  });

  it('refuses a command of another payload with 409', async () => {
    const h = harness();
    h.fake.store('commands', [command({ payload_hash: 'e'.repeat(64) })]);

    await expect(claim(h)).rejects.toThrow(
      'request_key was already used for a different policy payload',
    );
  });

  it('answers the response of a committed command, and gives up after 8 passes on a committed one without a response', async () => {
    const replay = harness();
    replay.fake.store('commands', [
      command({ status: 'committed', response: RESPONSE }),
    ]);
    await expect(claim(replay)).resolves.toEqual({ response: RESPONSE });

    const empty = harness();
    empty.fake.store('commands', [command({ status: 'committed' })]);
    await expect(claim(empty)).rejects.toThrow(
      'This policy save changed concurrently',
    );
    expect(empty.tokens).toHaveLength(8);
  });

  it('refuses a command with no attempt token with 409', async () => {
    const h = harness();
    h.fake.store('commands', [command({ attempt_token: '' })]);

    await expect(claim(h)).rejects.toThrow(
      'Policy save command is missing an attempt fence and requires repair',
    );
  });

  it('refuses a processing command whose lease runs one millisecond past now, and reclaims one whose lease is now or absent', async () => {
    const live = harness();
    live.fake.store('commands', [
      command({ lease_expires_at: new Date(NOW.getTime() + 1) }),
    ]);
    await expect(claim(live)).rejects.toThrow(
      'This policy save is still processing',
    );

    for (const lease of [{ lease_expires_at: NOW }, {}]) {
      const h = harness();
      const stored = command(lease);
      if (!('lease_expires_at' in lease)) delete stored.lease_expires_at;
      h.fake.store('commands', [stored]);
      const claimed = await claim(h);
      expect(claimed).toEqual(
        expect.objectContaining({
          status: 'processing',
          attempts: 2,
          lease_expires_at: new Date(NOW.getTime() + COMMAND_LEASE_MS),
        }),
      );
      expect(claimed.attempt_token).not.toBe(ATTEMPT);
    }
  });

  it('reclaims a processing command on its 19th attempt, refuses its 20th with 409, and counts a missing attempt count as 0', async () => {
    const nineteenth = harness();
    nineteenth.fake.store('commands', [command({ attempts: 19 })]);
    await expect(claim(nineteenth)).resolves.toEqual(
      expect.objectContaining({ attempts: 20 }),
    );

    const twentieth = harness();
    twentieth.fake.store('commands', [command({ attempts: 20 })]);
    await expect(claim(twentieth)).rejects.toThrow(
      'Policy save retry limit was reached',
    );

    const uncounted = harness();
    const stored = command();
    delete stored.attempts;
    uncounted.fake.store('commands', [stored]);
    await expect(claim(uncounted)).resolves.toEqual(
      expect.objectContaining({ attempts: 1 }),
    );
  });

  it.each([
    ['a planned object key alone', { planned_asset: ASSET }],
    ['an upload state alone', { upload_state: 'confirmed' }],
  ])(
    'moves an expired processing command with %s to compensating, compensates it, and claims it on the next pass',
    async (_label, media) => {
      const h = harness();
      h.fake.store('commands', [command(media)]);

      const claimed = await claim(h);

      expect(h.mediaCleanup.compensateLifecycleCommand).toHaveBeenCalledTimes(
        1,
      );
      expect(claimed).toEqual(
        expect.objectContaining({ status: 'processing', attempts: 2 }),
      );
      expect(h.sent()).toEqual([
        'commandByRequestKey',
        'moveExpiredToCompensation',
        'commandByRequestKey',
        'reclaimFailedAttempt',
      ]);
    },
  );

  it('refuses with 409 when the compensation of an expired attempt is still pending', async () => {
    const h = harness();
    h.fake.store('commands', [command({ planned_asset: ASSET })]);
    h.mediaCleanup.compensateLifecycleCommand.mockResolvedValueOnce(false);

    await expect(claim(h)).rejects.toThrow(
      'Previous policy media cleanup is still pending',
    );
  });

  it('refuses a compensating command with a live lease with 409, and renews an expired one, compensates it and claims it on the next pass', async () => {
    const live = harness();
    live.fake.store('commands', [
      command({
        status: 'compensating',
        compensation_token: 'held',
        lease_expires_at: new Date(NOW.getTime() + 1),
      }),
    ]);
    await expect(claim(live)).rejects.toThrow(
      'Previous policy media cleanup is still pending',
    );

    const expired = harness();
    expired.fake.store('commands', [
      command({ status: 'compensating', compensation_token: 'held' }),
    ]);
    await expect(claim(expired)).resolves.toEqual(
      expect.objectContaining({ status: 'processing' }),
    );
    expect(expired.sent()).toEqual([
      'commandByRequestKey',
      'renewExpiredCompensation',
      'commandByRequestKey',
      'reclaimFailedAttempt',
    ]);
  });

  it.each([
    ['a planned object key alone', { planned_asset: ASSET }],
    ['an upload state alone', { upload_state: 'planned' }],
  ])('refuses a failed command with %s with 409', async (_label, media) => {
    const h = harness();
    h.fake.store('commands', [command({ status: 'failed', ...media })]);

    await expect(claim(h)).rejects.toThrow(
      'Policy save failed with uncleared media and requires recovery',
    );
  });

  it('reclaims a failed command on its 19th attempt as processing with a 2 minute lease, and refuses its 20th with 409', async () => {
    const nineteenth = harness();
    nineteenth.fake.store('commands', [
      command({ status: 'failed', attempts: 19, last_error: 'gone' }),
    ]);
    await expect(claim(nineteenth)).resolves.toEqual(
      expect.objectContaining({
        status: 'processing',
        attempts: 20,
        lease_expires_at: new Date(NOW.getTime() + COMMAND_LEASE_MS),
      }),
    );
    expect(nineteenth.stored()).not.toHaveProperty('last_error');

    const twentieth = harness();
    twentieth.fake.store('commands', [
      command({ status: 'failed', attempts: 20 }),
    ]);
    await expect(claim(twentieth)).rejects.toThrow(
      'Policy save retry limit was reached',
    );
  });

  it('passes again when a rival took the attempt first: claimed on the 8th pass after 7 misses, 409 after 8', async () => {
    for (const [misses, outcome] of [
      [7, 'claimed'],
      [8, 'refused'],
    ] as const) {
      let missed = 0;
      const h = harness({
        answer: {
          reclaimExpiredAttempt: () =>
            missed < misses ? (missed++, null) : undefined,
        },
      });
      h.fake.store('commands', [command()]);

      const result = await settle(claim(h));

      expect(h.tokens).toHaveLength(8);
      if (outcome === 'claimed') {
        expect(result).toEqual({
          value: expect.objectContaining({ attempts: 2 }),
        });
      } else {
        expect(result).toEqual({
          error: expect.objectContaining({
            message: 'This policy save changed concurrently',
          }),
        });
      }
    }
  });

  it('passes again on a command in a status it does not know, and gives up after 8 passes', async () => {
    const h = harness();
    h.fake.store('commands', [command({ status: 'paused' })]);

    await expect(claim(h)).rejects.toThrow(
      'This policy save changed concurrently',
    );
    expect(h.tokens).toHaveLength(8);
  });

  it.each([
    [
      'its move of media to compensation',
      'moveExpiredToCompensation',
      { planned_asset: ASSET },
    ],
    [
      'its renewal of a compensation',
      'renewExpiredCompensation',
      { status: 'compensating', compensation_token: 'held' },
    ],
    [
      'its reclaim of a failed attempt',
      'reclaimFailedAttempt',
      { status: 'failed' },
    ],
  ] as const)(
    'passes again when %s matches nothing (a rival moved first), and gives up after 8 passes',
    async (_label, write, fields) => {
      const h = harness({ answer: { [write]: () => null } });
      h.fake.store('commands', [command(fields)]);

      await expect(claim(h)).rejects.toThrow(
        'This policy save changed concurrently',
      );
      expect(h.tokens).toHaveLength(8);
      expect(h.sent().filter((method) => method === write)).toHaveLength(8);
      expect(h.mediaCleanup.compensateLifecycleCommand).not.toHaveBeenCalled();
    },
  );

  it('reclaims a failed command that stores no attempt count as its first attempt', async () => {
    const h = harness();
    const stored = command({ status: 'failed' });
    delete stored.attempts;
    h.fake.store('commands', [stored]);

    await expect(claim(h)).resolves.toEqual(
      expect.objectContaining({ status: 'processing', attempts: 1 }),
    );
  });

  it.each([
    ['commandByRequestKey', {}, ['commandByRequestKey']],
    [
      'reclaimExpiredAttempt',
      {},
      ['commandByRequestKey', 'reclaimExpiredAttempt'],
    ],
    [
      'reclaimFailedAttempt',
      { status: 'failed' },
      ['commandByRequestKey', 'reclaimFailedAttempt'],
    ],
    [
      'moveExpiredToCompensation',
      { planned_asset: ASSET },
      ['commandByRequestKey', 'moveExpiredToCompensation'],
    ],
    [
      'renewExpiredCompensation',
      { status: 'compensating', compensation_token: 'held' },
      ['commandByRequestKey', 'renewExpiredCompensation'],
    ],
  ] as const)(
    'a store failure of %s in the claim alone fails it with that error after one pass, and nothing after it runs',
    async (method, fields, sentBefore) => {
      const h = harness({ fail: method, when: () => true });
      h.fake.store('commands', [command(fields)]);
      const before = h.fake.commands.map((row) => ({ ...row }));

      await expect(claim(h)).rejects.toBe(STORE_DOWN);
      expect(h.sent()).toEqual([...sentBefore]);
      expect(h.tokens).toHaveLength(1);
      expect(h.mediaCleanup.compensateLifecycleCommand).not.toHaveBeenCalled();
      expect(h.fake.commands).toEqual(before);
    },
  );
});

describe('PolicyAggregateService on the port: compensation after a failed save (#6462 Part 12)', () => {
  const fence = {
    request_key: KEY,
    payload_hash: HASH,
    category_id: CATEGORY_ID,
    attempt_token: ATTEMPT,
  };

  it("moves the attempt's processing command to compensating inside the run, with the error and a 60 s lease", async () => {
    const h = harness();
    h.fake.store('commands', [
      command({ lease_expires_at: new Date(NOW.getTime() + 60_000) }),
    ]);

    const row = await h.internals.beginCompensation(
      fence,
      new Error('the commit failed'),
    );

    expect(row).toEqual(
      expect.objectContaining({
        status: 'compensating',
        last_error: 'the commit failed',
        lease_expires_at: new Date(NOW.getTime() + COMPENSATION_LEASE_MS),
      }),
    );
    expect(h.calls).toEqual([{ method: 'beginCompensation', tx: h.tokens[0] }]);
  });

  it('a save whose commit fails compensates its own attempt, and one whose attempt another took compensates nothing', async () => {
    const own = harness();
    own.commit.mockRejectedValueOnce(new Error('the commit failed'));
    await expect(own.service.execute(dto())).rejects.toThrow(
      'the commit failed',
    );
    expect(own.mediaCleanup.compensateLifecycleCommand).toHaveBeenCalledTimes(
      1,
    );
    expect(own.stored()!.status).toBe('failed');

    const lost = harness();
    lost.commit.mockImplementationOnce(async () => {
      lost.fake.commands[0].attempt_token = 'rival-attempt';
      throw new Error('the commit failed');
    });
    await expect(lost.service.execute(dto())).rejects.toThrow(
      'the commit failed',
    );
    expect(lost.mediaCleanup.compensateLifecycleCommand).not.toHaveBeenCalled();
    expect(lost.stored()!.status).toBe('processing');
  });

  it('a save whose commit fails after another worker committed it answers the committed response, and compensates nothing', async () => {
    const h = harness();
    h.commit.mockImplementationOnce(async () => {
      Object.assign(h.fake.commands[0], {
        status: 'committed',
        response: RESPONSE,
      });
      throw new Error('the commit result was lost');
    });

    await expect(h.service.execute(dto())).resolves.toEqual(RESPONSE);
    expect(h.sent()).not.toContain('beginCompensation');
  });

  it('a store failure of the compensation write fails the save with that error, and compensates nothing', async () => {
    const h = harness({ fail: 'beginCompensation' });
    h.commit.mockRejectedValueOnce(new Error('the commit failed'));

    await expect(h.service.execute(dto())).rejects.toBe(STORE_DOWN);
    expect(h.mediaCleanup.compensateLifecycleCommand).not.toHaveBeenCalled();
    expect(h.stored()!.status).toBe('processing');
  });
});

describe("PolicyAggregateService on the port: every write of the fence's five runs takes the run's token (#6462 Part 12)", () => {
  it.each([
    ['recovery, processing without media', {}, 'recover'],
    ['recovery, processing with media', { planned_asset: ASSET }, 'recover'],
    [
      'recovery, compensating',
      { status: 'compensating', compensation_token: 'held' },
      'recover',
    ],
    ['the claim, a new command', null, 'claim'],
    ['the claim, an expired attempt', {}, 'claim'],
    ['the claim, a failed attempt', { status: 'failed' }, 'claim'],
    ['the claim, media to compensate', { planned_asset: ASSET }, 'claim'],
    [
      'the claim, a compensation to renew',
      { status: 'compensating', compensation_token: 'held' },
      'claim',
    ],
    [
      'the compensation',
      { lease_expires_at: new Date(NOW.getTime() + 60_000) },
      'begin',
    ],
  ] as const)(
    'a run that fails after the writer leaves every command as it was: %s',
    async (_label, fields, path) => {
      const h = harness({ failAfterWriter: true });
      if (fields) h.fake.store('commands', [command(fields)]);
      const before = h.fake.commands.map((row) => ({ ...row }));

      const outcome =
        path === 'recover'
          ? h.service.recoverExpiredCommands()
          : path === 'claim'
            ? claim(h)
            : h.internals.beginCompensation(
                {
                  request_key: KEY,
                  payload_hash: HASH,
                  category_id: CATEGORY_ID,
                  attempt_token: ATTEMPT,
                },
                new Error('the commit failed'),
              );

      await expect(outcome).rejects.toThrow('the run fails after the writer');
      expect(h.fake.commands).toEqual(before);
    },
  );
});
