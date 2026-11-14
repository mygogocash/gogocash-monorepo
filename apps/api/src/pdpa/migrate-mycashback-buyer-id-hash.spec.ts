import {
  MinimiseUsageError,
  UnsafeStateError,
} from '../../scripts/minimise-usermycashbacks';
import {
  parseHashOptions,
  runHashMigration,
  type Census,
  type HashReads,
  type HashReport,
  type HashWrites,
} from '../../scripts/migrate-mycashback-buyer-id-hash';
import {
  classifyBuyerId,
  hashBuyerId,
} from '../../scripts/mycashback-buyer-id-hash';

/**
 * #2229 decision 1 (founder, 13 Nov 2026): the keyed-hash migration of
 * `usermycashbacks.buyerId` and `conversions.aff_sub1`. It rewrites two
 * collections that a reward join reads together, so this spec pins what a person
 * running it must be able to rely on, independently of a database: how it is
 * asked to run, that nothing is written without the confirmations, that the join
 * is the same before and after, that a second run changes nothing, and that no
 * report or log line ever holds a phone number, an id or a hash. The queries are
 * proved on a real server in migrate-mycashback-buyer-id-hash.mongo.spec.ts.
 */

const KEY = Buffer.from('0123456789abcdef'.repeat(4), 'hex');
const NOW = new Date('2026-11-20T00:00:00.000Z');
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);
// A conversion nobody has touched for over a year.
const OLD = daysAgo(400);

const hex = (n: number) => (0xa1b2c3 * 4096 + n).toString(16).padStart(24, '0');
const phoneId = (n: number) => `tmn.0812345${String(n).padStart(3, '0')}`;
const MEMBER = 'user_id:65a1b2c3d4e5f60718293a4b';
// Written as a code point, never as an escape or the character itself: an editor
// may turn either into an invisible character nobody can review.
const NBSP = String.fromCharCode(0x00a0);

describe('migrate-mycashback-buyer-id-hash: options', () => {
  it('given no flags > then it is a dry run with the defaults, and a 35 day quiet window', () => {
    expect(parseHashOptions([])).toEqual({
      apply: false,
      batchSize: 1000,
      sleepMs: 25,
      maxBatches: null,
      scanTimeoutSec: 600,
      database: null,
      confirmTarget: null,
      confirmEnvironment: null,
      confirmBackup: null,
      quietDays: 35,
      confirmKeyCheck: null,
    });
  });

  it('given --apply > then apply is on and no confirmation is assumed', () => {
    const options = parseHashOptions(['--apply']);
    expect(options.apply).toBe(true);
    expect(options.confirmTarget).toBeNull();
    expect(options.confirmEnvironment).toBeNull();
    expect(options.confirmBackup).toBeNull();
  });

  it('given --dry-run beside --apply > then it is a dry run: ambiguity never resolves to the write', () => {
    expect(parseHashOptions(['--apply', '--dry-run']).apply).toBe(false);
    expect(parseHashOptions(['--dry-run', '--apply']).apply).toBe(false);
  });

  it.each([
    ['0', 0],
    ['35', 35],
    ['365', 365],
  ])('given --quiet-days=%s > then the window is %s days', (value, days) => {
    expect(parseHashOptions([`--quiet-days=${value}`]).quietDays).toBe(days);
  });

  it.each(['-1', '366', 'abc', '1.5', ' 7', ''])(
    'given --quiet-days=%j > then it is refused',
    (value) => {
      expect(() => parseHashOptions([`--quiet-days=${value}`])).toThrow(
        MinimiseUsageError,
      );
    },
  );

  it('given the flags the Minimise script has too > then they mean the same here', () => {
    expect(
      parseHashOptions([
        '--batch-size=250',
        '--sleep-ms=0',
        '--max-batches=3',
        '--scan-timeout-sec=60',
        '--database=gogocash',
        '--confirm-target=h:27017/gogocash',
        '--confirm-environment=production',
        '--confirm-backup=backup-2026-11-20',
      ]),
    ).toMatchObject({
      batchSize: 250,
      sleepMs: 0,
      maxBatches: 3,
      scanTimeoutSec: 60,
      database: 'gogocash',
      confirmTarget: 'h:27017/gogocash',
      confirmEnvironment: 'production',
      confirmBackup: 'backup-2026-11-20',
    });
  });

  it.each([
    ['--batch-size=5001'],
    ['--batch-size=0'],
    ['--scan-timeout-sec=59'],
    ['--no-such-flag=1'],
    ['--key=0123456789abcdef'],
    ['--quiet-days=1', '--quiet-days=2'],
  ])('given %s > then it is refused', (...argv) => {
    expect(() => parseHashOptions(argv)).toThrow(MinimiseUsageError);
  });

  // The check value of the key (8 hex digits), printed by every run that has the
  // key. An apply must be given it back, so a second step cannot use another key.
  it.each(['08493309', 'FFE88F85', 'aBcDeF01'])(
    'given --confirm-key-check=%s > then it is kept, in lower case',
    (value) => {
      expect(
        parseHashOptions([`--confirm-key-check=${value}`]).confirmKeyCheck,
      ).toBe(value.toLowerCase());
    },
  );

  it.each([
    '',
    '0849330',
    '084933090',
    'zzzzzzzz',
    '0849 330',
    '0x849330',
    ' 8493309',
    '08493309\n',
  ])('given --confirm-key-check=%j > then it is refused', (value) => {
    expect(() => parseHashOptions([`--confirm-key-check=${value}`])).toThrow(
      MinimiseUsageError,
    );
  });

  it('given --confirm-key-check with no value or twice > then it is refused', () => {
    expect(() => parseHashOptions(['--confirm-key-check'])).toThrow(
      MinimiseUsageError,
    );
    expect(() =>
      parseHashOptions([
        '--confirm-key-check=08493309',
        '--confirm-key-check=ffe88f85',
      ]),
    ).toThrow(MinimiseUsageError);
  });

  it('given a refused --confirm-key-check > then the message never repeats what was typed', () => {
    let message = '';
    try {
      parseHashOptions(['--confirm-key-check=not-a-check-value-9']);
    } catch (error) {
      expect(error).toBeInstanceOf(MinimiseUsageError);
      message = (error as Error).message;
    }
    expect(message).not.toBe('');
    expect(message).not.toContain('not-a-check-value');
  });

  it('given a refusal > then the message never repeats what was typed after the flag', () => {
    for (const argv of [
      ['--quiet-days=secret-value-123'],
      ['--key=0123456789abcdef0123456789abcdef'],
      ['mongodb://user:s3cr3t@host/db'],
    ]) {
      let message = '';
      try {
        parseHashOptions(argv);
      } catch (error) {
        expect(error).toBeInstanceOf(MinimiseUsageError);
        message = (error as Error).message;
      }
      expect(message).not.toBe('');
      expect(message).not.toContain('secret-value');
      expect(message).not.toContain('0123456789abcdef0123');
      expect(message).not.toContain('s3cr3t');
    }
  });
});

type Row = { id: string; buyerId: unknown };
type Conv = {
  id: string;
  aff_sub1: unknown;
  createdAt?: Date;
  updatedAt?: Date;
  datetime_conversion?: Date;
  /** A postback stores its whole query here, so the id can sit in it a second time. */
  raw?: Record<string, unknown>;
  /** The hash the task-v2 lifecycle stored for this conversion, when it has one. */
  lifecycle_payload_hash?: string;
  /** Test switch: the stored hash reproduces from the row, so the run may recompute it. */
  hashReproduces?: boolean;
};

/**
 * Both collections as arrays, behind the two ports. `hashBuyer` is one step for
 * the row and its conversions, as the real one is one transaction; the real
 * transaction is proved on a real server.
 */
function makeWorld(
  rows: Row[],
  convs: Conv[] = [],
  flags: {
    replicaSet?: boolean;
    uniqueIndex?: boolean;
    /** An index on conversions that starts with aff_sub1. */
    convIndex?: boolean;
  } = {},
  /** `quest_conversion_quarantine`: the run only counts what its payload holds. */
  quarantine: Array<{ id: string; payload: Record<string, unknown> }> = [],
) {
  const state = {
    rows: rows.map((row) => ({ ...row })),
    // `raw` is copied too, so a write to it can never reach the fixture.
    convs: convs.map((conv) => ({
      ...conv,
      ...(conv.raw ? { raw: { ...conv.raw } } : {}),
    })),
    quarantine: quarantine.map((entry) => ({
      ...entry,
      payload: { ...entry.payload },
    })),
  };
  const calls = {
    order: [] as string[],
    hashBuyer: [] as Array<[string, string]>,
    /** The conversions each buyer step was told hold the plain id in `raw`. */
    rawCopyIds: [] as string[][],
    hashRows: [] as string[][],
    rowReads: 0,
    batchLimits: [] as number[],
  };
  const hooks: {
    beforeHashBuyer?: (plain: string) => void;
    beforeHashRows?: () => void;
  } = {};

  const kind = (value: unknown) => classifyBuyerId(value);
  const activity = (conv: Conv) =>
    [conv.createdAt, conv.updatedAt, conv.datetime_conversion].filter(
      (date): date is Date => date instanceof Date,
    );

  const reads: HashReads = {
    preflight: async () => ({
      replica_set: flags.replicaSet ?? true,
      buyer_id_unique_index: flags.uniqueIndex ?? true,
      conversions_aff_sub1_index: flags.convIndex ?? true,
    }),
    census: async (since) => {
      const rowsOf = (what: string) =>
        state.rows.filter((row) => kind(row.buyerId) === what).length;
      const plain = state.convs.filter(
        (conv) => kind(conv.aff_sub1) === 'plain',
      );
      const newest = plain
        .flatMap(activity)
        .map((date) => date.getTime())
        .sort((a, b) => b - a)[0];
      const census: Census = {
        usermycashbacks: {
          scanned: state.rows.length,
          plain: rowsOf('plain'),
          hashed: rowsOf('hashed'),
          other_prefix: rowsOf('other_prefix'),
          look_alike: rowsOf('look_alike'),
          tmn_other: rowsOf('tmn_other'),
          other: rowsOf('other'),
        },
        conversions: {
          plain_rows: plain.length,
          plain_values: new Set(plain.map((conv) => conv.aff_sub1)).size,
          hashed_rows: state.convs.filter(
            (conv) => kind(conv.aff_sub1) === 'hashed',
          ).length,
          look_alike_rows: state.convs.filter(
            (conv) => kind(conv.aff_sub1) === 'look_alike',
          ).length,
          tmn_other_rows: state.convs.filter(
            (conv) => kind(conv.aff_sub1) === 'tmn_other',
          ).length,
          plain_rows_recent: plain.filter((conv) =>
            activity(conv).some((date) => date.getTime() >= since.getTime()),
          ).length,
          raw_aff_sub1_plain_rows: state.convs.filter(
            (conv) => kind(conv.raw?.aff_sub1) === 'plain',
          ).length,
          raw_aff_sub_plain_rows: state.convs.filter(
            (conv) => kind(conv.raw?.aff_sub) === 'plain',
          ).length,
          plain_rows_with_lifecycle_hash: plain.filter(
            (conv) => typeof conv.lifecycle_payload_hash === 'string',
          ).length,
          newest_plain_activity:
            newest === undefined
              ? null
              : new Date(newest).toISOString().slice(0, 10),
        },
        quest_conversion_quarantine: {
          payload_aff_sub1_plain_rows: state.quarantine.filter(
            (entry) => kind(entry.payload.aff_sub1) === 'plain',
          ).length,
        },
      };
      return census;
    },
    joinCounts: async () => {
      const values = new Set(
        state.convs
          .map((conv) => conv.aff_sub1)
          .filter(
            (value): value is string =>
              kind(value) === 'plain' || kind(value) === 'hashed',
          ),
      );
      const buyers = new Set(state.rows.map((row) => row.buyerId));
      return {
        values: values.size,
        matched: [...values].filter((value) => buyers.has(value)).length,
      };
    },
    plainConversionTargets: async () => {
      // The union of three places a plain id can sit: aff_sub1, raw.aff_sub1 and
      // raw.aff_sub. A value found only in raw is still a buyer of its own.
      const byValue = new Map<string, Set<string>>();
      for (const conv of state.convs) {
        if (kind(conv.aff_sub1) === 'plain') {
          const value = conv.aff_sub1 as string;
          byValue.set(value, byValue.get(value) ?? new Set());
        }
      }
      for (const conv of state.convs) {
        for (const key of ['aff_sub1', 'aff_sub']) {
          const value = conv.raw?.[key];
          if (kind(value) === 'plain') {
            const ids = byValue.get(value as string) ?? new Set<string>();
            ids.add(conv.id);
            byValue.set(value as string, ids);
          }
        }
      }
      return [...byValue].map(([plain, ids]) => ({
        plain,
        rawCopyIds: [...ids],
      }));
    },
    plainRowBatch: async (after, limit) => {
      calls.rowReads += 1;
      calls.batchLimits.push(limit);
      return state.rows
        .filter(
          (row) =>
            kind(row.buyerId) === 'plain' && (after === null || row.id > after),
        )
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .slice(0, limit)
        .map((row) => ({ id: row.id, buyerId: row.buyerId as string }));
    },
  };

  const writes: HashWrites = {
    hashBuyer: async (plain, hashed, rawCopyIds) => {
      hooks.beforeHashBuyer?.(plain);
      calls.order.push('A');
      calls.hashBuyer.push([plain, hashed]);
      calls.rawCopyIds.push([...rawCopyIds]);
      let rowCount = 0;
      let convCount = 0;
      let rawCount = 0;
      let lifecycleCount = 0;
      let lifecycleLeft = 0;
      for (const row of state.rows) {
        if (row.buyerId === plain) {
          row.buyerId = hashed;
          rowCount += 1;
        }
      }
      // Before the id is rewritten: the stored lifecycle hash is recomputed only
      // when it reproduces, and the others are counted and left.
      for (const conv of state.convs) {
        if (
          conv.aff_sub1 === plain &&
          typeof conv.lifecycle_payload_hash === 'string'
        ) {
          if (conv.hashReproduces) {
            conv.lifecycle_payload_hash = `recomputed-for-${hashed}`;
            lifecycleCount += 1;
          } else {
            lifecycleLeft += 1;
          }
        }
      }
      for (const conv of state.convs) {
        if (conv.aff_sub1 === plain) {
          conv.aff_sub1 = hashed;
          convCount += 1;
        }
      }
      // Only the conversions it was told about, and only a key that still holds
      // the plain id: each write names the value it replaces.
      for (const id of rawCopyIds) {
        const raw = state.convs.find((conv) => conv.id === id)?.raw;
        for (const key of ['aff_sub1', 'aff_sub']) {
          if (raw && raw[key] === plain) {
            raw[key] = hashed;
            rawCount += 1;
          }
        }
      }
      return {
        rows: rowCount,
        conversions: convCount,
        raw_copies: rawCount,
        lifecycle_hashes: lifecycleCount,
        lifecycle_hashes_left: lifecycleLeft,
      };
    },
    hashRows: async (batch) => {
      hooks.beforeHashRows?.();
      calls.order.push('B');
      calls.hashRows.push(batch.map((entry) => entry.id));
      let matched = 0;
      for (const entry of batch) {
        const row = state.rows.find(
          (candidate) =>
            candidate.id === entry.id && candidate.buyerId === entry.plain,
        );
        if (row) {
          row.buyerId = entry.hashed;
          matched += 1;
        }
      }
      return { matched, modified: matched };
    },
  };

  return { state, calls, hooks, reads, writes };
}
type World = ReturnType<typeof makeWorld>;

/** Three buyers with conversions (one has no row), one without, and rows and conversions that must be left alone. */
function mixedWorld(flags?: Parameters<typeof makeWorld>[2]) {
  return makeWorld(
    [
      { id: hex(1), buyerId: phoneId(1) },
      { id: hex(2), buyerId: phoneId(2) },
      { id: hex(3), buyerId: phoneId(3) },
      { id: hex(4), buyerId: hashBuyerId(KEY, phoneId(4)) },
      { id: hex(5), buyerId: 'abc.0812345005' },
      { id: hex(6), buyerId: MEMBER },
    ],
    [
      { id: 'c1', aff_sub1: phoneId(1), createdAt: OLD, updatedAt: OLD },
      { id: 'c2', aff_sub1: phoneId(1), createdAt: OLD, updatedAt: OLD },
      { id: 'c3', aff_sub1: phoneId(2), createdAt: OLD, updatedAt: OLD },
      { id: 'c4', aff_sub1: phoneId(99), createdAt: OLD, updatedAt: OLD },
      { id: 'c5', aff_sub1: MEMBER, createdAt: OLD },
      { id: 'c6', aff_sub1: hashBuyerId(KEY, phoneId(4)), createdAt: OLD },
    ],
    flags,
  );
}

const DRY = { apply: false };
const APPLY = { apply: true };

async function run(
  world: World,
  mode: { apply: boolean },
  overrides: Record<string, unknown> = {},
  key: Buffer | null = KEY,
) {
  const logs: string[] = [];
  const report: HashReport = await runHashMigration({
    reads: world.reads,
    writes: mode.apply ? world.writes : null,
    options: {
      ...parseHashOptions([]),
      sleepMs: 0,
      batchSize: 2,
      apply: mode.apply,
      ...overrides,
    },
    key: mode.apply ? key : null,
    now: NOW,
    log: (line) => logs.push(line),
    sleep: async () => undefined,
  });
  return { report, logs };
}

const idsIn = (world: World) =>
  world.state.rows
    .map((row) => row.buyerId)
    .concat(world.state.convs.map((conv) => conv.aff_sub1)) as string[];

describe('migrate-mycashback-buyer-id-hash: a dry run', () => {
  it('given a dry run > then it writes nothing, and the report counts what an apply would rewrite', async () => {
    const world = mixedWorld();
    const before = JSON.stringify(world.state);
    const { report } = await run(world, DRY);
    expect(JSON.stringify(world.state)).toBe(before);
    expect(world.calls.order).toEqual([]);
    expect(report).toMatchObject({
      mode: 'dry-run',
      complete: true,
      steps: 0,
      quiet_days: 35,
      preflight: {
        replica_set: true,
        buyer_id_unique_index: true,
        conversions_aff_sub1_index: true,
      },
      before: {
        usermycashbacks: {
          scanned: 6,
          plain: 3,
          hashed: 1,
          other_prefix: 1,
          look_alike: 0,
          tmn_other: 0,
          other: 1,
        },
        conversions: {
          plain_rows: 4,
          plain_values: 3,
          hashed_rows: 1,
          look_alike_rows: 0,
          tmn_other_rows: 0,
          plain_rows_recent: 0,
          raw_aff_sub1_plain_rows: 0,
          raw_aff_sub_plain_rows: 0,
          newest_plain_activity: OLD.toISOString().slice(0, 10),
        },
      },
      after: null,
      // Values in conversions: three plain and one hashed. Rows for three of
      // them (the plain ones with a row, and the hashed one).
      join: { before: { values: 4, matched: 3 }, after: null },
      would_rewrite: {
        rows: 3,
        conversion_values: 3,
        conversion_rows: 4,
        raw_copies: 0,
      },
      rewritten: {
        rows: 0,
        conversion_rows: 0,
        raw_copies: 0,
        buyers_in_one_step: 0,
      },
      skipped_changed_rows: 0,
      ok: true,
      problems: [],
    });
  });

  it('given a dry run on a target that could not be applied to > then it says so and is not ok, and still writes nothing', async () => {
    const world = makeWorld(
      [{ id: hex(1), buyerId: phoneId(1) }],
      [{ id: 'c1', aff_sub1: phoneId(1), createdAt: OLD }],
      { replicaSet: false, uniqueIndex: false, convIndex: false },
    );
    const { report } = await run(world, DRY);
    expect(world.calls.order).toEqual([]);
    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toMatch(/replica set/);
    expect(report.problems.join(' ')).toMatch(/unique index/);
    expect(report.problems.join(' ')).toMatch(/starts with aff_sub1/);
  });

  it('given ids that look like phone ids in another spelling > then a dry run counts them and is not ok', async () => {
    const world = makeWorld(
      [
        { id: hex(1), buyerId: phoneId(1) },
        { id: hex(2), buyerId: ' tmn.0812345002' },
        { id: hex(3), buyerId: 'TMN.0812345003' },
      ],
      [{ id: 'c1', aff_sub1: 'tmn.0812345004 ', createdAt: OLD }],
    );
    const { report } = await run(world, DRY);
    expect(report.before.usermycashbacks.look_alike).toBe(2);
    expect(report.before.conversions.look_alike_rows).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toContain('2 row(s) in usermycashbacks');
    expect(report.problems.join(' ')).toContain('1 in conversions');
  });

  it('given a plain conversion touched inside the quiet window > then a dry run says a re-pull would be parked, and is not ok', async () => {
    const world = makeWorld(
      [{ id: hex(1), buyerId: phoneId(1) }],
      [
        {
          id: 'c1',
          aff_sub1: phoneId(1),
          createdAt: OLD,
          updatedAt: daysAgo(10),
        },
      ],
    );
    const { report } = await run(world, DRY);
    expect(report.before.conversions.plain_rows_recent).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toMatch(/last 35 days/);
    expect(report.problems.join(' ')).toMatch(/immutable attribution conflict/);
  });
});

describe('migrate-mycashback-buyer-id-hash: an apply', () => {
  it('given the mixed world > then every plain id becomes its hash in both collections, and nothing else changes', async () => {
    const world = mixedWorld();
    const untouched = {
      rows: world.state.rows.filter((row) =>
        [4, 5, 6].some((n) => row.id === hex(n)),
      ),
      convs: world.state.convs.filter((conv) => ['c5', 'c6'].includes(conv.id)),
    };
    const { report } = await run(world, APPLY);

    const h = (n: number) => hashBuyerId(KEY, phoneId(n));
    expect(world.state.rows.map((row) => row.buyerId)).toEqual([
      h(1),
      h(2),
      h(3),
      untouched.rows[0].buyerId,
      untouched.rows[1].buyerId,
      untouched.rows[2].buyerId,
    ]);
    expect(world.state.convs.map((conv) => [conv.id, conv.aff_sub1])).toEqual([
      ['c1', h(1)],
      ['c2', h(1)],
      ['c3', h(2)],
      ['c4', h(99)],
      ['c5', MEMBER],
      ['c6', untouched.convs[1].aff_sub1],
    ]);
    expect(world.state.convs[0].updatedAt).toEqual(OLD);
    expect(report).toMatchObject({
      mode: 'apply',
      complete: true,
      steps: 3,
      after: {
        usermycashbacks: { plain: 0, hashed: 4, other_prefix: 1, other: 1 },
        conversions: { plain_rows: 0, hashed_rows: 5 },
      },
      join: {
        before: { values: 4, matched: 3 },
        after: { values: 4, matched: 3 },
      },
      rewritten: {
        rows: 3,
        conversion_rows: 4,
        raw_copies: 0,
        buyers_in_one_step: 3,
      },
      skipped_changed_rows: 0,
      ok: true,
      problems: [],
    });
  });

  it('given a buyer that has conversions > then its row is rewritten with them in one step, and only rows with none are rewritten alone', async () => {
    const world = mixedWorld();
    await run(world, APPLY);
    // Buyers 1 and 2 and the one with no row go one by one; the row with no
    // conversion goes in a batch afterwards.
    expect(world.calls.order).toEqual(['A', 'A', 'A', 'B']);
    expect(world.calls.hashBuyer.map(([plain]) => plain)).toEqual([
      phoneId(1),
      phoneId(2),
      phoneId(99),
    ]);
    expect(world.calls.hashRows).toEqual([[hex(3)]]);
  });

  it('given a second apply over the first > then nothing is written and nothing changes', async () => {
    const world = mixedWorld();
    await run(world, APPLY);
    const settled = JSON.stringify(world.state);
    const writesBefore = world.calls.order.length;
    const { report } = await run(world, APPLY);
    expect(JSON.stringify(world.state)).toBe(settled);
    expect(world.calls.order.length).toBe(writesBefore);
    expect(report).toMatchObject({
      complete: true,
      steps: 0,
      would_rewrite: { rows: 0, conversion_values: 0, conversion_rows: 0 },
      rewritten: { rows: 0, conversion_rows: 0, buyers_in_one_step: 0 },
      ok: true,
    });
  });

  it('given a hash already in the data > then it is never hashed again', async () => {
    const world = mixedWorld();
    const alreadyHashed = hashBuyerId(KEY, phoneId(4));
    await run(world, APPLY);
    await run(world, APPLY);
    expect(world.state.rows[3].buyerId).toBe(alreadyHashed);
    expect(world.state.convs[5].aff_sub1).toBe(alreadyHashed);
  });

  it('given a batch size > then rows with no conversion go in batches no larger than it, each seen once', async () => {
    const rows = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
      id: hex(n),
      buyerId: phoneId(n),
    }));
    const world = makeWorld(rows);
    const { report } = await run(world, APPLY, { batchSize: 3 });
    expect(world.calls.hashRows.map((batch) => batch.length)).toEqual([
      3, 3, 1,
    ]);
    expect(world.calls.hashRows.flat()).toEqual(rows.map((row) => row.id));
    expect(new Set(world.calls.batchLimits)).toEqual(new Set([3]));
    expect(report.steps).toBe(3);
    expect(report.after?.usermycashbacks.plain).toBe(0);
  });

  it('given rows that are read and then not written > then each is attempted once, in _id order, and the run ends: the cursor moves to the last id of a page, not the first', async () => {
    // Rows that were hashed leave the plain filter, so a cursor that stayed on the
    // first id of a page would still make progress in a test that hashes them. A
    // writer that matches nothing (every row changed under it) leaves them all in
    // the filter, so only the cursor stops a row being read again.
    const rows = [1, 2, 3, 4, 5].map((n) => ({
      id: hex(n),
      buyerId: phoneId(n),
    }));
    const world = makeWorld(rows);
    world.writes.hashRows = async (batch) => {
      world.calls.order.push('B');
      world.calls.hashRows.push(batch.map((entry) => entry.id));
      return { matched: 0, modified: 0 };
    };
    const { report } = await run(world, APPLY);
    expect(world.calls.hashRows).toEqual([
      [hex(1), hex(2)],
      [hex(3), hex(4)],
      [hex(5)],
    ]);
    expect(report.steps).toBe(3);
    expect(report.skipped_changed_rows).toBe(5);
    expect(report.ok).toBe(false);
  });

  it('given --max-batches > then the run stops there, says it is incomplete, and a second run finishes without hashing anything twice', async () => {
    const full = mixedWorld();
    await run(full, APPLY);

    const staged = mixedWorld();
    const first = await run(staged, APPLY, { maxBatches: 1 });
    expect(first.report.complete).toBe(false);
    expect(first.report.steps).toBe(1);
    expect(first.report.ok).toBe(true);
    // The join held in the middle of the run: each buyer moves in one step.
    expect(first.report.join.after).toEqual(first.report.join.before);
    expect(staged.state).not.toEqual(full.state);

    const second = await run(staged, APPLY);
    expect(second.report.complete).toBe(true);
    expect(staged.state).toEqual(full.state);
  });

  it('given --max-batches 1 > then the first batch of buyers is done whole, the rest is untouched, and the join is as it was', async () => {
    const world = mixedWorld();
    await run(world, APPLY, { maxBatches: 1 });
    const h = (n: number) => hashBuyerId(KEY, phoneId(n));
    // Buyers 1 and 2, each with its conversions; buyer 3 (no conversion) and the
    // buyer with no row have not been reached.
    expect(world.state.rows.slice(0, 3).map((row) => row.buyerId)).toEqual([
      h(1),
      h(2),
      phoneId(3),
    ]);
    expect(world.state.convs.slice(0, 4).map((conv) => conv.aff_sub1)).toEqual([
      h(1),
      h(1),
      h(2),
      phoneId(99),
    ]);
    expect(await world.reads.joinCounts()).toEqual({ values: 4, matched: 3 });
  });

  it('given the hash key > then the values come from that key: another key, other values', async () => {
    const other = Buffer.from('fedcba9876543210'.repeat(4), 'hex');
    const a = mixedWorld();
    const b = mixedWorld();
    await run(a, APPLY);
    await run(b, APPLY, {}, other);
    expect(a.state.rows[0].buyerId).toBe(hashBuyerId(KEY, phoneId(1)));
    expect(b.state.rows[0].buyerId).toBe(hashBuyerId(other, phoneId(1)));
    expect(a.state.rows[0].buyerId).not.toBe(b.state.rows[0].buyerId);
  });

  it('given an apply and no key > then it refuses before any write', async () => {
    const world = mixedWorld();
    await expect(run(world, APPLY, {}, null)).rejects.toThrow(
      MinimiseUsageError,
    );
    expect(world.calls.order).toEqual([]);
  });
});

describe('migrate-mycashback-buyer-id-hash: the key check value in the report', () => {
  // Known answers from Python's hmac (see the helper spec): the periodic KEY
  // above gives 215469ee. A report never holds the key itself.
  it('given a key > then the report names its check value, for an apply and for a dry run that was given the key', async () => {
    const applied = await run(mixedWorld(), APPLY);
    expect(applied.report.key_check).toBe('215469ee');
    const dry = await runHashMigration({
      reads: mixedWorld().reads,
      writes: null,
      options: { ...parseHashOptions([]), sleepMs: 0, batchSize: 2 },
      key: KEY,
      now: NOW,
    });
    expect(dry.mode).toBe('dry-run');
    expect(dry.key_check).toBe('215469ee');
  });

  it('given no key > then there is no check value to print', async () => {
    const { report } = await run(mixedWorld(), DRY);
    expect(report.key_check).toBeNull();
  });

  it('given another key > then another check value, so a second step with the wrong key is told apart', async () => {
    const other = Buffer.from('fedcba9876543210'.repeat(4), 'hex');
    const { report } = await run(mixedWorld(), APPLY, {}, other);
    expect(report.key_check).toBe('c259a202');
  });
});

describe('migrate-mycashback-buyer-id-hash: what stops an apply before it writes', () => {
  const neverWrites = (world: World) => expect(world.calls.order).toEqual([]);

  it('given ids that look like phone ids in another spelling > then apply is refused and writes nothing', async () => {
    const world = makeWorld(
      [
        { id: hex(1), buyerId: phoneId(1) },
        { id: hex(2), buyerId: 'TMN.0812345002' },
      ],
      [{ id: 'c1', aff_sub1: phoneId(1), createdAt: OLD }],
    );
    await expect(run(world, APPLY)).rejects.toThrow(UnsafeStateError);
    neverWrites(world);
  });

  it('given a look-alike in conversions only, with every row plain > then apply is refused and writes nothing, and a dry run is not ok', async () => {
    // The row of this buyer is plain and will be hashed, while the conversion
    // keeps a spelling the reconciler still trims into the same buyer: the row
    // would move and the conversion would keep its phone and lose its join.
    const world = makeWorld(
      [{ id: hex(1), buyerId: phoneId(1) }],
      [
        { id: 'c1', aff_sub1: phoneId(1), createdAt: OLD },
        { id: 'c2', aff_sub1: `${phoneId(2)}${NBSP}`, createdAt: OLD },
      ],
    );
    const dry = await run(world, DRY);
    expect(dry.report.before.usermycashbacks.look_alike).toBe(0);
    expect(dry.report.before.conversions.look_alike_rows).toBe(1);
    expect(dry.report.ok).toBe(false);
    await expect(run(world, APPLY)).rejects.toThrow(UnsafeStateError);
    neverWrites(world);
  });

  it('given a plain conversion touched inside the window > then apply is refused and writes nothing', async () => {
    const world = makeWorld(
      [{ id: hex(1), buyerId: phoneId(1) }],
      [
        {
          id: 'c1',
          aff_sub1: phoneId(1),
          createdAt: OLD,
          updatedAt: daysAgo(34),
        },
      ],
    );
    await expect(run(world, APPLY)).rejects.toThrow(UnsafeStateError);
    neverWrites(world);
  });

  it('given activity exactly on the edge of the window > then it counts as inside, and one millisecond older does not', async () => {
    const edge = new Date(NOW.getTime() - 35 * DAY);
    const inside = makeWorld(
      [{ id: hex(1), buyerId: phoneId(1) }],
      [{ id: 'c1', aff_sub1: phoneId(1), createdAt: edge }],
    );
    await expect(run(inside, APPLY)).rejects.toThrow(UnsafeStateError);

    const outside = makeWorld(
      [{ id: hex(1), buyerId: phoneId(1) }],
      [
        {
          id: 'c1',
          aff_sub1: phoneId(1),
          createdAt: new Date(edge.getTime() - 1),
        },
      ],
    );
    const { report } = await run(outside, APPLY);
    expect(report.ok).toBe(true);
  });

  it('given a shorter window > then activity that the default window refuses is allowed', async () => {
    const world = makeWorld(
      [{ id: hex(1), buyerId: phoneId(1) }],
      [
        {
          id: 'c1',
          aff_sub1: phoneId(1),
          createdAt: OLD,
          updatedAt: daysAgo(10),
        },
      ],
    );
    const { report } = await run(world, APPLY, { quietDays: 7 });
    expect(report.ok).toBe(true);
    expect(report.rewritten.conversion_rows).toBe(1);
  });

  it('given any one of the three dates inside the window > then the conversion counts as recent', async () => {
    for (const field of ['createdAt', 'updatedAt', 'datetime_conversion']) {
      const world = makeWorld(
        [{ id: hex(1), buyerId: phoneId(1) }],
        [
          {
            id: 'c1',
            aff_sub1: phoneId(1),
            createdAt: OLD,
            updatedAt: OLD,
            datetime_conversion: OLD,
            [field]: daysAgo(3),
          },
        ],
      );
      await expect(run(world, APPLY)).rejects.toThrow(UnsafeStateError);
      neverWrites(world);
    }
  });

  it('given a target that is not a replica set > then apply is refused: the one-step rewrite needs a transaction', async () => {
    const world = mixedWorld({ replicaSet: false });
    await expect(run(world, APPLY)).rejects.toThrow(UnsafeStateError);
    neverWrites(world);
  });

  it('given no unique index on buyerId > then apply is refused: a clash could not be caught', async () => {
    const world = mixedWorld({ uniqueIndex: false });
    await expect(run(world, APPLY)).rejects.toThrow(UnsafeStateError);
    neverWrites(world);
  });

  it("given conversions has no index that starts with aff_sub1 > then apply is refused and writes nothing: each buyer's update would scan the collection, and a slow statement is logged with the plain id beside its hash", async () => {
    const world = mixedWorld({ convIndex: false });
    await expect(run(world, APPLY)).rejects.toThrow(UnsafeStateError);
    neverWrites(world);
  });

  it('given that refusal > then it says why in plain words, names the migration that creates the index, and holds no value', async () => {
    const world = mixedWorld({ convIndex: false });
    let message = '';
    try {
      await run(world, APPLY);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(
      /no usable index on conversions that starts with aff_sub1/,
    );
    expect(message).toMatch(/scan/);
    expect(message).toMatch(/log/);
    expect(message).toContain('migrate:conversion-aff-sub1-status-index');
    expect(message).not.toMatch(/0812345/);
  });

  it('given a refusal > then the message holds counts and no value', async () => {
    const world = makeWorld(
      [{ id: hex(1), buyerId: 'TMN.0812345001' }],
      [{ id: 'c1', aff_sub1: ' tmn.0812345002', createdAt: OLD }],
    );
    let message = '';
    try {
      await run(world, APPLY);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('1 row(s) in usermycashbacks');
    expect(message).not.toMatch(/0812345/);
  });
});

describe('migrate-mycashback-buyer-id-hash: ids that begin like a phone id and are none', () => {
  // `tmn.` and then something that is not a plain run of digits: a space, a
  // dash, a plus sign, a trailing letter. The repository's own personal-data rule
  // (`MYCASHBACK_PHONE_SUB`, `^\s*tmn\.`) treats each as phone-bearing, so the
  // report counts them, in both collections, and nothing rewrites them: a person
  // decides. They never block a run.
  const ODD_ROWS = ['tmn.081-234-5678', 'tmn.+66812345678'];
  const ODD_CONVERSIONS = [
    'tmn.0812345678x',
    'tmn.',
    ` TMN.0812345002x${NBSP}`,
  ];
  const oddWorld = () =>
    makeWorld(
      [
        { id: hex(1), buyerId: phoneId(1) },
        { id: hex(2), buyerId: ODD_ROWS[0] },
        { id: hex(3), buyerId: ODD_ROWS[1] },
      ],
      [
        { id: 'c1', aff_sub1: phoneId(1), createdAt: OLD },
        ...ODD_CONVERSIONS.map((aff_sub1, n) => ({
          id: `odd${n}`,
          aff_sub1,
          createdAt: OLD,
        })),
      ],
    );

  it('given such ids in both collections > then a dry run counts them under tmn_other, is still ok, and writes nothing', async () => {
    const world = oddWorld();
    const before = JSON.stringify(world.state);
    const { report } = await run(world, DRY);
    expect(JSON.stringify(world.state)).toBe(before);
    expect(report.before.usermycashbacks).toMatchObject({
      plain: 1,
      tmn_other: 2,
      look_alike: 0,
      other: 0,
    });
    expect(report.before.conversions).toMatchObject({
      plain_rows: 1,
      tmn_other_rows: 3,
      look_alike_rows: 0,
    });
    expect(report.problems).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('given such ids > then an apply leaves every one exactly as it was, reports them again after, and is ok', async () => {
    const world = oddWorld();
    const { report } = await run(world, APPLY);
    expect(world.state.rows.slice(1).map((row) => row.buyerId)).toEqual(
      ODD_ROWS,
    );
    expect(world.state.convs.slice(1).map((conv) => conv.aff_sub1)).toEqual(
      ODD_CONVERSIONS,
    );
    expect(report.after?.usermycashbacks.tmn_other).toBe(2);
    expect(report.after?.conversions.tmn_other_rows).toBe(3);
    expect(report.ok).toBe(true);
    // The one plain id did move.
    expect(world.state.rows[0].buyerId).toBe(hashBuyerId(KEY, phoneId(1)));
  });

  it('given such ids > then the report names counts only, never one of the ids', async () => {
    const { report, logs } = await run(oddWorld(), DRY);
    const text = JSON.stringify({ report, logs });
    for (const value of [...ODD_ROWS, ...ODD_CONVERSIONS]) {
      expect(text).not.toContain(value);
    }
  });
});

describe('migrate-mycashback-buyer-id-hash: when something goes wrong during an apply', () => {
  it('given a buyer step that fails > then the run stops, the report says how far it got, and it names the error and not its message', async () => {
    const world = mixedWorld();
    world.hooks.beforeHashBuyer = (plain) => {
      if (plain === phoneId(2)) {
        const error = new Error(
          `E11000 duplicate key error collection: usermycashbacks dup key: { buyerId: "${phoneId(2)}" }`,
        );
        error.name = 'MongoServerError';
        (error as Error & { codeName?: string }).codeName = 'DuplicateKey';
        throw error;
      }
    };
    const { report, logs } = await run(world, APPLY);
    expect(report.complete).toBe(false);
    expect(report.ok).toBe(false);
    expect(report.steps).toBe(0);
    expect(report.problems.join(' ')).toMatch(/MongoServerError DuplicateKey/);
    // The first buyer of the batch was finished before the second failed.
    expect(world.state.rows[0].buyerId).toBe(hashBuyerId(KEY, phoneId(1)));
    expect(world.state.rows[1].buyerId).toBe(phoneId(2));
    expect(world.calls.order).toEqual(['A']);
    const text = JSON.stringify({ report, logs });
    expect(text).not.toMatch(/0812345/);
    expect(text).not.toContain('E11000');
    expect(text).not.toContain('dup key');
    // The join is still whole: a buyer is never left half done.
    expect(report.join.after).toEqual(report.join.before);
  });

  it('given a batch of rows that fails > then the report is partial and names the error only', async () => {
    const world = makeWorld(
      [1, 2, 3].map((n) => ({ id: hex(n), buyerId: phoneId(n) })),
    );
    world.hooks.beforeHashRows = () => {
      throw Object.assign(new Error(`bulk write failed for ${phoneId(1)}`), {
        name: 'MongoBulkWriteError',
      });
    };
    const { report, logs } = await run(world, APPLY);
    expect(report.complete).toBe(false);
    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toMatch(/MongoBulkWriteError/);
    expect(JSON.stringify({ report, logs })).not.toMatch(/0812345/);
  });

  it('given rows that changed between the read and the write > then they are counted, left for a rerun, and the run says so', async () => {
    const world = makeWorld(
      [1, 2, 3].map((n) => ({ id: hex(n), buyerId: phoneId(n) })),
    );
    world.hooks.beforeHashRows = () => {
      // Someone changed row 2 after it was read.
      world.state.rows[1].buyerId = 'abc.0000000002';
    };
    const { report } = await run(world, APPLY, { batchSize: 5 });
    expect(report.skipped_changed_rows).toBe(1);
    expect(report.rewritten.rows).toBe(2);
    expect(report.problems.join(' ')).toMatch(/1 row\(s\) changed/);
    expect(report.ok).toBe(false);
  });

  it('given a plain id still there after a complete run > then it is a problem to rerun, not a success', async () => {
    const world = mixedWorld();
    const original = world.writes.hashBuyer;
    world.writes.hashBuyer = async (plain, hashed, rawCopyIds) => {
      const result = await original(plain, hashed, rawCopyIds);
      // A conversion arrives with the plain id just after its buyer moved.
      world.state.convs.push({ id: 'late', aff_sub1: plain, createdAt: NOW });
      return result;
    };
    const { report } = await run(world, APPLY, {}, KEY);
    expect(report.complete).toBe(true);
    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toMatch(/still hold/);
  });

  it('given the join counts differ after the run > then the run is not ok and says so', async () => {
    const world = mixedWorld();
    // A faulty writer: it hashes the conversions of a buyer with another key, so
    // the two collections stop agreeing. (Leaving the row alone would not do: the
    // batch phase would find it plain and hash it, healing the join.)
    const wrongKey = Buffer.from('fedcba9876543210'.repeat(4), 'hex');
    world.writes.hashBuyer = async (plain) => {
      const hashed = hashBuyerId(wrongKey, plain);
      let convCount = 0;
      for (const conv of world.state.convs) {
        if (conv.aff_sub1 === plain) {
          conv.aff_sub1 = hashed;
          convCount += 1;
        }
      }
      return {
        rows: 0,
        conversions: convCount,
        raw_copies: 0,
        lifecycle_hashes: 0,
        lifecycle_hashes_left: 0,
      };
    };
    const { report } = await run(world, APPLY);
    expect(report.join.before).toEqual({ values: 4, matched: 3 });
    expect(report.join.after?.matched).toBeLessThan(3);
    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toMatch(/join/);
  });

  it('given a late conversion that is recent > then the rerun is refused by the quiet window and writes nothing, and only a lower --quiet-days finishes the run', async () => {
    // The runbook used to say a run is safe to run again after any stop. A
    // conversion that lands after its buyer moved is recent, so the very guard that
    // protects the changeover refuses the rerun until the window has passed. The way
    // through is a lower --quiet-days, which gives that protection up: the runbook
    // says so, and this pins that it is what happens.
    const world = mixedWorld();
    let late = 0;
    const original = world.writes.hashBuyer;
    world.writes.hashBuyer = async (plain, hashed, rawCopyIds) => {
      const result = await original(plain, hashed, rawCopyIds);
      if (plain === phoneId(2) && late === 0) {
        late += 1;
        // Lands just after its buyer moved, a day before the rerun.
        world.state.convs.push({
          id: 'late',
          aff_sub1: plain,
          createdAt: daysAgo(1),
        });
      }
      return result;
    };
    const first = await run(world, APPLY);
    expect(late).toBe(1);
    expect(first.report.ok).toBe(false);
    expect(first.report.problems.join(' ')).toMatch(/still hold/);

    world.writes.hashBuyer = original;
    const writesBefore = world.calls.order.length;
    const state = JSON.stringify(world.state);
    await expect(run(world, APPLY)).rejects.toThrow(UnsafeStateError);
    expect(world.calls.order.length).toBe(writesBefore);
    expect(JSON.stringify(world.state)).toBe(state);

    const forced = await run(world, APPLY, { quietDays: 0 });
    expect(forced.report.ok).toBe(true);
    expect(forced.report.rewritten.conversion_rows).toBe(1);
  });

  it('given a run that repairs a half-done state > then merging a plain id with its hash is not a broken join, and the counts say what improved', async () => {
    // Buyer 1's row is already hashed, one conversion still carries the plain id
    // (written after its buyer moved, and quiet since for longer than the quiet
    // window: a more recent one would stop this rerun, as the next test shows) and
    // another carries the hash. Before: two
    // ids in conversions, one with a row. After: one id, with a row. The run
    // fixed the join, so it must not be reported as breaking it.
    const world = makeWorld(
      [{ id: hex(1), buyerId: hashBuyerId(KEY, phoneId(1)) }],
      [
        { id: 'c1', aff_sub1: phoneId(1), createdAt: OLD },
        { id: 'c2', aff_sub1: hashBuyerId(KEY, phoneId(1)), createdAt: OLD },
      ],
    );
    const { report } = await run(world, APPLY);
    expect(report.join).toEqual({
      before: { values: 2, matched: 1 },
      after: { values: 1, matched: 1 },
    });
    expect(report.problems).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('given a conversion that disappears mid-run and takes a match with it > then the join is reported as worse although no id was left without a row: a lost match is its own clause', async () => {
    // Buyer 2's only conversion is deleted by somebody else just before the
    // buyer's step. The ids with no row stay what they were (the one conversion
    // whose buyer has no row at all), so only the clause on matches can see that
    // a buyer who was joined is not any more.
    const world = mixedWorld();
    world.hooks.beforeHashBuyer = (plain) => {
      if (plain !== phoneId(2)) return;
      const index = world.state.convs.findIndex((conv) => conv.id === 'c3');
      if (index >= 0) world.state.convs.splice(index, 1);
    };
    const { report } = await run(world, APPLY);
    const { before, after } = report.join;
    expect(before).toEqual({ values: 4, matched: 3 });
    expect(after).toEqual({ values: 3, matched: 2 });
    expect(after!.values - after!.matched).toBe(before.values - before.matched);
    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toMatch(/join/);
  });

  it('given a conversion that arrives mid-run already hashed, for a buyer whose row exists under that hash > then the join is whole and the run is ok: the rule counts ids with no row, not ids', async () => {
    // Once the ingest hashes at the boundary, a conversion can arrive carrying
    // the hash of a buyer that already has a row. That adds an id to conversions
    // and a match with it: nothing is lost and nothing is left without a row.
    // Comparing the number of ids would call it a worse join.
    const world = makeWorld(
      [
        { id: hex(1), buyerId: phoneId(1) },
        { id: hex(7), buyerId: hashBuyerId(KEY, phoneId(7)) },
      ],
      [{ id: 'c1', aff_sub1: phoneId(1), createdAt: OLD }],
    );
    let arrived = false;
    world.hooks.beforeHashBuyer = () => {
      if (arrived) return;
      arrived = true;
      world.state.convs.push({
        id: 'late',
        aff_sub1: hashBuyerId(KEY, phoneId(7)),
        createdAt: NOW,
      });
    };
    const { report } = await run(world, APPLY);
    expect(arrived).toBe(true);
    expect(report.join.before).toEqual({ values: 1, matched: 1 });
    expect(report.join.after).toEqual({ values: 2, matched: 2 });
    expect(report.problems).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('given a run after which an id in conversions has no row it had before, or a new id appears > then the join is reported as broken', async () => {
    // Fewer matched ids: conversions hashed with another key.
    const lost = mixedWorld();
    const wrongKey = Buffer.from('fedcba9876543210'.repeat(4), 'hex');
    lost.writes.hashBuyer = async (plain) => {
      let converted = 0;
      for (const conv of lost.state.convs) {
        if (conv.aff_sub1 === plain) {
          conv.aff_sub1 = hashBuyerId(wrongKey, plain);
          converted += 1;
        }
      }
      return {
        rows: 0,
        conversions: converted,
        raw_copies: 0,
        lifecycle_hashes: 0,
        lifecycle_hashes_left: 0,
      };
    };
    const lostRun = await run(lost, APPLY);
    expect(lostRun.report.join.after?.matched).toBeLessThan(
      lostRun.report.join.before.matched,
    );
    expect(lostRun.report.ok).toBe(false);
    expect(lostRun.report.problems.join(' ')).toMatch(/join/);

    // More ids: a conversion with a plain id arrives after its buyer moved.
    const added = mixedWorld();
    const writes = added.writes.hashBuyer;
    added.writes.hashBuyer = async (plain, hashed, rawCopyIds) => {
      const result = await writes(plain, hashed, rawCopyIds);
      added.state.convs.push({
        id: `late-${plain}`,
        aff_sub1: plain,
        createdAt: OLD,
      });
      return result;
    };
    const addedRun = await run(added, APPLY);
    expect(addedRun.report.join.after?.values).toBeGreaterThan(
      addedRun.report.join.before.values,
    );
    expect(addedRun.report.ok).toBe(false);
    expect(addedRun.report.problems.join(' ')).toMatch(/join/);
  });

  it('given the conversions read hands back an id that is not plain > then the run stops and writes nothing', async () => {
    const world = makeWorld(
      [{ id: hex(1), buyerId: phoneId(1) }],
      [{ id: 'c1', aff_sub1: phoneId(1), createdAt: OLD }],
    );
    world.reads.plainConversionTargets = async () => [
      { plain: hashBuyerId(KEY, phoneId(1)), rawCopyIds: [] },
    ];
    await expect(run(world, APPLY)).rejects.toThrow(UnsafeStateError);
    expect(world.calls.order).toEqual([]);
  });

  it('given a read that hands back an id that is not plain > then the run stops and writes nothing for it', async () => {
    const world = makeWorld([{ id: hex(1), buyerId: phoneId(1) }]);
    world.reads.plainRowBatch = async () => [
      { id: hex(1), buyerId: hashBuyerId(KEY, phoneId(1)) },
    ];
    await expect(run(world, APPLY)).rejects.toThrow(UnsafeStateError);
    expect(world.calls.hashRows).toEqual([]);
  });
});

describe('migrate-mycashback-buyer-id-hash: the copies in conversions.raw', () => {
  // A postback stores its whole query in `raw`, and the top-level aff_sub1 is the
  // query's `aff_sub` if it has one, else its `aff_sub1`. So the plain id can sit
  // in `raw.aff_sub1` and in `raw.aff_sub` as well as in `aff_sub1`, and when both
  // keys arrive with different values, `raw` can hold a buyer's id that the
  // top-level field does not. conversions.raw is read: the Transactions detail
  // returns the whole stored conversion, and the held-conversions list selects it.
  // So a plain copy beside the hash is a copy of the phone next to the thing that
  // names its buyer, and an apply rewrites each in the same step as its buyer.
  const h = (n: number) => hashBuyerId(KEY, phoneId(n));
  const rawWorld = () =>
    makeWorld(
      [
        { id: hex(1), buyerId: phoneId(1) },
        { id: hex(2), buyerId: phoneId(2) },
        { id: hex(3), buyerId: phoneId(3) },
      ],
      [
        // The usual postback: the id in aff_sub1 and again in raw.
        {
          id: 'c1',
          aff_sub1: phoneId(1),
          createdAt: OLD,
          raw: { aff_sub1: phoneId(1), source: 'involve_postback' },
        },
        {
          id: 'c2',
          aff_sub1: phoneId(1),
          createdAt: OLD,
          raw: { aff_sub: phoneId(1), aff_sub1: phoneId(1) },
        },
        // Raw holds buyer 2's id where the top-level field holds a member.
        {
          id: 'c3',
          aff_sub1: MEMBER,
          createdAt: OLD,
          raw: { aff_sub: MEMBER, aff_sub1: phoneId(2) },
        },
        // And the other way round: aff_sub is the buyer, aff_sub1 a member.
        {
          id: 'c4',
          aff_sub1: phoneId(2),
          createdAt: OLD,
          raw: { aff_sub: phoneId(2), aff_sub1: MEMBER },
        },
        // The raw key holds something else: it is not this buyer's copy.
        {
          id: 'c5',
          aff_sub1: phoneId(1),
          createdAt: OLD,
          raw: { aff_sub1: MEMBER },
        },
        { id: 'c6', aff_sub1: phoneId(1), createdAt: OLD },
        { id: 'c7', aff_sub1: MEMBER, createdAt: OLD, raw: { kept: true } },
        // Buyer 3's id is only in raw: no conversion carries it up top.
        {
          id: 'c8',
          aff_sub1: MEMBER,
          createdAt: OLD,
          raw: { aff_sub1: phoneId(3), kept: 'yes' },
        },
      ],
    );

  it('given plain copies in raw > then a dry run counts them per key and says how many an apply would rewrite, and writes nothing', async () => {
    const world = rawWorld();
    const before = JSON.stringify(world.state);
    const { report } = await run(world, DRY);
    expect(JSON.stringify(world.state)).toBe(before);
    expect(report.before.conversions).toMatchObject({
      // c1, c2, c3 and c8 under aff_sub1; c2 and c4 under aff_sub
      raw_aff_sub1_plain_rows: 4,
      raw_aff_sub_plain_rows: 2,
    });
    expect(report.would_rewrite.raw_copies).toBe(6);
    expect(report.ok).toBe(true);
  });

  it('given plain copies in raw > then an apply rewrites each with the hash of ITS OWN id, beside its conversion, and nothing else in raw changes', async () => {
    const world = rawWorld();
    const { report } = await run(world, APPLY);
    const rawOf = (id: string) =>
      world.state.convs.find((conv) => conv.id === id)?.raw;
    const topOf = (id: string) =>
      world.state.convs.find((conv) => conv.id === id)?.aff_sub1;
    expect(rawOf('c1')).toEqual({ aff_sub1: h(1), source: 'involve_postback' });
    expect(rawOf('c2')).toEqual({ aff_sub: h(1), aff_sub1: h(1) });
    // The top-level field was a member and stays one; only the raw copy moved.
    expect(topOf('c3')).toBe(MEMBER);
    expect(rawOf('c3')).toEqual({ aff_sub: MEMBER, aff_sub1: h(2) });
    expect(topOf('c4')).toBe(h(2));
    expect(rawOf('c4')).toEqual({ aff_sub: h(2), aff_sub1: MEMBER });
    // A raw key that held another id is not this buyer's copy.
    expect(rawOf('c5')).toEqual({ aff_sub1: MEMBER });
    expect(topOf('c5')).toBe(h(1));
    // No raw at all stays no raw: nothing is created.
    expect(rawOf('c6')).toBeUndefined();
    expect(rawOf('c7')).toEqual({ kept: true });
    expect(rawOf('c8')).toEqual({ aff_sub1: h(3), kept: 'yes' });
    // Every copy matches the hash its own conversion carries up top.
    expect(
      world.state.convs.filter((c) => c.raw?.aff_sub1 === h(1)),
    ).toHaveLength(2);
    expect(report.rewritten).toEqual({
      rows: 3,
      conversion_rows: 5,
      raw_copies: 6,
      buyers_in_one_step: 3,
      lifecycle_hashes: 0,
      lifecycle_hashes_left: 0,
    });
    // What the dry run promised is what the apply did.
    expect(report.rewritten.raw_copies).toBe(report.would_rewrite.raw_copies);
    expect(report.after?.conversions).toMatchObject({
      plain_rows: 0,
      raw_aff_sub1_plain_rows: 0,
      raw_aff_sub_plain_rows: 0,
    });
    expect(report.problems).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('given a plain id that only raw holds > then it is a buyer of its own: its row is rewritten with its raw copy in one step, not left for the rows phase', async () => {
    const world = rawWorld();
    await run(world, APPLY);
    expect(world.calls.hashBuyer.map(([plain]) => plain)).toEqual([
      phoneId(1),
      phoneId(2),
      phoneId(3),
    ]);
    expect(world.calls.hashRows).toEqual([]);
    expect(world.state.rows.map((row) => row.buyerId)).toEqual([
      h(1),
      h(2),
      h(3),
    ]);
  });

  it('given a buyer step > then it is told exactly the conversions that hold its id in raw, each once', async () => {
    const world = rawWorld();
    await run(world, APPLY);
    expect(world.calls.rawCopyIds.map((ids) => [...ids].sort())).toEqual([
      ['c1', 'c2'],
      ['c3', 'c4'],
      ['c8'],
    ]);
  });

  it('given a raw copy that arrives after the read > then the run is not ok and says it still holds a plain id, and a second run rewrites it', async () => {
    const world = rawWorld();
    let late = 0;
    world.hooks.beforeHashBuyer = (plain) => {
      if (plain === phoneId(1) && late === 0) {
        late += 1;
        // A postback lands after the targets were read: its raw copy is not on
        // the list, though the top-level field is caught by the write itself.
        world.state.convs.push({
          id: 'late',
          aff_sub1: phoneId(1),
          createdAt: NOW,
          raw: { aff_sub1: phoneId(1) },
        });
      }
    };
    const first = await run(world, APPLY);
    expect(first.report.complete).toBe(true);
    expect(first.report.ok).toBe(false);
    expect(first.report.problems.join(' ')).toMatch(/still hold/);
    expect(first.report.problems.join(' ')).toMatch(/raw/);
    expect(first.report.after?.conversions.raw_aff_sub1_plain_rows).toBe(1);
    world.hooks.beforeHashBuyer = undefined;
    const second = await run(world, APPLY);
    expect(second.report.ok).toBe(true);
    expect(second.report.after?.conversions).toMatchObject({
      raw_aff_sub1_plain_rows: 0,
      raw_aff_sub_plain_rows: 0,
    });
    expect(
      world.state.convs.find((conv) => conv.id === 'late')?.raw?.aff_sub1,
    ).toBe(h(1));
  });

  it('given a copy of the plain id in raw after a complete run > then the run is not ok even when every row and conversion moved', async () => {
    const world = rawWorld();
    // A faulty writer that forgets raw: the census must still say so.
    const original = world.writes.hashBuyer;
    world.writes.hashBuyer = (plain, hashed) => original(plain, hashed, []);
    const { report } = await run(world, APPLY);
    expect(report.after?.conversions.plain_rows).toBe(0);
    expect(report.after?.conversions.raw_aff_sub1_plain_rows).toBeGreaterThan(
      0,
    );
    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toMatch(/still hold/);
  });

  it('given plain copies in raw > then the report and the log hold counts only', async () => {
    const world = rawWorld();
    const plains = idsIn(world);
    const dry = await run(world, DRY);
    const applied = await run(world, APPLY);
    for (const text of [JSON.stringify(dry), JSON.stringify(applied)]) {
      for (const value of plains) expect(text).not.toContain(value);
      expect(text).not.toMatch(/0812345/);
    }
  });
});

describe('migrate-mycashback-buyer-id-hash: the quarantine copies', () => {
  // A partner notice that was parked (`immutable_attribution_conflict` and the
  // like) stores the whole incoming conversion as `payload`, plain id included.
  // The payload is immutable evidence, so this script counts it and never writes
  // it: the founder decides from the number, and it never stops a run.
  const quarantineWorld = () =>
    makeWorld(
      [{ id: hex(1), buyerId: phoneId(1) }],
      [{ id: 'c1', aff_sub1: phoneId(1), createdAt: OLD }],
      {},
      [
        { id: 'q1', payload: { aff_sub1: phoneId(1), conversion_id: 1 } },
        { id: 'q2', payload: { aff_sub1: phoneId(9), conversion_id: 2 } },
        { id: 'q3', payload: { aff_sub1: MEMBER } },
        { id: 'q4', payload: { aff_sub1: hashBuyerId(KEY, phoneId(1)) } },
        { id: 'q5', payload: { conversion_id: 5 } },
      ],
    );

  it('given parked notices whose payload holds a plain id > then the census counts them, an apply leaves every payload as it was, and the run is ok', async () => {
    const world = quarantineWorld();
    const before = JSON.stringify(world.state.quarantine);
    const dry = await run(world, DRY);
    expect(
      dry.report.before.quest_conversion_quarantine.payload_aff_sub1_plain_rows,
    ).toBe(2);
    expect(dry.report.ok).toBe(true);
    const applied = await run(world, APPLY);
    expect(JSON.stringify(world.state.quarantine)).toBe(before);
    expect(
      applied.report.after?.quest_conversion_quarantine
        .payload_aff_sub1_plain_rows,
    ).toBe(2);
    expect(applied.report.ok).toBe(true);
    expect(applied.report.problems).toEqual([]);
  });

  it('given parked notices > then the report names a count and never an id', async () => {
    const { report, logs } = await run(quarantineWorld(), APPLY);
    const text = JSON.stringify({ report, logs });
    expect(text).not.toContain(phoneId(1));
    expect(text).not.toContain(phoneId(9));
    expect(text).not.toMatch(/0812345/);
  });
});

describe('migrate-mycashback-buyer-id-hash: what a report and a log may hold', () => {
  it('given a complete apply and a dry run > then no id, no phone digit run and no hash appears in the report or the log', async () => {
    const dry = mixedWorld();
    const applied = mixedWorld();
    const plains = idsIn(applied);
    const dryRun = await run(dry, DRY);
    const appliedRun = await run(applied, APPLY);
    const hashes = idsIn(applied);
    const keyHex = KEY.toString('hex');
    for (const text of [JSON.stringify(dryRun), JSON.stringify(appliedRun)]) {
      for (const value of [...plains, ...hashes]) {
        expect(text).not.toContain(value);
      }
      expect(text).not.toMatch(/0812345/);
      expect(text).not.toMatch(/\d{16,}/);
      // The key itself, whole and in pieces: the test key's hex never has 16
      // digits in a row, so the pattern above cannot see it.
      for (const piece of [keyHex, keyHex.slice(0, 32), keyHex.slice(0, 12)]) {
        expect(text).not.toContain(piece);
      }
    }
  });

  it('given a world whose rows phase is the first step > then the rows log line is written, and it holds a count and nothing else', async () => {
    // With buyers that have conversions the rows phase is not step 1, and that
    // line is only written at step 1 and every 20th: a test on such a world never
    // runs it. Here there are no conversions, so it does.
    const world = makeWorld(
      [1, 2, 3].map((n) => ({ id: hex(n), buyerId: phoneId(n) })),
    );
    const ids = idsIn(world);
    const { report, logs } = await run(world, APPLY);
    const hashes = idsIn(world);
    expect(report.steps).toBe(2);
    expect(logs.filter((line) => line.startsWith('rows:'))).toEqual([
      'rows: 2 rewritten so far',
    ]);
    const text = JSON.stringify({ report, logs });
    for (const value of [...ids, ...hashes]) expect(text).not.toContain(value);
    expect(text).not.toMatch(/0812345/);
    expect(text).not.toContain(KEY.toString('hex').slice(0, 12));
  });
});

describe('migrate-mycashback-buyer-id-hash: the lifecycle hash stored on a conversion (integrity review N1)', () => {
  const h = (n: number) => hashBuyerId(KEY, phoneId(n));
  // c1 and c3 hold a stored hash that reproduces, c2 one that does not, c4 none,
  // and c5 names a member (so it is not this run's).
  const lifecycleWorld = () =>
    makeWorld(
      [
        { id: hex(1), buyerId: phoneId(1) },
        { id: hex(2), buyerId: phoneId(2) },
      ],
      [
        {
          id: 'c1',
          aff_sub1: phoneId(1),
          createdAt: OLD,
          lifecycle_payload_hash: 'stored-1',
          hashReproduces: true,
        },
        {
          id: 'c2',
          aff_sub1: phoneId(1),
          createdAt: OLD,
          lifecycle_payload_hash: 'stored-2',
          hashReproduces: false,
        },
        {
          id: 'c3',
          aff_sub1: phoneId(2),
          createdAt: OLD,
          lifecycle_payload_hash: 'stored-3',
          hashReproduces: true,
        },
        { id: 'c4', aff_sub1: phoneId(2), createdAt: OLD },
        {
          id: 'c5',
          aff_sub1: MEMBER,
          createdAt: OLD,
          lifecycle_payload_hash: 'stored-5',
          hashReproduces: true,
        },
      ],
    );

  it('given a dry run > then it counts the plain conversions that hold a stored lifecycle hash, and promises that many rows, and writes nothing', async () => {
    const world = lifecycleWorld();
    const before = JSON.stringify(world.state);
    const { report } = await run(world, DRY);
    expect(JSON.stringify(world.state)).toBe(before);
    // c1, c2 and c3: not c4 (no hash) and not c5 (a member, not a plain id)
    expect(report.before.conversions.plain_rows_with_lifecycle_hash).toBe(3);
    expect(report.would_rewrite.lifecycle_hash_rows).toBe(3);
    expect(report.rewritten).toMatchObject({
      lifecycle_hashes: 0,
      lifecycle_hashes_left: 0,
    });
  });

  it('given an apply > then the report says how many stored hashes were recomputed and how many were left, summed over the buyers, and none is left in the census', async () => {
    const world = lifecycleWorld();
    const { report } = await run(world, APPLY);
    expect(report.rewritten).toMatchObject({
      lifecycle_hashes: 2,
      lifecycle_hashes_left: 1,
    });
    expect(report.after?.conversions.plain_rows_with_lifecycle_hash).toBe(0);
    const stored = (id: string) =>
      world.state.convs.find((conv) => conv.id === id)?.lifecycle_payload_hash;
    expect(stored('c1')).toBe(`recomputed-for-${h(1)}`);
    expect(stored('c2')).toBe('stored-2');
    expect(stored('c3')).toBe(`recomputed-for-${h(2)}`);
    expect(stored('c5')).toBe('stored-5');
    expect(report.ok).toBe(true);
    expect(report.problems).toEqual([]);
    // Counts only: no id and no hash value in the report.
    const text = JSON.stringify(report);
    expect(text).not.toContain(h(1));
    expect(text).not.toContain('recomputed-for');
  });
});
