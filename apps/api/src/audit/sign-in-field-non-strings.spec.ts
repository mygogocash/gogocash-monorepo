import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { CONTACT_SAVE_READ_FIELDS } from 'src/withdraw/user-contact-otp.service';
import {
  SIGN_IN_FIELDS,
  countSignInFieldNonStrings,
  parseSignInFieldCountArgs,
  type SignInFieldCountDb,
} from './sign-in-field-non-strings';

const TIME_LIMIT = Object.assign(new Error('time limit'), {
  code: 50,
  codeName: 'MaxTimeMSExpired',
});

/** The filter this audit must send for one field (see the module header). */
const branches = (field: string) => [
  { [field]: { $exists: true, $not: { $type: ['string', 'null'] } } },
  { [field]: { $type: 'array' } },
];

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
          (args.names ?? ['users', 'withdraws']).map((name) => ({ name })),
      };
    },
    collection: (name: string) => {
      touched.push(`collection:${name}`);
      return readOnly(['estimatedDocumentCount', 'countDocuments'], {
        estimatedDocumentCount: async () => 812,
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
  return { db: db as unknown as SignInFieldCountDb, calls, touched };
}

/** The field a one-field filter is about, or `any` for the all-fields count. */
const fieldOf = (filter: Record<string, unknown>) => {
  const or = filter.$or as Array<Record<string, unknown>>;
  return or.length === 2 ? Object.keys(or[0])[0] : 'any';
};

describe('#4430 sign-in field non-string counts', () => {
  it('counts exactly the fields the admin contact save compares', () => {
    expect([...SIGN_IN_FIELDS]).toEqual([...CONTACT_SAVE_READ_FIELDS]);
  });

  it('asks one bounded count per field, then one for members with any such field, and reports counts only', async () => {
    const counts: Record<string, number> = { mobile: 2, id_line: 1, any: 3 };
    const { db, calls } = fakeDb({
      answer: (filter) => counts[fieldOf(filter)] ?? 0,
    });

    const report = await countSignInFieldNonStrings(db, { maxTimeMS: 60000 });

    expect(calls).toEqual([
      ...SIGN_IN_FIELDS.map((field) => [
        { $or: branches(field) },
        { maxTimeMS: 60000 },
      ]),
      [
        { $or: SIGN_IN_FIELDS.flatMap((field) => branches(field)) },
        { maxTimeMS: 60000 },
      ],
    ]);
    expect(report).toEqual({
      collection: 'users',
      found: true,
      total: 812,
      fields: SIGN_IN_FIELDS.map((field) => ({
        field,
        nonString: counts[field] ?? 0,
      })),
      membersWithAnyNonString: 3,
      timeouts: 0,
    });
  });

  it('reports a database without users as not found, never as zero', async () => {
    const { db, calls } = fakeDb({ names: ['withdraws'] });

    await expect(
      countSignInFieldNonStrings(db, { maxTimeMS: 60000 }),
    ).resolves.toEqual({ collection: 'users', found: false });
    expect(calls).toEqual([]);
  });

  it('reports a count that hits its time limit as timeout and goes on', async () => {
    const { db } = fakeDb({
      answer: (filter) => (fieldOf(filter) === 'email' ? TIME_LIMIT : 0),
    });

    const report = await countSignInFieldNonStrings(db, { maxTimeMS: 60000 });

    expect(report).toMatchObject({ found: true, timeouts: 1 });
    expect(report.found && report.fields[0]).toEqual({
      field: 'email',
      nonString: 'timeout',
    });
    expect(report.found && report.fields[1]).toEqual({
      field: 'mobile',
      nonString: 0,
    });
  });

  it('stops on any other error', async () => {
    const { db } = fakeDb({ answer: () => new Error('not authorized') });

    await expect(
      countSignInFieldNonStrings(db, { maxTimeMS: 60000 }),
    ).rejects.toThrow('not authorized');
  });

  it('touches nothing but the reads, and only the users collection', async () => {
    const { db, touched } = fakeDb();

    await countSignInFieldNonStrings(db, { maxTimeMS: 60000 });

    expect(new Set(touched)).toEqual(
      new Set(['listCollections', 'collection:users']),
    );
  });

  describe('parseSignInFieldCountArgs', () => {
    it('reads the confirm target and defaults the time limit', () => {
      expect(
        parseSignInFieldCountArgs(['--confirm-target=h1,h2/gogocash']),
      ).toEqual({ confirmTarget: 'h1,h2/gogocash', maxTimeMS: 60000 });
    });

    it('reads the time limit', () => {
      expect(
        parseSignInFieldCountArgs([
          '--confirm-target=x/y',
          '--max-time-ms=600000',
        ]),
      ).toEqual({ confirmTarget: 'x/y', maxTimeMS: 600000 });
    });

    it.each(['--apply', '--dry-run', '--write', '--fix', '--collection=users'])(
      'refuses %s, because it never writes',
      (flag) => {
        expect(() => parseSignInFieldCountArgs([flag])).toThrow(/never writes/);
      },
    );

    it('refuses a time limit out of range or not a whole number', () => {
      for (const flag of [
        '--max-time-ms=10',
        '--max-time-ms=abc',
        '--max-time-ms=3600001',
      ]) {
        expect(() => parseSignInFieldCountArgs([flag])).toThrow(/max-time-ms/);
      }
    });
  });
});

describe('audit:sign-in-field-non-strings CLI', () => {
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
        'scripts/count-sign-in-field-non-strings.ts',
        ...argv,
      ],
      { cwd: apiRoot, env, encoding: 'utf8' },
    );
  };

  it('is a read-only command that runs through the swc require hook', () => {
    const packageJson = JSON.parse(
      readFileSync(resolve(apiRoot, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };

    expect(packageJson.scripts['audit:sign-in-field-non-strings']).toBe(
      'node -r ./scripts/register-swc-runtime.cjs scripts/count-sign-in-field-non-strings.ts',
    );
  });

  it('refuses --apply before it reads anything', () => {
    const result = run(['--apply']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('never writes');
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
