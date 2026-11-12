import mongoose from 'mongoose';

import {
  connectReadOnly,
  runMixedIdCollectionsCli,
} from '../../scripts/count-mixed-object-id-collections';
import {
  FOUNDER_LOCKED_MIXED_ID_COLLECTIONS,
  buildMixedIdReport,
  countPlannedCollections,
  formatMixedIdDryRun,
  formatMixedIdResultLine,
  formatMixedIdSummary,
  parseMixedIdCollectionsArgs,
  planMixedIdCollections,
  verdictForCollection,
  type MixedIdCollectionResult,
} from './mixed-object-id-collections';
import {
  MIXED_OBJECT_ID_PATHS,
  type MixedObjectIdPath,
} from './mixed-object-id-paths';
import type {
  MixedIdCollectionCount,
  MixedIdCountDb,
  MixedIdPathCount,
} from './mixed-object-id-strings';

const TIME_LIMIT = Object.assign(new Error('time limit'), {
  code: 50,
  codeName: 'MaxTimeMSExpired',
});

function row(
  collection: string,
  file: string,
  path = 'user_id',
): MixedObjectIdPath {
  return {
    file,
    declaredAt: `${collection}.${path}`,
    schema: `${collection}Schema`,
    path,
    collection,
  };
}

/** A Proxy that answers only the named methods. Any other string property throws. */
function readOnly<T extends object>(allowed: readonly string[], methods: T): T {
  return new Proxy(methods, {
    get(target, prop) {
      if (typeof prop === 'symbol' || prop === 'then') return undefined;
      if (allowed.includes(prop)) return Reflect.get(target, prop);
      throw new Error(`not a read: ${String(prop)}`);
    },
  });
}

type FakeOptions = {
  /** Collections the database has. */
  names: string[];
  /** Counts by `collection.field.kind` (kind: string, objectId or other); 0 when absent. */
  counts?: Record<string, number | Error>;
};

/**
 * A fake database that answers only the reads the count makes. `touched`
 * records every collection it is asked for, in order, and `events` gets one
 * `touch:<name>` entry for each, so a spec can see when a result is reported.
 */
function fakeDb(options: FakeOptions, events: string[] = []) {
  const touched: string[] = [];
  const maxTimes = new Set<number>();
  const db = readOnly(['listCollections', 'collection'], {
    listCollections: () => ({
      toArray: async () => options.names.map((name) => ({ name })),
    }),
    collection: (name: string) => {
      touched.push(name);
      events.push(`touch:${name}`);
      return readOnly(['estimatedDocumentCount', 'countDocuments'], {
        estimatedDocumentCount: async () => 0,
        countDocuments: async (
          filter: Record<string, unknown>,
          countOptions: { maxTimeMS: number },
        ) => {
          maxTimes.add(countOptions.maxTimeMS);
          const branch =
            (filter.$or as Array<Record<string, unknown>> | undefined)?.[0] ??
            filter;
          const field = Object.keys(branch)[0] ?? '';
          const kind = (branch[field] as { $type?: string }).$type ?? 'other';
          const outcome = options.counts?.[`${name}.${field}.${kind}`] ?? 0;
          if (outcome instanceof Error) throw outcome;
          return outcome;
        },
      });
    },
  });
  return { db: db as unknown as MixedIdCountDb, touched, maxTimes };
}

const ALL_COLLECTIONS = [
  ...new Set(MIXED_OBJECT_ID_PATHS.map((entry) => entry.collection)),
];

function pathCount(
  string: number | 'timeout',
  other: number | 'timeout' = 0,
  objectId: number | 'timeout' = 5,
): MixedIdPathCount {
  return { path: 'user_id', declaredAt: 'X.user_id', string, objectId, other };
}

function found(...paths: MixedIdPathCount[]): MixedIdCollectionCount {
  return { collection: 'x', found: true, total: 5, paths };
}

describe('#2867 per-collection mixed id counts', () => {
  describe('planMixedIdCollections', () => {
    const ROWS = [
      row('b_coll', 'b/schemas/b.schema.ts', 'user_id'),
      row('b_coll', 'b/schemas/b.schema.ts', 'plan_id'),
      row('a_coll', 'a/schemas/a.schema.ts'),
      row('locked_coll', 'withdraw/schemas/l.schema.ts'),
    ];

    it('groups the paths by collection, sorted by name, and keeps the rows a count may see', () => {
      const plan = planMixedIdCollections(ROWS, {
        lockedCollections: ['locked_coll'],
      });

      expect(plan.planned).toEqual([
        {
          collection: 'a_coll',
          schemaFiles: ['a/schemas/a.schema.ts'],
          paths: ['user_id'],
        },
        {
          collection: 'b_coll',
          schemaFiles: ['b/schemas/b.schema.ts'],
          paths: ['user_id', 'plan_id'],
        },
      ]);
      expect(plan.rows.map((entry) => entry.path)).toEqual([
        'user_id',
        'user_id',
        'plan_id',
      ]);
    });

    it('lists a founder-locked collection apart and never hands its rows to a count', () => {
      const plan = planMixedIdCollections(ROWS, {
        lockedCollections: ['locked_coll'],
      });

      expect(plan.lockedLeftOut).toEqual([
        {
          collection: 'locked_coll',
          schemaFiles: ['withdraw/schemas/l.schema.ts'],
          paths: ['user_id'],
        },
      ]);
      expect(
        plan.rows.some((entry) => entry.collection === 'locked_coll'),
      ).toBe(false);
    });

    it('narrows the plan to the named collections and still lists every locked one', () => {
      const plan = planMixedIdCollections(ROWS, {
        lockedCollections: ['locked_coll'],
        only: ['b_coll'],
      });

      expect(plan.planned.map((entry) => entry.collection)).toEqual(['b_coll']);
      expect(plan.rows.every((entry) => entry.collection === 'b_coll')).toBe(
        true,
      );
      expect(plan.lockedLeftOut.map((entry) => entry.collection)).toEqual([
        'locked_coll',
      ]);
    });

    it('refuses a founder-locked name and an unlisted name', () => {
      expect(() =>
        planMixedIdCollections(ROWS, {
          lockedCollections: ['locked_coll'],
          only: ['locked_coll'],
        }),
      ).toThrow('--collection=locked_coll is founder-locked');
      expect(() =>
        planMixedIdCollections(ROWS, {
          lockedCollections: ['locked_coll'],
          only: ['nope'],
        }),
      ).toThrow('--collection=nope is not a listed collection');
    });

    describe('on the real allowlist', () => {
      const plan = planMixedIdCollections(MIXED_OBJECT_ID_PATHS);
      const plannedNames = plan.planned.map((entry) => entry.collection);
      const lockedNames = plan.lockedLeftOut.map((entry) => entry.collection);

      it('puts every collection on exactly one side and drops no row', () => {
        expect(
          plannedNames.filter((name) => lockedNames.includes(name)),
        ).toEqual([]);
        expect(plannedNames.length + lockedNames.length).toBe(
          ALL_COLLECTIONS.length,
        );
        const lockedRows = MIXED_OBJECT_ID_PATHS.filter((entry) =>
          lockedNames.includes(entry.collection),
        );
        expect(plan.rows).toHaveLength(
          MIXED_OBJECT_ID_PATHS.length - lockedRows.length,
        );
      });

      // Independent of the snapshot and of the config: the two folders the
      // founder named. If every row under them is ever switched, delete this.
      it('leaves out every row declared under point/ or withdraw/', () => {
        const named = MIXED_OBJECT_ID_PATHS.filter((entry) =>
          /^(point|withdraw)\//.test(entry.file),
        );

        expect(named.length).toBeGreaterThan(0);
        for (const entry of named) {
          expect(lockedNames).toContain(entry.collection);
          expect(plannedNames).not.toContain(entry.collection);
          expect(plan.rows).not.toContain(entry);
        }
      });

      it('lists exactly the collections whose schema file the founder lock covers', async () => {
        const { loadConfig, evaluateFounderLock } =
          await import('../../../../scripts/risk-tier.mjs');
        const config = loadConfig();
        const expected = [
          ...new Set(
            MIXED_OBJECT_ID_PATHS.filter(
              (entry) =>
                evaluateFounderLock([`apps/api/src/${entry.file}`], config)
                  .blocked,
            ).map((entry) => entry.collection),
          ),
        ].sort();

        // On a failure: the API image has no scripts/risk-tier.config.json, so
        // the list in mixed-object-id-collections.ts is a snapshot. Add the
        // names under `add` and delete the ones under `remove`. CI runs this spec
        // only when apps/api changes, so a PR that edits just the config can leave
        // the snapshot stale until the next API PR goes red here (#2867).
        const snapshot = [...FOUNDER_LOCKED_MIXED_ID_COLLECTIONS];
        expect(new Set(snapshot).size).toBe(snapshot.length);
        expect({
          add: expected.filter((name) => !snapshot.includes(name)),
          remove: snapshot.filter((name) => !expected.includes(name)),
        }).toEqual({ add: [], remove: [] });
      });
    });
  });

  describe('verdictForCollection', () => {
    const EMPTY_COLLECTION: MixedIdCollectionCount = {
      collection: 'x',
      found: true,
      total: 0,
      paths: [pathCount(0, 0, 0)],
    };
    const MISSING: MixedIdCollectionCount = { collection: 'x', found: false };

    it.each([
      ['every count is 0', 'ready', found(pathCount(0, 0, 5))],
      ['an empty collection', 'ready', EMPTY_COLLECTION],
      ['a string id is stored', 'backfill', found(pathCount(2, 0, 3))],
      ['a value is neither id nor null', 'inspect', found(pathCount(0, 1, 4))],
      ['strings and other values', 'inspect', found(pathCount(2, 1, 3))],
      [
        'one path of several holds strings',
        'backfill',
        found(pathCount(0, 0), pathCount(3, 0)),
      ],
      [
        'the string count timed out',
        'incomplete',
        found(pathCount('timeout', 0)),
      ],
      [
        'the other count timed out',
        'incomplete',
        found(pathCount(0, 'timeout')),
      ],
      [
        'only the ObjectId count timed out',
        'incomplete',
        found(pathCount(0, 0, 'timeout')),
      ],
      [
        'strings are known and another count timed out',
        'backfill',
        found(pathCount(2, 'timeout')),
      ],
      [
        'other values are known and the string count timed out',
        'inspect',
        found(pathCount('timeout', 1)),
      ],
      ['no path was counted', 'incomplete', found()],
      ['the collection is not in the database', 'not-found', MISSING],
    ])('reads %s as %s', (_label, verdict, entry) => {
      expect(verdictForCollection(entry)).toBe(verdict);
    });
  });

  describe('countPlannedCollections', () => {
    const plan = planMixedIdCollections(MIXED_OBJECT_ID_PATHS);

    it('touches only the planned collections and never a founder-locked one', async () => {
      const { db, touched } = fakeDb({ names: ALL_COLLECTIONS });

      await countPlannedCollections(db, plan, { maxTimeMS: 60000 });

      expect(touched.length).toBeGreaterThan(0);
      expect([...touched].sort()).toEqual(
        plan.planned.map((entry) => entry.collection).sort(),
      );
      for (const locked of plan.lockedLeftOut) {
        expect(touched).not.toContain(locked.collection);
      }
    });

    it('reports each collection as soon as it is counted, in name order', async () => {
      const events: string[] = [];
      const { db } = fakeDb({ names: ALL_COLLECTIONS }, events);

      await countPlannedCollections(db, plan, { maxTimeMS: 60000 }, (result) =>
        events.push(`result:${result.collection}`),
      );

      const [first, second] = plan.planned.map((entry) => entry.collection);
      expect(events.slice(0, 4)).toEqual([
        `touch:${first}`,
        `result:${first}`,
        `touch:${second}`,
        `result:${second}`,
      ]);
    });

    it('gives every collection a verdict from its own counts', async () => {
      const [a, b, c] = plan.planned;
      const field = (entry: (typeof plan.planned)[number]) => entry.paths[0];
      const { db } = fakeDb({
        names: ALL_COLLECTIONS.filter((name) => name !== c.collection),
        counts: { [`${b.collection}.${field(b)}.string`]: 4 },
      });

      const results = await countPlannedCollections(db, plan, {
        maxTimeMS: 60000,
      });
      const verdictOf = (name: string) =>
        results.find((result) => result.collection === name)?.verdict;

      expect(verdictOf(a.collection)).toBe('ready');
      expect(verdictOf(b.collection)).toBe('backfill');
      expect(verdictOf(c.collection)).toBe('not-found');
      expect(results).toHaveLength(plan.planned.length);
    });

    it('marks a timed-out collection incomplete and still counts the rest', async () => {
      const [a, b] = plan.planned;
      const { db } = fakeDb({
        names: ALL_COLLECTIONS,
        counts: { [`${a.collection}.${a.paths[0]}.string`]: TIME_LIMIT },
      });

      const results = await countPlannedCollections(db, plan, {
        maxTimeMS: 60000,
      });

      expect(results[0].verdict).toBe('incomplete');
      expect(results.find((r) => r.collection === b.collection)?.verdict).toBe(
        'ready',
      );
    });

    it('stops at a failure that is not a time limit, after reporting the earlier collections', async () => {
      const [a, b] = plan.planned;
      const reported: string[] = [];
      const { db } = fakeDb({
        names: ALL_COLLECTIONS,
        counts: {
          [`${b.collection}.${b.paths[0]}.string`]: new Error('network down'),
        },
      });

      await expect(
        countPlannedCollections(db, plan, { maxTimeMS: 60000 }, (result) =>
          reported.push(result.collection),
        ),
      ).rejects.toThrow('network down');
      expect(reported).toEqual([a.collection]);
    });

    it('passes the time limit to every count', async () => {
      const { db, maxTimes } = fakeDb({ names: ALL_COLLECTIONS });

      await countPlannedCollections(db, plan, { maxTimeMS: 4321 });

      expect([...maxTimes]).toEqual([4321]);
    });
  });

  describe('parseMixedIdCollectionsArgs', () => {
    it('defaults to a dry run over every planned collection', () => {
      expect(parseMixedIdCollectionsArgs([])).toEqual({
        run: false,
        confirmTarget: null,
        collections: [],
        maxTimeMS: 60000,
      });
    });

    it('reads --run, --confirm-target, repeated --collection and --max-time-ms', () => {
      expect(
        parseMixedIdCollectionsArgs([
          '--run',
          '--confirm-target=h1:27017/db',
          '--collection=a',
          '--collection=b',
          '--collection=a',
          '--max-time-ms=600000',
        ]),
      ).toEqual({
        run: true,
        confirmTarget: 'h1:27017/db',
        collections: ['a', 'b'],
        maxTimeMS: 600000,
      });
    });

    it('accepts --dry-run alone and refuses it beside --run', () => {
      expect(parseMixedIdCollectionsArgs(['--dry-run']).run).toBe(false);
      expect(() => parseMixedIdCollectionsArgs(['--dry-run', '--run'])).toThrow(
        '--dry-run and --run cannot be combined',
      );
    });

    it.each(['--apply', '--write', '--fix', '--run=true', '--collection'])(
      'refuses %s',
      (flag) => {
        expect(() => parseMixedIdCollectionsArgs([flag])).toThrow(
          `Unknown flag ${flag}`,
        );
      },
    );

    it('refuses an empty collection name and a time limit out of range', () => {
      expect(() => parseMixedIdCollectionsArgs(['--collection='])).toThrow(
        '--collection needs a collection name',
      );
      expect(() => parseMixedIdCollectionsArgs(['--max-time-ms=999'])).toThrow(
        '--max-time-ms must be a whole number',
      );
    });
  });

  describe('output', () => {
    const plan = planMixedIdCollections(MIXED_OBJECT_ID_PATHS);

    it('shows the dry run: the counts, every planned and locked collection, and how to count', () => {
      const text = formatMixedIdDryRun(plan);

      expect(text).toContain('DRY RUN');
      const lockedPaths = MIXED_OBJECT_ID_PATHS.length - plan.rows.length;
      expect(text).toContain(
        `Planned collections: ${plan.planned.length} (paths: ${plan.rows.length})`,
      );
      expect(text).toContain(
        `Left out as founder-locked collections: ${plan.lockedLeftOut.length} (paths: ${lockedPaths})`,
      );
      for (const entry of [...plan.planned, ...plan.lockedLeftOut]) {
        expect(text).toContain(entry.collection);
        expect(text).toContain(entry.schemaFiles[0]);
      }
      expect(text).toContain('--run --confirm-target=<hosts>/<database>');
      // The runtime image has no npm: the in-image form is printed too, with no `--`.
      const inImage = text
        .split('\n')
        .find((line) => line.includes('register-swc-runtime.cjs'));
      expect(inImage).toContain(
        'cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/count-mixed-object-id-collections.ts --run --confirm-target=<hosts>/<database>',
      );
      expect(inImage).not.toContain('npm');
      expect(inImage).not.toContain(' -- ');
      // The older count the founder uses for a locked collection reads the primary by default.
      expect(text).toContain('readPreference=secondaryPreferred');
      for (const verdict of [
        'ready',
        'backfill',
        'inspect',
        'incomplete',
        'not-found',
      ]) {
        expect(text).toMatch(new RegExp(`^  ${verdict}\\s+\\S`, 'm'));
      }
    });

    it('prints one line per result with its verdict and counts', () => {
      const result: MixedIdCollectionResult = {
        verdict: 'backfill',
        ...found(pathCount(3, 0, 40)),
        collection: 'x',
      };

      expect(formatMixedIdResultLine(result)).toBe(
        'backfill   x  estimatedDocuments=5  user_id: string=3 objectId=40 other=0',
      );
      expect(
        formatMixedIdResultLine({
          verdict: 'incomplete',
          ...found(pathCount('timeout', 0, 1)),
          collection: 'y',
        }),
      ).toBe(
        'incomplete y  estimatedDocuments=5  user_id: string=timeout objectId=1 other=0',
      );
      expect(
        formatMixedIdResultLine({
          verdict: 'not-found',
          collection: 'z',
          found: false,
        }),
      ).toBe('not-found  z  (no such collection in this database)');
    });

    it('shows each path of a collection on its own, so a document is never counted twice', () => {
      const result: MixedIdCollectionResult = {
        verdict: 'backfill',
        collection: 'm',
        found: true,
        total: 100,
        paths: [
          { ...pathCount(3, 0, 97), path: 'a_id' },
          { ...pathCount(3, 1, 96), path: 'b_id' },
        ],
      };

      expect(formatMixedIdResultLine(result)).toBe(
        'backfill   m  estimatedDocuments=100  a_id: string=3 objectId=97 other=0; b_id: string=3 objectId=96 other=1',
      );
    });

    it('summarises the verdicts, names the ready collections and says what to re-run', () => {
      const results: MixedIdCollectionResult[] = [
        { verdict: 'ready', ...found(pathCount(0)), collection: 'a' },
        { verdict: 'backfill', ...found(pathCount(2)), collection: 'b' },
        {
          verdict: 'incomplete',
          ...found(pathCount('timeout')),
          collection: 'c',
        },
        { verdict: 'inspect', ...found(pathCount(0, 3)), collection: 'd' },
        { verdict: 'not-found', collection: 'e', found: false },
      ];

      const text = formatMixedIdSummary(results, plan);

      expect(text).toContain(
        'ready=1 backfill=1 inspect=1 incomplete=1 not-found=1',
      );
      expect(text).toMatch(/^ready in this database: a$/m);
      expect(text).toContain('Count again just before the deploy');
      expect(text).toContain('--collection=c --max-time-ms=600000');
      expect(text).toContain('the other environment');
      expect(text).toContain('every filter that passes a path a string id');
    });

    it('builds the JSON report with the verdicts, the ready list and the locked list, and no rows', () => {
      const results: MixedIdCollectionResult[] = [
        { verdict: 'ready', ...found(pathCount(0)), collection: 'a' },
        { verdict: 'backfill', ...found(pathCount(2)), collection: 'b' },
        { verdict: 'inspect', ...found(pathCount(0, 1)), collection: 'c' },
        {
          verdict: 'incomplete',
          ...found(pathCount('timeout')),
          collection: 'd',
        },
        { verdict: 'not-found', collection: 'e', found: false },
      ];

      const report = buildMixedIdReport('h1/db', plan, results);

      expect(report.ready).toEqual(['a']);

      expect(report).toMatchObject({
        target: 'h1/db',
        mode: 'READ ONLY',
        planned: plan.planned.length,
        ready: ['a'],
        results,
      });
      expect(report.founderLockedLeftOut).toHaveLength(
        plan.lockedLeftOut.length,
      );
      expect(JSON.stringify(report)).not.toContain('"rows"');
    });
  });

  describe('runMixedIdCollectionsCli', () => {
    const URI =
      'mongodb://auditor:s3cretpw@db1.example.test:27017,db2.example.test:27017/gogocash?replicaSet=rs0';
    const TARGET = 'db1.example.test:27017,db2.example.test:27017/gogocash';

    function harness(options: FakeOptions = { names: ALL_COLLECTIONS }) {
      const out: string[] = [];
      const err: string[] = [];
      const close = jest.fn(async () => undefined);
      const fake = fakeDb(options);
      const connect = jest.fn(async (_uri: string) => ({
        db: fake.db,
        close,
      }));
      return {
        out,
        err,
        close,
        connect,
        fake,
        deps: {
          connect,
          out: (text: string) => out.push(text),
          err: (text: string) => err.push(text),
        },
      };
    }

    it('is a dry run by default: it never connects, even with MONGO_URI set and the right target', async () => {
      const cases: Array<[string[], Record<string, string>]> = [
        [[], { MONGO_URI: URI }],
        [[`--confirm-target=${TARGET}`], { MONGO_URI: URI }],
        [['--dry-run'], { MONGO_URI: URI }],
        // The plan needs no URI at all and never looks at one.
        [[], {}],
        [[], { MONGO_URI: 'not-a-uri' }],
        [[], { MONGO_URI: 'mongodb://auditor:s3cretpw@db1.example.test/db#x' }],
      ];
      for (const [argv, env] of cases) {
        const h = harness();

        const code = await runMixedIdCollectionsCli(argv, env, h.deps);

        expect(code).toBe(0);
        expect(h.connect).not.toHaveBeenCalled();
        expect(h.out.join('\n')).toContain('DRY RUN');
        expect(h.out.join('\n')).toContain('no database is contacted');
      }
    });

    it('refuses --run without MONGO_URI, without --confirm-target and with a wrong one, before it connects', async () => {
      const cases: Array<[string[], Record<string, string>, string]> = [
        [['--run'], {}, 'MONGO_URI is required'],
        [['--run'], { MONGO_URI: URI }, `--confirm-target=${TARGET}`],
        [
          ['--run', '--confirm-target=other.example.test/gogocash'],
          { MONGO_URI: URI },
          `Run with --confirm-target=${TARGET}`,
        ],
        [
          ['--run', `--confirm-target=${TARGET}`],
          { MONGO_URI: 'not-a-uri' },
          'cannot be described safely',
        ],
        [
          ['--run', '--confirm-target=db1.example.test/'],
          { MONGO_URI: 'mongodb://auditor:s3cretpw@db1.example.test/' },
          'must name its database',
        ],
      ];
      for (const [argv, env, message] of cases) {
        const h = harness();

        const code = await runMixedIdCollectionsCli(argv, env, h.deps);

        expect(code).toBe(2);
        expect(h.err.join('\n')).toContain(message);
        expect(h.connect).not.toHaveBeenCalled();
      }
    });

    it('refuses a MONGO_URI with a # fragment: the driver drops it, so the confirmed target would name a database it does not read', async () => {
      const h = harness();

      const code = await runMixedIdCollectionsCli(
        ['--run', '--confirm-target=db1.example.test/gogocash#preview'],
        {
          MONGO_URI:
            'mongodb://auditor:s3cretpw@db1.example.test/gogocash#preview',
        },
        h.deps,
      );

      expect(code).toBe(2);
      expect(h.err.join('\n')).toContain('fragment');
      expect(h.connect).not.toHaveBeenCalled();
    });

    it('prints the target to type back even when the user name equals the database or a host label', async () => {
      for (const user of ['gogocash', 'db1']) {
        const h = harness();

        const code = await runMixedIdCollectionsCli(
          ['--run', '--confirm-target=wrong/db'],
          {
            MONGO_URI: `mongodb://${user}:s3cretpw@db1.example.test:27017/gogocash`,
          },
          h.deps,
        );

        expect(code).toBe(2);
        expect(h.err.join('\n')).toContain(
          'Run with --confirm-target=db1.example.test:27017/gogocash.',
        );
        expect(h.err.join('\n')).not.toContain('s3cretpw');
        expect(h.connect).not.toHaveBeenCalled();
      }
    });

    it('redacts a credential that a usage error would echo', async () => {
      const h = harness();

      const code = await runMixedIdCollectionsCli(
        ['--run', `--confirm-target=${TARGET}`, `--collection=${URI}`],
        { MONGO_URI: URI },
        h.deps,
      );

      expect(code).toBe(2);
      const text = h.err.join('\n');
      expect(text).toContain('is not a listed collection');
      expect(text).not.toContain('s3cretpw');
      expect(text).not.toContain(URI);
    });

    it('refuses a write flag and a founder-locked collection before it connects', async () => {
      const locked = FOUNDER_LOCKED_MIXED_ID_COLLECTIONS[0];
      for (const [flag, message] of [
        ['--apply', 'Unknown flag --apply'],
        [`--collection=${locked}`, 'founder-locked'],
      ]) {
        const h = harness();

        const code = await runMixedIdCollectionsCli(
          ['--run', `--confirm-target=${TARGET}`, flag],
          { MONGO_URI: URI },
          h.deps,
        );

        expect(code).toBe(2);
        expect(h.err.join('\n')).toContain(message);
        expect(h.connect).not.toHaveBeenCalled();
      }
    });

    it('counts the planned collections on --run, prints the report as JSON on stdout and the progress on stderr, and closes', async () => {
      const plan = planMixedIdCollections(MIXED_OBJECT_ID_PATHS);
      const [a, b] = plan.planned;
      const h = harness({
        names: ALL_COLLECTIONS.filter((name) => name !== a.collection),
        counts: { [`${b.collection}.${b.paths[0]}.string`]: 9 },
      });

      const code = await runMixedIdCollectionsCli(
        ['--run', `--confirm-target=${TARGET}`],
        { MONGO_URI: URI },
        h.deps,
      );

      expect(code).toBe(0);
      expect(h.connect).toHaveBeenCalledTimes(1);
      expect(h.connect).toHaveBeenCalledWith(URI);
      expect(h.close).toHaveBeenCalledTimes(1);
      expect(h.out).toHaveLength(1);
      const report = JSON.parse(h.out[0]);
      expect(report.target).toBe(TARGET);
      expect(report.results).toHaveLength(plan.planned.length);
      expect(
        report.results.find(
          (r: { collection: string }) => r.collection === a.collection,
        ).verdict,
      ).toBe('not-found');
      expect(
        report.results.find(
          (r: { collection: string }) => r.collection === b.collection,
        ).verdict,
      ).toBe('backfill');
      expect(report.ready).not.toContain(a.collection);
      expect(report.ready).not.toContain(b.collection);
      expect(report.founderLockedLeftOut).toHaveLength(
        plan.lockedLeftOut.length,
      );
      const counted = report.results.map(
        (r: { collection: string }) => r.collection,
      );
      for (const locked of plan.lockedLeftOut) {
        expect(counted).not.toContain(locked.collection);
        expect(h.fake.touched).not.toContain(locked.collection);
      }
      const progress = h.err.join('\n');
      expect(progress).toContain('mode: READ ONLY');
      expect(progress).toContain(`backfill   ${b.collection}`);
      expect(progress).toContain('summary:');
    });

    it('counts only the collection named by --collection', async () => {
      const plan = planMixedIdCollections(MIXED_OBJECT_ID_PATHS);
      const target = plan.planned[3].collection;
      const h = harness();

      const code = await runMixedIdCollectionsCli(
        ['--run', `--confirm-target=${TARGET}`, `--collection=${target}`],
        { MONGO_URI: URI },
        h.deps,
      );

      expect(code).toBe(0);
      expect(h.fake.touched).toEqual([target]);
    });

    it('closes the connection and exits 1 when counting fails, after reporting the earlier collections', async () => {
      const plan = planMixedIdCollections(MIXED_OBJECT_ID_PATHS);
      const [a, b] = plan.planned;
      const h = harness({
        names: ALL_COLLECTIONS,
        counts: {
          [`${b.collection}.${b.paths[0]}.string`]: new Error('network down'),
        },
      });

      const code = await runMixedIdCollectionsCli(
        ['--run', `--confirm-target=${TARGET}`],
        { MONGO_URI: URI },
        h.deps,
      );

      expect(code).toBe(1);
      expect(h.close).toHaveBeenCalledTimes(1);
      expect(h.out).toHaveLength(0);
      expect(h.err.join('\n')).toContain(`ready      ${a.collection}`);
      expect(h.err.join('\n')).toContain('network down');
    });

    it('never prints the URI or its credentials, even when the driver error carries them', async () => {
      const h = harness();
      h.connect.mockRejectedValueOnce(new Error(`connect failed for ${URI}`));

      const code = await runMixedIdCollectionsCli(
        ['--run', `--confirm-target=${TARGET}`],
        { MONGO_URI: URI },
        h.deps,
      );

      expect(code).toBe(1);
      const everything = [...h.out, ...h.err].join('\n');
      expect(everything).not.toContain('s3cretpw');
      expect(everything).not.toContain(URI);
      expect(everything).toContain('<redacted>');
    });
  });

  describe('connectReadOnly', () => {
    const URI = 'mongodb://auditor:s3cretpw@db1.example.test/gogocash';

    afterEach(() => jest.restoreAllMocks());

    it('prefers a secondary and names itself in the server log', async () => {
      const close = jest.fn(async () => undefined);
      const asPromise = jest.fn(async () => ({ db: { marker: 'db' }, close }));
      const create = jest
        .spyOn(mongoose, 'createConnection')
        .mockReturnValue({ asPromise } as unknown as ReturnType<
          typeof mongoose.createConnection
        >);

      const handle = await connectReadOnly(URI);

      expect(create).toHaveBeenCalledWith(URI, {
        readPreference: 'secondaryPreferred',
        appName: 'count-mixed-object-id-collections',
      });
      expect(handle.db).toEqual({ marker: 'db' });
      await handle.close();
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('closes and refuses a connection that has no database handle', async () => {
      const close = jest.fn(async () => undefined);
      jest.spyOn(mongoose, 'createConnection').mockReturnValue({
        asPromise: async () => ({ db: undefined, close }),
      } as unknown as ReturnType<typeof mongoose.createConnection>);

      await expect(connectReadOnly(URI)).rejects.toThrow('no database handle');
      expect(close).toHaveBeenCalledTimes(1);
    });
  });
});
