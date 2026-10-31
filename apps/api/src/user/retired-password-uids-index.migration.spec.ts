import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { oldPasswordLoginsOf } from 'src/auth/retired-password-login';
import { UserSchema } from './schemas/user.schema';
import {
  RETIRED_PASSWORD_UIDS_INDEX,
  isRetiredPasswordUidsIndexReady,
  migrateRetiredPasswordUidsIndex,
  retiredPasswordUidFilter,
  retiredPasswordUidsIndexActivation,
  retiredPasswordUidsIndexMatches,
  type RetiredPasswordUidsIndexInfo,
  type RetiredPasswordUidsIndexReport,
} from './retired-password-uids-index.migration';

const NAME = 'user_retired_password_uids_v1';
const PROBE_FILTER = {
  retired_password_uids: { $eq: '#4430-index-probe', $type: 'string' },
};

/**
 * An in-memory users collection that behaves like the driver for these
 * calls. `probe` makes the hinted registration lookup fail, as a server that
 * refuses the hint would.
 */
function fakeDatabase(
  initial: RetiredPasswordUidsIndexInfo[] | 'missing' = 'missing',
  probe: Error | null = null,
) {
  let indexes: RetiredPasswordUidsIndexInfo[] | null =
    initial === 'missing' ? null : [...initial];
  const createIndex = jest.fn(
    (key: Record<string, 1 | -1>, options: Record<string, unknown>) => {
      indexes = [...(indexes ?? [{ name: '_id_', key: { _id: 1 } }])];
      indexes.push({ key, ...options } as RetiredPasswordUidsIndexInfo);
      return Promise.resolve(options.name);
    },
  );
  const findOne = jest.fn(() =>
    probe ? Promise.reject(probe) : Promise.resolve(null),
  );
  const collection = jest.fn(() => ({
    createIndex,
    findOne,
    indexes: () =>
      indexes === null
        ? Promise.reject(
            Object.assign(new Error('ns does not exist'), {
              code: 26,
              codeName: 'NamespaceNotFound',
            }),
          )
        : Promise.resolve(indexes),
  }));
  return { database: { collection }, collection, createIndex, findOne };
}

const exact = (): RetiredPasswordUidsIndexInfo => ({
  name: NAME,
  key: { retired_password_uids: 1 },
  partialFilterExpression: { retired_password_uids: { $type: 'string' } },
});

const idOnly = (): RetiredPasswordUidsIndexInfo => ({
  name: '_id_',
  key: { _id: 1 },
});

const report = (action: string, ready: boolean, applied: boolean) => ({
  applied,
  ready,
  index: { action, collection: 'users', name: NAME, ready },
});

describe('retired password uids index (#4430)', () => {
  it('is a multikey read index on retired_password_uids, partial on $type string, and not unique', () => {
    expect(RETIRED_PASSWORD_UIDS_INDEX).toEqual({
      collection: 'users',
      name: NAME,
      key: { retired_password_uids: 1 },
      partialFilterExpression: { retired_password_uids: { $type: 'string' } },
    });
  });

  it('keeps the index out of the auto-indexed User schema, so a deploy never builds it', () => {
    expect(
      UserSchema.indexes().some(
        ([key, options]) =>
          'retired_password_uids' in key || options?.name === NAME,
      ),
    ).toBe(false);
  });

  // MongoDB uses a partial index only for a query that contains its filter.
  it("builds the registration filter as $eq with the index filter's $type, so the planner can use the index", () => {
    const filter = retiredPasswordUidFilter('uid-x');

    expect(filter).toEqual({
      retired_password_uids: { $eq: 'uid-x', $type: 'string' },
    });
    expect(filter.retired_password_uids.$type).toBe(
      RETIRED_PASSWORD_UIDS_INDEX.partialFilterExpression.retired_password_uids
        .$type,
    );
  });

  // Both writers store what `oldPasswordLoginsOf` retires, so the partial
  // filter must keep each such value.
  it('keeps every row the writers make: each retired login is a non-empty string', () => {
    const { retire } = oldPasswordLoginsOf(
      {
        id_firebase: ' pw-1 ',
        id_google: 'pw-1',
        id_password: 'pw-1',
        provider: 'password',
      },
      'pw-new',
    );

    expect(retire).toEqual(['pw-1']);
  });

  it.each([
    ['true', true],
    [undefined, false],
    ['false', false],
    ['TRUE', false],
    ['1', false],
    [' true', false],
    ['true ', false],
  ])(
    'reads RETIRED_PASSWORD_UIDS_INDEX_READY=%p as %p: only exact true turns the check on',
    (value, ready) => {
      const env: NodeJS.ProcessEnv =
        value === undefined ? {} : { RETIRED_PASSWORD_UIDS_INDEX_READY: value };

      expect(isRetiredPasswordUidsIndexReady(env)).toBe(ready);
    },
  );

  it('accepts only the exact index the registration lookup hints by name', () => {
    expect(retiredPasswordUidsIndexMatches(exact())).toBe(true);
    expect(
      retiredPasswordUidsIndexMatches({
        ...exact(),
        collation: { locale: 'simple' },
      }),
    ).toBe(true);
    for (const variant of [
      { ...exact(), name: 'retired_password_uids_1' },
      { ...exact(), unique: true },
      { ...exact(), sparse: true },
      { ...exact(), hidden: true },
      { ...exact(), expireAfterSeconds: 30 },
      { ...exact(), collation: { locale: 'th' } },
      { ...exact(), partialFilterExpression: undefined },
      {
        ...exact(),
        partialFilterExpression: { retired_password_uids: { $exists: true } },
      },
      { ...exact(), key: { retired_password_uids: 1, _id: 1 } },
    ]) {
      expect(retiredPasswordUidsIndexMatches(variant)).toBe(false);
    }
  });

  it('dry run reports the index missing and writes nothing', async () => {
    const { database, collection, createIndex, findOne } = fakeDatabase([
      idOnly(),
    ]);

    await expect(
      migrateRetiredPasswordUidsIndex(database, { apply: false }),
    ).resolves.toEqual(report('missing', false, false));
    expect(collection).toHaveBeenCalledWith('users');
    expect(createIndex).not.toHaveBeenCalled();
    expect(findOne).not.toHaveBeenCalled();
  });

  it('dry run on a database without users reports missing instead of throwing', async () => {
    const { database } = fakeDatabase('missing');

    await expect(
      migrateRetiredPasswordUidsIndex(database, { apply: false }),
    ).resolves.toEqual(report('missing', false, false));
  });

  it('apply creates it with its exact options, reads it back, and runs the registration lookup on it once', async () => {
    const { database, createIndex, findOne } = fakeDatabase([idOnly()]);

    await expect(
      migrateRetiredPasswordUidsIndex(database, { apply: true }),
    ).resolves.toEqual(report('created', true, true));
    expect(createIndex).toHaveBeenCalledWith(
      { retired_password_uids: 1 },
      {
        name: NAME,
        partialFilterExpression: { retired_password_uids: { $type: 'string' } },
      },
    );
    expect(findOne).toHaveBeenCalledTimes(1);
    expect(findOne).toHaveBeenCalledWith(PROBE_FILTER, {
      hint: NAME,
      projection: { _id: 1 },
    });
  });

  it('is idempotent: a second run finds it ready, creates nothing, and still runs the lookup', async () => {
    const { database, createIndex, findOne } = fakeDatabase([
      idOnly(),
      exact(),
    ]);

    await expect(
      migrateRetiredPasswordUidsIndex(database, { apply: true }),
    ).resolves.toEqual(report('ready', true, true));
    expect(createIndex).not.toHaveBeenCalled();
    expect(findOne).toHaveBeenCalledWith(PROBE_FILTER, {
      hint: NAME,
      projection: { _id: 1 },
    });
  });

  it('given the index exists but the server refuses the hinted lookup > then it is unusable, never ready', async () => {
    const refused = Object.assign(
      new Error('hint provided does not correspond to an existing index'),
      { code: 2 },
    );
    const present = fakeDatabase([idOnly(), exact()], refused);
    const fresh = fakeDatabase([idOnly()], refused);

    await expect(
      migrateRetiredPasswordUidsIndex(present.database, { apply: false }),
    ).resolves.toEqual(report('unusable', false, false));
    await expect(
      migrateRetiredPasswordUidsIndex(fresh.database, { apply: true }),
    ).resolves.toEqual(report('unusable', false, true));
  });

  it('reports a same-name or same-key index with other options as a conflict and never replaces it', async () => {
    for (const other of [
      { name: NAME, key: { retired_password_uids: 1 } },
      { ...exact(), name: 'retired_password_uids_1' },
      { ...exact(), unique: true },
    ]) {
      for (const apply of [false, true]) {
        const { database, createIndex, findOne } = fakeDatabase([
          idOnly(),
          other,
        ]);

        await expect(
          migrateRetiredPasswordUidsIndex(database, { apply }),
        ).resolves.toEqual(report('conflict', false, apply));
        expect(createIndex).not.toHaveBeenCalled();
        expect(findOne).not.toHaveBeenCalled();
      }
    }
  });

  it('propagates an unexpected read error instead of reporting ready', async () => {
    const database = {
      collection: () => ({
        createIndex: jest.fn(),
        findOne: jest.fn(),
        indexes: () => Promise.reject(new Error('not authorized')),
      }),
    };

    await expect(
      migrateRetiredPasswordUidsIndex(database, { apply: true }),
    ).rejects.toThrow('not authorized');
  });

  it('throws when the created index cannot be read back', async () => {
    const database = {
      collection: () => ({
        createIndex: jest.fn(() => Promise.resolve(NAME)),
        findOne: jest.fn(),
        indexes: () => Promise.resolve([idOnly()]),
      }),
    };

    await expect(
      migrateRetiredPasswordUidsIndex(database, { apply: true }),
    ).rejects.toThrow(
      `Index ${NAME} on users could not be verified after creation.`,
    );
  });
});

describe('migrate:retired-password-uids-index CLI', () => {
  const apiRoot = resolve(__dirname, '../..');
  const scriptPath = resolve(
    apiRoot,
    'scripts/migrate-retired-password-uids-index.ts',
  );
  // Port 9 has no server here, and the short selection timeout keeps a run that
  // wrongly gets past a refusal from waiting for one.
  const WRITER_URI =
    'mongodb://writer:secret@127.0.0.1:9/gogocash?serverSelectionTimeoutMS=500';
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
        'scripts/migrate-retired-password-uids-index.ts',
        ...argv,
      ],
      { cwd: apiRoot, env, encoding: 'utf8', timeout: 20_000 },
    );
  };

  it('is a dry-run-default command that runs through the swc require hook', () => {
    const packageJson = JSON.parse(
      readFileSync(resolve(apiRoot, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };

    expect(packageJson.scripts['migrate:retired-password-uids-index']).toBe(
      'node -r ./scripts/register-swc-runtime.cjs scripts/migrate-retired-password-uids-index.ts',
    );
    expect(existsSync(scriptPath)).toBe(true);
  });

  it.each([
    ['no --confirm-target', ['--apply']],
    [
      'a --confirm-target naming another target',
      ['--apply', '--confirm-target=127.0.0.1:9/other'],
    ],
  ])(
    'refuses to apply with %s before it connects, and never echoes the URI',
    (_case, argv) => {
      const result = run(argv, WRITER_URI);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        'Apply requires --confirm-target=127.0.0.1:9/gogocash.',
      );
      expect(result.stdout).not.toContain('"activation"');
      expect(`${result.stdout}${result.stderr}`).not.toContain('secret');
    },
  );

  it('refuses to apply when MONGO_URI names no database, before it connects', () => {
    const result = run(
      ['--apply', '--confirm-target=127.0.0.1:9/test'],
      'mongodb://writer:secret@127.0.0.1:9/?serverSelectionTimeoutMS=500',
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('explicit database name');
    expect(`${result.stdout}${result.stderr}`).not.toContain('secret');
  });

  // The exit rule: 1 unless the index is ready, or missing on a dry run.
  it.each([
    ['missing', false, 0],
    ['ready', true, 0],
    ['created', true, 0],
    ['conflict', false, 1],
    ['unusable', false, 1],
  ])(
    'given the index is %s, ready %p > then the exit code is %p, and the receipt names the flag',
    (action, ready, exitCode) => {
      const receipt = retiredPasswordUidsIndexActivation(
        report(action, ready, false) as RetiredPasswordUidsIndexReport,
        'h1/gogocash',
      );

      expect(receipt.exitCode).toBe(exitCode);
      expect(receipt.readiness_flag).toBe('RETIRED_PASSWORD_UIDS_INDEX_READY');
      expect(receipt.instruction).toBe(
        ready
          ? 'Index verified in h1/gogocash. Set RETIRED_PASSWORD_UIDS_INDEX_READY=true on gogocash-api for this target only.'
          : 'Not ready: do not set RETIRED_PASSWORD_UIDS_INDEX_READY.',
      );
    },
  );

  it('loads under its runtime and stops at the missing MONGO_URI', () => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DOTENV_CONFIG_PATH: resolve(apiRoot, '.env.does-not-exist'),
    };
    delete env.MONGO_URI;

    const result = spawnSync(
      process.execPath,
      [
        '-r',
        './scripts/register-swc-runtime.cjs',
        'scripts/migrate-retired-password-uids-index.ts',
      ],
      { cwd: apiRoot, env, encoding: 'utf8' },
    );

    expect(result.stderr).not.toContain('Cannot find module');
    expect(result.stderr).toContain('MONGO_URI is required.');
    expect(result.status).toBe(1);
  });
});
