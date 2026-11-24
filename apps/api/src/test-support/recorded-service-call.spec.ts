import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from './recorded-service-call';

// The raw findAndModify command's own `new` field, as the server receives it.
// It is not the deprecated Mongoose `new` option that
// common/mongoose-return-document.sweep.spec.ts refuses in option objects.
const WIRE_NEW = true;

describe('recordedServiceCalls (#6396)', () => {
  let dir: string;
  let value: unknown;
  const file = () => path.join(dir, 'load.json');
  const replayer = (record = false) => recordedServiceCalls(dir, { record });

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'recorded-service-'));
    value = {
      rates: { USD: 0.25 },
      fetchedAt: new Date('2026-11-15T05:00:00.000Z'),
    };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('fails on a missing recording, naming the file and how to make it', async () => {
    await expect(
      replayer()('load', { method: 'loadLastGood' }, async () => value),
    ).rejects.toThrow(`No recording at ${file()}`);
  });

  it('records a missing file in record mode, and keeps undefined distinct from null', async () => {
    await replayer(true)('load', { method: 'loadLastGood' }, async () => value);
    await replayer(true)(
      'empty',
      { method: 'saveLastGood' },
      async () => undefined,
    );

    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({
      call: { method: 'loadLastGood' },
      output: { rates: { USD: 0.25 }, fetchedAt: '2026-11-15T05:00:00.000Z' },
      effects: {},
    });
    expect(
      JSON.parse(readFileSync(path.join(dir, 'empty.json'), 'utf8')).output,
    ).toEqual({
      $undefined: true,
    });
    await expect(
      replayer()('load', { method: 'loadLastGood' }, async () => value),
    ).resolves.toBeUndefined();
  });

  it('fails on a changed output, in record mode too', async () => {
    const replay = replayer(true);
    await replay('load', { method: 'loadLastGood' }, async () => value);
    const before = readFileSync(file(), 'utf8');
    value = { rates: { USD: 0.5 } };

    await expect(
      replayer()('load', { method: 'loadLastGood' }, async () => value),
    ).rejects.toThrow();
    await expect(
      replay('load', { method: 'loadLastGood' }, async () => value),
    ).rejects.toThrow();
    expect(readFileSync(file(), 'utf8')).toBe(before);
  });

  it('stores what each effect source saw during the step', async () => {
    const seen: string[] = [];
    const replay = recordedServiceCalls(dir, {
      record: true,
      effects: {
        rows: {
          begin: () => {
            seen.length = 0;
          },
          end: () => seen.splice(0),
        },
      },
    });
    await replay('load', { method: 'loadLastGood' }, async () => {
      seen.push('usd');
      return null;
    });

    expect(JSON.parse(readFileSync(file(), 'utf8')).effects).toEqual({
      rows: ['usd'],
    });
    await expect(
      recordedServiceCalls(dir, {
        effects: {
          rows: {
            begin: () => {
              seen.length = 0;
            },
            end: () => seen.splice(0),
          },
        },
      })('load', { method: 'loadLastGood' }, async () => {
        seen.push('usd');
        return null;
      }),
    ).resolves.toBeUndefined();
  });

  it('names a recording that no step replayed', async () => {
    await replayer(true)('load', { method: 'loadLastGood' }, async () => null);
    await replayer(true)(
      'save',
      { method: 'saveLastGood' },
      async () => undefined,
    );

    const replay = replayer();
    await replay('load', { method: 'loadLastGood' }, async () => null);
    expect(replay.unreplayed()).toEqual(['save.json']);
  });

  it('restores the environment after a step that sets, changes or deletes a key, and after a step that throws', async () => {
    const env = process.env;
    const prior = {
      added: env.GGC_RECORDED_STEP_ADDED,
      changed: env.GGC_RECORDED_STEP_CHANGED,
      deleted: env.GGC_RECORDED_STEP_DELETED,
      leak: env.GGC_RECORDED_STEP_LEAK,
    };
    env.GGC_RECORDED_STEP_CHANGED = 'before';
    env.GGC_RECORDED_STEP_DELETED = 'gone';
    delete env.GGC_RECORDED_STEP_ADDED;
    delete env.GGC_RECORDED_STEP_LEAK;
    const putBack = (key: string, value: string | undefined) => {
      if (value === undefined) delete env[key];
      else env[key] = value;
    };
    try {
      const replay = replayer(true);
      await replay('load', { method: 'loadLastGood' }, async () => {
        env.GGC_RECORDED_STEP_ADDED = 'added';
        env.GGC_RECORDED_STEP_CHANGED = 'during';
        delete env.GGC_RECORDED_STEP_DELETED;
        return null;
      });
      expect(env.GGC_RECORDED_STEP_ADDED).toBeUndefined();
      expect(env.GGC_RECORDED_STEP_CHANGED).toBe('before');
      expect(env.GGC_RECORDED_STEP_DELETED).toBe('gone');
      expect(process.env).toBe(env);

      let seen: string | undefined = 'sentinel';
      await replay('next', { method: 'next' }, async () => {
        env.GGC_RECORDED_STEP_LEAK = 'leak';
        return null;
      });
      await replay('after', { method: 'after' }, async () => {
        seen = env.GGC_RECORDED_STEP_LEAK;
        return null;
      });
      expect(seen).toBeUndefined();
      expect(env.GGC_RECORDED_STEP_LEAK).toBeUndefined();

      await expect(
        replay('boom-run', { method: 'boomRun' }, async () => {
          env.GGC_RECORDED_STEP_ADDED = 'thrown-run';
          throw new Error('run failed');
        }),
      ).rejects.toThrow('run failed');
      expect(env.GGC_RECORDED_STEP_ADDED).toBeUndefined();

      await expect(
        replay(
          'boom-prepare',
          { method: 'boomPrepare' },
          async () => null,
          async () => {
            env.GGC_RECORDED_STEP_ADDED = 'thrown-prepare';
            throw new Error('prepare failed');
          },
        ),
      ).rejects.toThrow('prepare failed');
      expect(env.GGC_RECORDED_STEP_ADDED).toBeUndefined();

      await expect(
        replayer()('load', { method: 'loadLastGood' }, async () => {
          env.GGC_RECORDED_STEP_ADDED = 'mismatch';
          return { changed: true };
        }),
      ).rejects.toThrow();
      expect(env.GGC_RECORDED_STEP_ADDED).toBeUndefined();
      expect(env.GGC_RECORDED_STEP_CHANGED).toBe('before');
      expect(env.GGC_RECORDED_STEP_DELETED).toBe('gone');
      expect(process.env).toBe(env);
    } finally {
      putBack('GGC_RECORDED_STEP_ADDED', prior.added);
      putBack('GGC_RECORDED_STEP_CHANGED', prior.changed);
      putBack('GGC_RECORDED_STEP_DELETED', prior.deleted);
      putBack('GGC_RECORDED_STEP_LEAK', prior.leak);
    }
  });

  it('fails a full run that leaves a recording unreplayed', async () => {
    await replayer(true)('kept', { method: 'kept' }, async () => null);
    await replayer(true)(
      'orphan-recording',
      { method: 'orphan' },
      async () => null,
    );

    const replay = replayer();
    await replay('kept', { method: 'kept' }, async () => null);
    expect(replay.unreplayed()).toEqual(['orphan-recording.json']);
  });

  it('passes a filtered run of one step', async () => {
    // Jest's own `-t` is a case-insensitive RegExp on the circus test id
    // (`describe` titles, then the test title, joined with spaces).
    const livePattern = jestCircusPattern();
    const fullRunId =
      'recordedServiceCalls (#6396) fails a full run that leaves a recording unreplayed';
    if (livePattern && !livePattern.test(fullRunId)) {
      const unrelated = path.join(dir, 'zzz-unrelated-recording-file.json');
      writeFileSync(unrelated, '{}\n');
      expect(replayer().unreplayed()).toEqual([]);
      rmSync(unrelated);
    }

    await replayer(true)('step-alpha', { method: 'alpha' }, async () => null);
    await replayer(true)('step-beta', { method: 'beta' }, async () => null);

    const filtered = circusState(/step alpha/, [['step alpha'], ['step beta']]);
    const forgot = replayer();
    expect(withCircus(filtered, () => forgot.unreplayed())).toEqual([
      'step-alpha.json',
    ]);
    await forgot('step-alpha', { method: 'alpha' }, async () => null);
    expect(withCircus(filtered, () => forgot.unreplayed())).toEqual([]);

    const skipped = circusState(null, [['step alpha', 'skip'], ['step beta']]);
    expect(withCircus(skipped, () => replayer().unreplayed())).toEqual([
      'step-beta.json',
    ]);

    const focused = circusState(
      null,
      [['step alpha', 'only'], ['step beta']],
      true,
    );
    const priorCi = process.env.CI;
    delete process.env.CI;
    try {
      const desk = replayer();
      await desk('step-alpha', { method: 'alpha' }, async () => null);
      expect(withCircus(focused, () => desk.unreplayed())).toEqual([]);
      process.env.CI = '1';
      expect(withCircus(focused, () => desk.unreplayed())).toEqual([
        'step-beta.json',
      ]);
    } finally {
      if (priorCi === undefined) delete process.env.CI;
      else process.env.CI = priorCi;
    }
  });
});

describe('summarizeMongoCommand (#6396)', () => {
  it('keeps the filter, the update and the upsert flag, and drops the session', () => {
    const at = new Date('2026-11-15T05:00:00.000Z');
    const rows = summarizeMongoCommand('update', {
      update: 'fx_rate_snapshots',
      updates: [
        {
          q: { _id: 'USD', fetched_at: { $lt: at } },
          u: { $set: { fetched_at: at, rates: { USD: 0.25 } } },
          upsert: true,
          multi: false,
        },
      ],
      lsid: { id: 'session' },
      txnNumber: 7,
      $db: 'recorded_fx_123',
    });

    expect(rows).toEqual([
      {
        op: 'update',
        collection: 'fx_rate_snapshots',
        filter: {
          _id: 'USD',
          fetched_at: { $lt: { $date: '2026-11-15T05:00:00.000Z' } },
        },
        update: {
          $set: {
            fetched_at: { $date: '2026-11-15T05:00:00.000Z' },
            rates: { USD: 0.25 },
          },
        },
        upsert: true,
        multi: false,
      },
    ]);
  });

  it('summarizes a find, a find-and-modify and a delete', () => {
    expect(
      summarizeMongoCommand('find', {
        find: 'fx_rate_snapshots',
        filter: { _id: 'USD' },
        limit: 1,
      }),
    ).toEqual([
      {
        op: 'find',
        collection: 'fx_rate_snapshots',
        filter: { _id: 'USD' },
        limit: 1,
        sort: null,
        projection: null,
      },
    ]);
    expect(
      summarizeMongoCommand('findAndModify', {
        findAndModify: 'fx_source_health',
        query: { _id: 'bot' },
        update: [{ $set: { failing_since: new Date(0) } }],
        upsert: true,
        new: WIRE_NEW,
      }),
    ).toEqual([
      {
        op: 'findAndModify',
        collection: 'fx_source_health',
        filter: { _id: 'bot' },
        update: [
          { $set: { failing_since: { $date: '1970-01-01T00:00:00.000Z' } } },
        ],
        upsert: true,
        new: WIRE_NEW,
      },
    ]);
    expect(
      summarizeMongoCommand('delete', {
        delete: 'fx_source_health',
        deletes: [{ q: { _id: 'bot' }, limit: 1 }],
      }),
    ).toEqual([
      {
        op: 'delete',
        collection: 'fx_source_health',
        filter: { _id: 'bot' },
        limit: 1,
      },
    ]);
  });

  it('keeps a non-zero skip and leaves a zero skip off the find', () => {
    const base = {
      find: 'member_sign_in_events',
      filter: { ip: /^10\.1/i },
      limit: 20,
    };
    expect(summarizeMongoCommand('find', base)).toEqual([
      {
        op: 'find',
        collection: 'member_sign_in_events',
        filter: { ip: { $regex: '^10\\.1', $options: 'i' } },
        limit: 20,
        sort: null,
        projection: null,
      },
    ]);
    expect(summarizeMongoCommand('find', { ...base, skip: 0 })).toEqual(
      summarizeMongoCommand('find', base),
    );
    expect(summarizeMongoCommand('find', { ...base, skip: 40 })[0]).toEqual(
      expect.objectContaining({ skip: 40 }),
    );
  });

  it('summarizes an insert without its generated id, and a count, an aggregate, and the index commands', () => {
    const id = {
      _bsontype: 'ObjectId',
      toHexString: () => '665f0c0ffee0000000000001',
    };
    expect(
      summarizeMongoCommand('insert', {
        insert: 'member_sign_in_events',
        documents: [
          {
            _id: id,
            user_id: id,
            at: new Date('2026-11-15T05:00:00.000Z'),
          },
        ],
        lsid: { id: 'session' },
        $db: 'recorded_sign_in',
      }),
    ).toEqual([
      {
        op: 'insert',
        collection: 'member_sign_in_events',
        document: {
          user_id: { $oid: '665f0c0ffee0000000000001' },
          at: { $date: '2026-11-15T05:00:00.000Z' },
        },
      },
    ]);
    expect(
      summarizeMongoCommand('aggregate', {
        aggregate: 'member_sign_in_events',
        pipeline: [{ $match: { user_id: id } }, { $count: 'n' }],
      }),
    ).toEqual([
      {
        op: 'aggregate',
        collection: 'member_sign_in_events',
        pipeline: [
          { $match: { user_id: { $oid: '665f0c0ffee0000000000001' } } },
          { $count: 'n' },
        ],
      },
    ]);
    expect(
      summarizeMongoCommand('count', {
        count: 'member_sign_in_events',
        query: { user_id: id },
      }),
    ).toEqual([
      {
        op: 'count',
        collection: 'member_sign_in_events',
        query: { user_id: { $oid: '665f0c0ffee0000000000001' } },
      },
    ]);
    expect(
      summarizeMongoCommand('listIndexes', {
        listIndexes: 'member_sign_in_events',
        cursor: {},
      }),
    ).toEqual([{ op: 'listIndexes', collection: 'member_sign_in_events' }]);
    expect(
      summarizeMongoCommand('createIndexes', {
        createIndexes: 'member_sign_in_events',
        indexes: [{ name: 'ttl_member_sign_in_event', expireAfterSeconds: 0 }],
      }),
    ).toEqual([
      {
        op: 'createIndexes',
        collection: 'member_sign_in_events',
        indexes: [{ name: 'ttl_member_sign_in_event', expireAfterSeconds: 0 }],
      },
    ]);
  });
});

type CircusMode = 'skip' | 'only' | 'todo';

type CircusNode = {
  type: 'describeBlock' | 'test';
  name: string;
  parent?: CircusNode;
  children?: CircusNode[];
  mode?: CircusMode;
};

type CircusState = {
  rootDescribeBlock: CircusNode;
  hasFocusedTests: boolean;
  testNamePattern: RegExp | null;
};

function jestStateSymbol(): symbol {
  const symbol = Object.getOwnPropertySymbols(globalThis).find(
    (candidate) => candidate.description === 'JEST_STATE_SYMBOL',
  );
  if (!symbol) throw new Error('JEST_STATE_SYMBOL is missing');
  return symbol;
}

function jestCircusPattern(): RegExp | undefined {
  const symbol = Object.getOwnPropertySymbols(globalThis).find(
    (candidate) => candidate.description === 'JEST_STATE_SYMBOL',
  );
  if (!symbol) return undefined;
  const state = (globalThis as unknown as Record<symbol, unknown>)[symbol];
  if (!state || typeof state !== 'object') return undefined;
  const pattern = (state as { testNamePattern?: unknown }).testNamePattern;
  return pattern instanceof RegExp ? pattern : undefined;
}

function withCircus<T>(state: CircusState, read: () => T): T {
  const symbol = jestStateSymbol();
  const bag = globalThis as unknown as Record<symbol, unknown>;
  const previous = bag[symbol];
  bag[symbol] = state;
  try {
    return read();
  } finally {
    bag[symbol] = previous;
  }
}

function circusState(
  pattern: RegExp | null,
  tests: Array<[string, CircusMode?]>,
  hasFocusedTests = false,
): CircusState {
  const root: CircusNode = {
    type: 'describeBlock',
    name: 'ROOT_DESCRIBE_BLOCK',
    children: [],
  };
  const suite: CircusNode = {
    type: 'describeBlock',
    name: 'filtered replay',
    parent: root,
    children: [],
  };
  root.children?.push(suite);
  for (const [name, mode] of tests) {
    suite.children?.push({ type: 'test', name, parent: suite, mode });
  }
  return {
    rootDescribeBlock: root,
    hasFocusedTests,
    testNamePattern: pattern,
  };
}
