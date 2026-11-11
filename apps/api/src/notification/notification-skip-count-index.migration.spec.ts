import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  NOTIFICATION_SKIP_COUNT_COLLECTION,
  NotificationSkipCountSchema,
} from './schemas/notification-skip-count.schema';
import {
  NOTIFICATION_SKIP_COUNT_INDEX_KEY,
  NOTIFICATION_SKIP_COUNT_INDEX_NAME,
  migrateNotificationSkipCountIndex,
  notificationSkipCountIndexReady,
  type NotificationSkipCountIndexInfo,
} from './notification-skip-count-index.migration';

/**
 * #5813: the skip counter's unique key is built by a migration, never by a
 * deploy, and the counter writes nothing until it exists. Additive only: the
 * migration creates one index on a collection it owns and never drops or
 * rewrites anything.
 */

const COLLECTION = 'notification_skip_counts';
const NAME = 'notification_skip_count_unique_v1';
const KEY = { day: 1, event_key: 1, channel: 1, reason: 1 } as const;
const ID_INDEX: NotificationSkipCountIndexInfo = {
  name: '_id_',
  key: { _id: 1 },
};
const WANTED: NotificationSkipCountIndexInfo = {
  name: NAME,
  key: { ...KEY },
  unique: true,
};

/** An in-memory collection that behaves like the driver for these calls. */
function fakeDatabase(initial: NotificationSkipCountIndexInfo[] | 'missing') {
  let indexes: NotificationSkipCountIndexInfo[] | null =
    initial === 'missing' ? null : [...initial];
  const createIndex = jest.fn(
    (key: Record<string, 1 | -1>, options: { name: string; unique: true }) => {
      indexes = [...(indexes ?? [ID_INDEX]), { key, ...options }];
      return Promise.resolve(options.name);
    },
  );
  const collection = jest.fn((name: string) => {
    expect(name).toBe(COLLECTION);
    return {
      createIndex,
      indexes: () =>
        indexes === null
          ? Promise.reject(
              Object.assign(new Error('ns does not exist'), {
                code: 26,
                codeName: 'NamespaceNotFound',
              }),
            )
          : Promise.resolve(indexes),
    };
  });
  return { database: { collection }, createIndex };
}

describe('skip counter index (#5813)', () => {
  it('requires one unique index on day, message, channel and reason, in that order', () => {
    expect(NOTIFICATION_SKIP_COUNT_COLLECTION).toBe(COLLECTION);
    expect(NOTIFICATION_SKIP_COUNT_INDEX_NAME).toBe(NAME);
    expect(Object.entries(NOTIFICATION_SKIP_COUNT_INDEX_KEY)).toEqual(
      Object.entries(KEY),
    );
  });

  it('keeps the index off the schema and the collection off deploys: autoIndex and autoCreate are both off', () => {
    expect(NotificationSkipCountSchema.indexes()).toEqual([]);
    expect(NotificationSkipCountSchema.get('autoIndex')).toBe(false);
    expect(NotificationSkipCountSchema.get('autoCreate')).toBe(false);
  });

  it('dry run reports the index missing and writes nothing, even when the collection does not exist yet', async () => {
    for (const initial of ['missing', [ID_INDEX]] as const) {
      const { database, createIndex } = fakeDatabase(
        initial === 'missing' ? 'missing' : [...initial],
      );
      await expect(
        migrateNotificationSkipCountIndex(database, { apply: false }),
      ).resolves.toEqual({
        ready: false,
        indexes: [
          {
            action: 'missing',
            collection: COLLECTION,
            name: NAME,
            ready: false,
          },
        ],
      });
      expect(createIndex).not.toHaveBeenCalled();
    }
  });

  it('apply builds it unique under its name, reads it back, and a second run finds it ready', async () => {
    const { database, createIndex } = fakeDatabase('missing');
    const first = await migrateNotificationSkipCountIndex(database, {
      apply: true,
    });
    expect(first).toEqual({
      ready: true,
      indexes: [
        { action: 'created', collection: COLLECTION, name: NAME, ready: true },
      ],
    });
    expect(createIndex).toHaveBeenCalledTimes(1);
    expect(createIndex).toHaveBeenCalledWith(KEY, { name: NAME, unique: true });

    const second = await migrateNotificationSkipCountIndex(database, {
      apply: true,
    });
    expect(second.indexes[0].action).toBe('ready');
    expect(createIndex).toHaveBeenCalledTimes(1);
  });

  it('finds an existing unique index ready under any name', async () => {
    const { database, createIndex } = fakeDatabase([
      ID_INDEX,
      { name: 'my_own_name', key: { ...KEY }, unique: true },
    ]);
    const report = await migrateNotificationSkipCountIndex(database, {
      apply: true,
    });
    expect(report.indexes[0].action).toBe('ready');
    expect(createIndex).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the same name on other fields',
      { name: NAME, key: { day: 1 }, unique: true },
    ],
    [
      'the same fields, not unique (a plain index would let a repeat key in)',
      { name: 'plain', key: { ...KEY } },
    ],
    [
      'the same fields, partial',
      {
        name: 'partial',
        key: { ...KEY },
        unique: true,
        partialFilterExpression: { count: { $gt: 0 } },
      },
    ],
    [
      'the same fields, sparse',
      { name: 'sparse', key: { ...KEY }, unique: true, sparse: true },
    ],
  ] as Array<[string, NotificationSkipCountIndexInfo]>)(
    'reports %s as a conflict, builds nothing and is not ready',
    async (_name, existing) => {
      const { database, createIndex } = fakeDatabase([ID_INDEX, existing]);
      const report = await migrateNotificationSkipCountIndex(database, {
        apply: true,
      });
      expect(report).toEqual({
        ready: false,
        indexes: [
          {
            action: 'conflict',
            collection: COLLECTION,
            name: NAME,
            ready: false,
          },
        ],
      });
      expect(createIndex).not.toHaveBeenCalled();
    },
  );

  it('does not take the same fields in another order for the index, and builds the real one beside it', async () => {
    const reordered: NotificationSkipCountIndexInfo = {
      name: 'reordered',
      key: { event_key: 1, day: 1, channel: 1, reason: 1 },
      unique: true,
    };
    await expect(
      notificationSkipCountIndexReady({
        indexes: () => Promise.resolve([ID_INDEX, reordered]),
      }),
    ).resolves.toBe(false);
    const { database, createIndex } = fakeDatabase([ID_INDEX, reordered]);
    const dry = await migrateNotificationSkipCountIndex(database, {
      apply: false,
    });
    expect(dry.indexes[0].action).toBe('missing');
    const applied = await migrateNotificationSkipCountIndex(database, {
      apply: true,
    });
    expect(applied.indexes[0].action).toBe('created');
    expect(createIndex).toHaveBeenCalledTimes(1);
  });

  it('throws when the index it built cannot be read back', async () => {
    const database = {
      collection: () => ({
        createIndex: () => Promise.resolve(NAME),
        indexes: () => Promise.resolve([ID_INDEX]),
      }),
    };
    await expect(
      migrateNotificationSkipCountIndex(database, { apply: true }),
    ).rejects.toThrow(
      `Index ${NAME} on ${COLLECTION} could not be verified after creation.`,
    );
  });

  describe('notificationSkipCountIndexReady', () => {
    const listing = (indexes: NotificationSkipCountIndexInfo[]) => ({
      indexes: () => Promise.resolve(indexes),
    });

    it('is true with the unique index under any name', async () => {
      await expect(
        notificationSkipCountIndexReady(listing([ID_INDEX, WANTED])),
      ).resolves.toBe(true);
      await expect(
        notificationSkipCountIndexReady(
          listing([{ name: 'x', key: { ...KEY }, unique: true }]),
        ),
      ).resolves.toBe(true);
    });

    it('is false when it is missing, or is not exactly that unique index', async () => {
      await expect(
        notificationSkipCountIndexReady(listing([ID_INDEX])),
      ).resolves.toBe(false);
      for (const options of [
        { unique: false },
        { unique: undefined },
        { sparse: true },
        { hidden: true },
        { partialFilterExpression: { count: { $gt: 0 } } },
        { expireAfterSeconds: 3600 },
        { collation: { locale: 'en' } },
      ]) {
        await expect(
          notificationSkipCountIndexReady(
            listing([{ name: 'x', key: { ...KEY }, unique: true, ...options }]),
          ),
        ).resolves.toBe(false);
      }
    });

    it('accepts the simple collation, which is the default', async () => {
      await expect(
        notificationSkipCountIndexReady(
          listing([{ ...WANTED, collation: { locale: 'simple' } }]),
        ),
      ).resolves.toBe(true);
    });

    it('is false, not an error, when the collection does not exist yet', async () => {
      await expect(
        notificationSkipCountIndexReady({
          indexes: () =>
            Promise.reject(
              Object.assign(new Error('ns does not exist'), { code: 26 }),
            ),
        }),
      ).resolves.toBe(false);
    });

    it('lets any other error through, so a broken server is not read as "not set up"', async () => {
      const boom = Object.assign(new Error('socket closed'), { code: 6 });
      await expect(
        notificationSkipCountIndexReady({
          indexes: () => Promise.reject(boom),
        }),
      ).rejects.toBe(boom);
    });
  });
});

describe('npm run migrate:notification-skip-count-index (#5813)', () => {
  const apiRoot = resolve(__dirname, '../..');
  const scriptPath = 'scripts/migrate-notification-skip-count-index.ts';

  it('is wired in package.json, dry run first', () => {
    const scripts = (
      JSON.parse(readFileSync(resolve(apiRoot, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    expect(scripts['migrate:notification-skip-count-index']).toBe(
      `node -r ./scripts/register-swc-runtime.cjs ${scriptPath}`,
    );
    expect(existsSync(resolve(apiRoot, scriptPath))).toBe(true);
    const text = readFileSync(resolve(apiRoot, scriptPath), 'utf8');
    expect(text).toContain("process.argv.includes('--apply')");
    expect(text).toContain('migrateNotificationSkipCountIndex');
  });

  /**
   * The real script, run as a child process. Every refusal below is thrown
   * before the script connects, so nothing here touches a database (the host
   * is an address nothing listens on).
   */
  function run(args: string[], env: Record<string, string | undefined>) {
    const result = spawnSync(
      process.execPath,
      ['-r', './scripts/register-swc-runtime.cjs', scriptPath, ...args],
      {
        cwd: apiRoot,
        encoding: 'utf8',
        timeout: 60_000,
        env: { ...process.env, MONGO_URI: undefined, ...env },
      },
    );
    return {
      code: result.status,
      stderr: result.stderr,
      stdout: result.stdout,
    };
  }

  it('refuses to run without MONGO_URI', () => {
    const result = run([], {});
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('MONGO_URI is required.');
  });

  it('refuses --apply when MONGO_URI names no database', () => {
    const result = run(['--apply'], { MONGO_URI: 'mongodb://127.0.0.1:1' });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      'Apply requires MONGO_URI to include an explicit database name',
    );
  });

  it('refuses --apply without the exact --confirm-target, and says what to pass', () => {
    const env = { MONGO_URI: 'mongodb://user:secret@127.0.0.1:1/gogocash_x' };
    for (const args of [
      ['--apply'],
      ['--apply', '--confirm-target=127.0.0.1:1/other'],
      ['--apply', '--confirm-target=gogocash_x'],
    ]) {
      const result = run(args, env);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(
        'Apply requires --confirm-target=127.0.0.1:1/gogocash_x.',
      );
      // The credentials in the URI never reach the output.
      expect(result.stderr + result.stdout).not.toContain('secret');
    }
  });
});

/**
 * The review of #6111 (Medium): the skip counter's index check is a driver call
 * too, so it can carry the server-side time limit. The check passes the limit
 * on only when it is given one; the migration and the counts read list the
 * indexes with no argument, exactly as before.
 */
describe('notificationSkipCountIndexReady and a time limit (#6111 review)', () => {
  const listing = (
    indexes: NotificationSkipCountIndexInfo[] = [{ ...WANTED }],
  ) => {
    const list = jest.fn().mockResolvedValue(indexes);
    return { collection: { indexes: list }, list };
  };

  it('lists the indexes with that limit, so a slow server ends the call instead of holding a connection', async () => {
    const { collection, list } = listing();
    await expect(
      notificationSkipCountIndexReady(collection, { maxTimeMS: 250 }),
    ).resolves.toBe(true);
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith({ maxTimeMS: 250 });
  });

  it('lists them with no argument at all when it is given none', async () => {
    const { collection, list } = listing();
    await expect(notificationSkipCountIndexReady(collection)).resolves.toBe(
      true,
    );
    expect(list).toHaveBeenCalledWith();
  });

  it('reads a collection that does not exist as having no index, limit or not', async () => {
    const missing = {
      indexes: jest
        .fn()
        .mockRejectedValue(Object.assign(new Error('ns'), { code: 26 })),
    };
    await expect(
      notificationSkipCountIndexReady(missing, { maxTimeMS: 250 }),
    ).resolves.toBe(false);
  });

  it('lets the server refusing the call for taking too long through: a timeout is not "not set up"', async () => {
    const timeout = Object.assign(new Error('operation exceeded time limit'), {
      code: 50,
    });
    const slow = { indexes: jest.fn().mockRejectedValue(timeout) };
    await expect(
      notificationSkipCountIndexReady(slow, { maxTimeMS: 250 }),
    ).rejects.toBe(timeout);
  });

  it('leaves the migration itself alone: it never passes a limit', async () => {
    const list = jest.fn().mockResolvedValue([]);
    const database = {
      collection: () => ({
        createIndex: () => Promise.resolve(NAME),
        indexes: list,
      }),
    };
    await migrateNotificationSkipCountIndex(database, { apply: false });
    expect(list).toHaveBeenCalledWith();
  });
});
