import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { IMPACT_REFRESH_STORED_FILTER } from './impact-catalogue-refresh';
import {
  countImpactRefreshAdminRows,
  parseImpactRefreshAdminRowsArgs,
  type ImpactRefreshAdminRowsDb,
} from './impact-refresh-admin-rows';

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

/**
 * A fake database that only reads. `answer` returns each count from its
 * filter; every countDocuments call is recorded as [filter, options].
 */
function fakeDb(
  args: {
    names?: string[];
    answer?: (filter: Record<string, unknown>) => number | Error;
  } = {},
) {
  const calls: Array<[Record<string, unknown>, { maxTimeMS: number }]> = [];
  const touched: string[] = [];
  const db = readOnly(['listCollections', 'collection'], {
    listCollections: () => {
      touched.push('listCollections');
      return {
        toArray: async () =>
          (args.names ?? ['offers', 'users']).map((name) => ({ name })),
      };
    },
    collection: (name: string) => {
      touched.push(`collection:${name}`);
      return readOnly(['countDocuments'], {
        countDocuments: async (
          filter: Record<string, unknown>,
          options: { maxTimeMS: number },
        ) => {
          calls.push([filter, options]);
          const outcome = (args.answer ?? (() => 0))(filter);
          if (outcome instanceof Error) throw outcome;
          return outcome;
        },
      });
    },
  });
  return { db: db as unknown as ImpactRefreshAdminRowsDb, calls, touched };
}

const ADMIN_ATTACHED = {
  source: 'impact',
  sync_mode: { $ne: 'manual' },
  commission_tracking: 'impact',
};

describe('#3111 Impact refresh: hand-attached rows the seed set to managed', () => {
  it('counts with the filter the refresh reads its rows with', () => {
    expect(IMPACT_REFRESH_STORED_FILTER).toEqual({
      source: 'impact',
      sync_mode: { $ne: 'manual' },
    });
  });

  it('asks four bounded counts and reports counts only', async () => {
    const answers = new Map<string, number>([
      [JSON.stringify({ source: 'impact' }), 172],
      [JSON.stringify(IMPACT_REFRESH_STORED_FILTER), 165],
      [JSON.stringify(ADMIN_ATTACHED), 4],
      [
        JSON.stringify({
          ...ADMIN_ATTACHED,
          'commissions.0': { $exists: true },
        }),
        3,
      ],
    ]);
    const { db, calls } = fakeDb({
      answer: (filter) => answers.get(JSON.stringify(filter)) ?? -1,
    });

    const report = await countImpactRefreshAdminRows(db);

    expect(report).toEqual({
      collection: 'offers',
      found: true,
      impact: 172,
      refreshed: 165,
      admin_attached: 4,
      admin_attached_with_terms: 3,
    });
    expect(calls).toHaveLength(4);
    for (const [, options] of calls) {
      expect(options).toEqual({ maxTimeMS: 60000 });
    }
  });

  it('reports a database without offers as not found, never as zero', async () => {
    const { db, calls } = fakeDb({ names: ['users'] });

    await expect(countImpactRefreshAdminRows(db)).resolves.toEqual({
      collection: 'offers',
      found: false,
    });
    expect(calls).toHaveLength(0);
  });

  it('stops on a failed count', async () => {
    const { db } = fakeDb({ answer: () => new Error('not authorized') });

    await expect(countImpactRefreshAdminRows(db)).rejects.toThrow(
      'not authorized',
    );
  });

  it('touches nothing but the reads, and only the offers collection', async () => {
    const { db, touched } = fakeDb();

    await countImpactRefreshAdminRows(db);

    expect(new Set(touched)).toEqual(
      new Set(['listCollections', 'collection:offers']),
    );
  });

  describe('parseImpactRefreshAdminRowsArgs', () => {
    it('reads the confirm target', () => {
      expect(
        parseImpactRefreshAdminRowsArgs(['--confirm-target=h1,h2/gogocash']),
      ).toEqual({ confirmTarget: 'h1,h2/gogocash' });
      expect(parseImpactRefreshAdminRowsArgs([])).toEqual({
        confirmTarget: null,
      });
    });

    it.each(['--apply', '--dry-run', '--write', '--fix', '--json'])(
      'refuses %s, because it never writes',
      (flag) => {
        expect(() => parseImpactRefreshAdminRowsArgs([flag])).toThrow(
          /never writes/,
        );
      },
    );
  });
});

describe('audit:impact-refresh-admin-rows CLI', () => {
  const apiRoot = resolve(__dirname, '../..');
  const run = (argv: string[], mongoUri?: string) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DOTENV_CONFIG_PATH: resolve(apiRoot, '.env.does-not-exist'),
    };
    delete env.MONGO_URI;
    if (mongoUri) env.MONGO_URI = mongoUri;
    return spawnSync(
      process.execPath,
      [
        '-r',
        './scripts/register-swc-runtime.cjs',
        'scripts/count-impact-refresh-admin-rows.ts',
        ...argv,
      ],
      { cwd: apiRoot, env, encoding: 'utf8' },
    );
  };

  it('is a read-only command that runs through the swc require hook', () => {
    const packageJson = JSON.parse(
      readFileSync(resolve(apiRoot, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };

    expect(packageJson.scripts['audit:impact-refresh-admin-rows']).toBe(
      'node -r ./scripts/register-swc-runtime.cjs scripts/count-impact-refresh-admin-rows.ts',
    );
  });

  it('refuses --apply before it reads anything', () => {
    const result = run(['--apply']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('never writes');
    expect(result.stdout).not.toContain('READ ONLY');
  });

  it('refuses a URI passed as an argument without echoing its credentials', () => {
    const result = run(['mongodb://reader:secret@h1:27017/gogocash']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Unknown flag');
    expect(result.stderr).not.toContain('secret');
    expect(result.stdout).not.toContain('READ ONLY');
  });

  it('stops at a missing MONGO_URI, and at a target that is not confirmed, before connecting', () => {
    const missing = run(['--confirm-target=h1/gogocash']);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('MONGO_URI is required.');

    const unconfirmed = run(
      ['--confirm-target=h2/gogocash'],
      'mongodb://reader:secret@h1:27017/gogocash',
    );
    expect(unconfirmed.status).toBe(1);
    expect(unconfirmed.stderr).toContain(
      'Run with --confirm-target=h1:27017/gogocash.',
    );
    expect(unconfirmed.stderr).not.toContain('secret');
    expect(unconfirmed.stdout).not.toContain('READ ONLY');
  });

  it('stops at a MONGO_URI that names no database, before it connects', () => {
    // The confirm target is the URI's host with the database named "null", so
    // only the database check stands between this run and a connection.
    const result = run(
      ['--confirm-target=127.0.0.1:9/null'],
      'mongodb://reader:secret@127.0.0.1:9/?serverSelectionTimeoutMS=500',
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'MONGO_URI must name its database explicitly.',
    );
    expect(result.stdout).not.toContain('READ ONLY');
  });
});
