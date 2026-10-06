import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Types } from 'mongoose';

import {
  MULTIKEY_PROBE_MAX_TIME_MS,
  PG_TRAIT_LABELS,
  buildMongoIndexBaseline,
  describeMongoTarget,
  formatBaselineSummary,
  normalizeIndexSpec,
  parseBaselineArgs,
  redactConnectionSecrets,
  type MongoIndexBaseline,
  type ReadOnlyBaselineDb,
} from '../../scripts/export-mongo-index-baseline';

/**
 * The Mongo index baseline is the source for generating Postgres DDL and for
 * the CI parity diff during the Neon migration. These specs pin three things:
 * the output is deterministic, it is read-only by construction, and it never
 * carries credentials or document values.
 */

const API_ROOT = path.resolve(__dirname, '../..');
const SCRIPT = 'scripts/export-mongo-index-baseline.ts';

type FakeCollection = {
  name: string;
  type?: string;
  count?: number;
  indexes?: Record<string, unknown>[];
  /** Paths where some document holds an array: the multikey probe hits. */
  arrays?: string[];
  /** Paths whose multikey probe exceeds maxTimeMS. */
  timeouts?: string[];
  /** Paths whose multikey probe fails with a non-timeout error. */
  failures?: string[];
};

/**
 * What a probe hit returns. The fake deliberately returns more than the
 * `{ _id: 1 }` projection allows, so a leak of any document value would show.
 */
const PROBE_HIT_ID = '66f0c0ffee0ddba11c0ffee1';
const PROBE_HIT_EMAIL = 'probe-leak@example.com';

/**
 * In-memory stand-in for a mongo Db. It exposes ONLY the read methods the
 * baseline is allowed to call; anything else is undefined, so a write call
 * would throw a TypeError instead of silently passing.
 */
function fakeDb(databaseName: string, collections: FakeCollection[]) {
  const calls: string[] = [];
  const db: ReadOnlyBaselineDb = {
    databaseName,
    listCollections: (filter, options) => {
      calls.push(`listCollections ${JSON.stringify([filter, options])}`);
      return {
        toArray: async () =>
          collections.map(({ name, type }) =>
            type === undefined ? { name } : { name, type },
          ),
      };
    },
    collection: (name: string) => {
      const found = collections.find((c) => c.name === name);
      if (!found) {
        throw new Error(`unexpected collection ${name}`);
      }
      return {
        estimatedDocumentCount: async () => {
          calls.push(`estimatedDocumentCount ${name}`);
          return found.count ?? 0;
        },
        listIndexes: () => {
          calls.push(`listIndexes ${name}`);
          return { toArray: async () => found.indexes ?? [] };
        },
        findOne: async (filter, options) => {
          calls.push(`findOne ${name} ${JSON.stringify([filter, options])}`);
          const [probed] = Object.keys(filter);
          if (found.timeouts?.includes(probed)) {
            throw Object.assign(new Error('operation exceeded time limit'), {
              code: 50,
              codeName: 'MaxTimeMSExpired',
            });
          }
          if (found.failures?.includes(probed)) {
            throw Object.assign(
              new Error('not authorized on test to execute find'),
              { code: 13, codeName: 'Unauthorized' },
            );
          }
          return found.arrays?.includes(probed)
            ? {
                _id: new Types.ObjectId(PROBE_HIT_ID),
                email: PROBE_HIT_EMAIL,
              }
            : null;
        },
      };
    },
  };
  return { db, calls };
}

/** The exact probe call the baseline is allowed to make for one path. */
function probeCall(collection: string, field: string): string {
  return `findOne ${collection} ${JSON.stringify([
    { [field]: { $type: 'array' } },
    { projection: { _id: 1 }, maxTimeMS: MULTIKEY_PROBE_MAX_TIME_MS },
  ])}`;
}

/** The parity-compared shape: everything except the volatile `meta`. */
function parityJson(value: unknown): string {
  return JSON.stringify(value, (key, inner: unknown) =>
    key === 'meta' ? undefined : inner,
  );
}

/** Records every property touched on the db and collection handles. */
function spyingDb(inner: ReadOnlyBaselineDb) {
  const touched = new Set<string>();
  const wrap = <T extends object>(target: T, label: string): T =>
    new Proxy(target, {
      get(obj, prop, receiver) {
        touched.add(`${label}.${String(prop)}`);
        const value = Reflect.get(obj, prop, receiver);
        if (label === 'db' && prop === 'collection') {
          return (name: string) =>
            wrap((value as (n: string) => object).call(obj, name), 'coll');
        }
        return value;
      },
    });
  return { db: wrap(inner, 'db'), touched };
}

const ID_INDEX = { v: 2, key: { _id: 1 }, name: '_id_' };

describe('parseBaselineArgs', () => {
  it('defaults to the human-readable summary with the multikey probe on', () => {
    expect(parseBaselineArgs([])).toEqual({
      json: false,
      help: false,
      multikeyProbe: true,
    });
  });

  it('accepts --json and --help', () => {
    expect(parseBaselineArgs(['--json'])).toEqual({
      json: true,
      help: false,
      multikeyProbe: true,
    });
    expect(parseBaselineArgs(['--help'])).toEqual({
      json: false,
      help: true,
      multikeyProbe: true,
    });
  });

  it('accepts --no-multikey-probe to skip the array probes', () => {
    expect(parseBaselineArgs(['--json', '--no-multikey-probe'])).toEqual({
      json: true,
      help: false,
      multikeyProbe: false,
    });
  });

  it('rejects unknown flags so nobody mistakes this for a write tool', () => {
    expect(() => parseBaselineArgs(['--apply'])).toThrow(
      /Unknown argument: --apply\. Supported: --json, --no-multikey-probe, --help\./,
    );
  });

  it('never echoes an argument that looks like a connection string', () => {
    let message = '';
    try {
      parseBaselineArgs(['mongodb://opsuser:s3cr3tpw@h/test']);
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('Unknown argument');
    expect(message).not.toMatch(/opsuser|s3cr3tpw/);
  });
});

describe('describeMongoTarget', () => {
  it('keeps only host and database from an SRV URI', () => {
    const uri =
      'mongodb+srv://opsuser:s3cr3tpw@cluster0.abcd.mongodb.net/test?retryWrites=true&w=majority';
    const target = describeMongoTarget(uri);

    expect(target).toEqual({
      host: 'cluster0.abcd.mongodb.net',
      database: 'test',
    });
    expect(JSON.stringify(target)).not.toMatch(/opsuser|s3cr3tpw|retryWrites/);
  });

  it('keeps host:port and reads the database name from the path', () => {
    expect(
      describeMongoTarget(
        'mongodb://mongo:pw@mongodb.railway.internal:27017/gogocash?authSource=admin',
      ),
    ).toEqual({ host: 'mongodb.railway.internal:27017', database: 'gogocash' });
  });

  it('lists every replica-set seed host', () => {
    expect(
      describeMongoTarget('mongodb://a:b@h1:27017,h2:27017/app?replicaSet=rs0'),
    ).toEqual({ host: 'h1:27017,h2:27017', database: 'app' });
  });

  it('reports a null database when the URI has none (driver default applies)', () => {
    expect(describeMongoTarget('mongodb://localhost:27017')).toEqual({
      host: 'localhost:27017',
      database: null,
    });
    expect(
      describeMongoTarget('mongodb://localhost:27017/?replicaSet=rs0'),
    ).toEqual({ host: 'localhost:27017', database: null });
  });

  it('decodes a percent-encoded database name', () => {
    expect(describeMongoTarget('mongodb://h/my%2Ddb').database).toBe('my-db');
  });

  it('keeps the host after the last @ when a password has a raw @', () => {
    const target = describeMongoTarget('mongodb://u:p@ss@h:27017/db');

    expect(target).toEqual({ host: 'h:27017', database: 'db' });
    expect(JSON.stringify(target)).not.toContain('p@ss');
  });

  it.each([
    ['a raw slash in the password', 'mongodb://u:pa/ss@host:1/db'],
    ['a raw slash in a numeric password', 'mongodb://admin:12345/x@h/db'],
  ])('reports <unparseable> instead of guessing with %s', (_, uri) => {
    // Exact equality is the leak proof: nothing from the input survives.
    expect(describeMongoTarget(uri)).toEqual({
      host: '<unparseable>',
      database: null,
    });
  });

  it('refuses to echo anything from an unparseable value', () => {
    const target = describeMongoTarget('not a uri hunter2');

    expect(target).toEqual({ host: '<unparseable>', database: null });
    expect(JSON.stringify(target)).not.toContain('hunter2');
  });
});

describe('redactConnectionSecrets', () => {
  it('removes the full URI, the password and the user from error text', () => {
    const uri = 'mongodb://opsuser:p%40ssw0rd@h:27017/test';
    const message = `failed ${uri}; auth opsuser:p@ssw0rd; raw p%40ssw0rd`;
    const redacted = redactConnectionSecrets(message, uri);

    expect(redacted).not.toMatch(/opsuser|p@ssw0rd|p%40ssw0rd/);
    expect(redacted).toContain('<redacted>');
  });

  it('is a no-op when the URI carries no credentials', () => {
    expect(
      redactConnectionSecrets('connect ECONNREFUSED h:1', 'mongodb://h:1/test'),
    ).toBe('connect ECONNREFUSED h:1');
  });
});

describe('normalizeIndexSpec', () => {
  it('normalizes the _id_ index to the full stable shape with no traits', () => {
    const index = normalizeIndexSpec(ID_INDEX);

    expect(index).toEqual({
      name: '_id_',
      key: [['_id', 1]],
      unique: false,
      sparse: false,
      partialFilterExpression: null,
      expireAfterSeconds: null,
      collation: null,
      hidden: false,
      otherOptions: {},
      uniqueNulls: null,
      // _id can never hold an array, so it is never probed and never unknown.
      multikey: false,
      multikeyFields: [],
      multikeyUnknownFields: [],
      pgTraits: [],
      meta: { v: 2, collationVersion: null },
    });
    expect(Object.keys(index)).toEqual([
      'name',
      'key',
      'unique',
      'sparse',
      'partialFilterExpression',
      'expireAfterSeconds',
      'collation',
      'hidden',
      'otherOptions',
      'uniqueNulls',
      'multikey',
      'multikeyFields',
      'multikeyUnknownFields',
      'pgTraits',
      'meta',
    ]);
  });

  it('moves the volatile index and collation versions into meta, out of the parity shape', () => {
    const older = normalizeIndexSpec({
      v: 1,
      name: 'username_1',
      key: { username: 1 },
      collation: { locale: 'en', strength: 2, version: '57.1' },
    });
    const newer = normalizeIndexSpec({
      v: 2,
      name: 'username_1',
      key: { username: 1 },
      collation: { locale: 'en', strength: 2, version: '66.1' },
    });

    expect(older.meta).toEqual({ v: 1, collationVersion: '57.1' });
    expect(newer.meta).toEqual({ v: 2, collationVersion: '66.1' });
    expect(newer.collation).not.toHaveProperty('version');
    expect(newer.otherOptions).not.toHaveProperty('v');
    expect(parityJson(newer)).toBe(parityJson(older));
    expect(JSON.stringify(newer)).not.toBe(JSON.stringify(older));
  });

  it('preserves compound key order exactly as Mongo stores it', () => {
    expect(
      normalizeIndexSpec({ v: 2, name: 'b_1_a_-1', key: { b: 1, a: -1 } }).key,
    ).toEqual([
      ['b', 1],
      ['a', -1],
    ]);
  });

  it('flags a plain unique index: Mongo allows one missing value, Postgres many', () => {
    const index = normalizeIndexSpec({
      v: 2,
      name: 'email_1',
      key: { email: 1 },
      unique: true,
    });

    expect(index.unique).toBe(true);
    expect(index.uniqueNulls).toBe('single-null');
    expect(index.pgTraits).toEqual(['unique-on-optional-field']);
  });

  it('records sparse unique as skipping missing values', () => {
    const index = normalizeIndexSpec({
      v: 2,
      name: 'phone_1',
      key: { phone: 1 },
      unique: true,
      sparse: true,
    });

    expect(index.sparse).toBe(true);
    expect(index.uniqueNulls).toBe('sparse');
    expect(index.pgTraits).toEqual(['unique-on-optional-field']);
  });

  it('keeps a partial filter verbatim, in canonical EJSON, and flags it', () => {
    const oid = new Types.ObjectId('68bf99fed9667685c1637607');
    const index = normalizeIndexSpec({
      v: 2,
      name: 'referral_code_1',
      key: { referral_code: 1 },
      unique: true,
      partialFilterExpression: {
        referral_code: { $type: 'string' },
        tenant: oid,
        since: { $gt: new Date('2026-01-01T00:00:00.000Z') },
      },
    });

    expect(index.uniqueNulls).toBe('partial');
    expect(index.pgTraits).toEqual(['unique-on-optional-field', 'partial']);
    expect(index.partialFilterExpression).toEqual({
      referral_code: { $type: 'string' },
      tenant: { $oid: '68bf99fed9667685c1637607' },
      since: { $gt: { $date: '2026-01-01T00:00:00Z' } },
    });
    expect(Object.keys(index.partialFilterExpression)).toEqual([
      'referral_code',
      'tenant',
      'since',
    ]);
  });

  it('does not flag a unique index whose key includes _id', () => {
    const index = normalizeIndexSpec({
      v: 2,
      name: '_id_1_slot_1',
      key: { _id: 1, slot: 1 },
      unique: true,
    });

    expect(index.uniqueNulls).toBeNull();
    expect(index.pgTraits).toEqual([]);
  });

  it('flags a TTL index', () => {
    const index = normalizeIndexSpec({
      v: 2,
      name: 'createdAt_1',
      key: { createdAt: 1 },
      expireAfterSeconds: 86400,
    });

    expect(index.expireAfterSeconds).toBe(86400);
    expect(index.pgTraits).toEqual(['ttl']);
  });

  it('normalizes collation to locale, strength, then the other set fields', () => {
    const index = normalizeIndexSpec({
      v: 2,
      name: 'username_1',
      key: { username: 1 },
      collation: {
        version: '57.1',
        strength: 2,
        caseFirst: 'off',
        locale: 'en',
        caseLevel: false,
      },
    });

    expect(index.collation).toEqual({
      locale: 'en',
      strength: 2,
      caseFirst: 'off',
      caseLevel: false,
    });
    expect(Object.keys(index.collation)).toEqual([
      'locale',
      'strength',
      'caseFirst',
      'caseLevel',
    ]);
    expect(index.meta.collationVersion).toBe('57.1');
    expect(index.pgTraits).toEqual(['collation-case-insensitive']);
  });

  it('flags strength 1 as accent- AND case-insensitive, distinct from strength 2', () => {
    const strength1 = normalizeIndexSpec({
      v: 2,
      name: 'name_1',
      key: { name: 1 },
      collation: { locale: 'th', strength: 1 },
    });
    const strength2 = normalizeIndexSpec({
      v: 2,
      name: 'name_2',
      key: { name: 1 },
      collation: { locale: 'th', strength: 2 },
    });

    expect(strength1.pgTraits).toEqual([
      'collation-accent-and-case-insensitive',
    ]);
    expect(strength2.pgTraits).toEqual(['collation-case-insensitive']);
    expect(PG_TRAIT_LABELS['collation-accent-and-case-insensitive']).toBe(
      'collation-accent-and-case-insensitive (ICU nondeterministic und-u-ks-level1 or unaccent)',
    );
    expect(PG_TRAIT_LABELS['collation-case-insensitive']).toContain(
      'lower()/citext',
    );
  });

  it('separates case-sensitive collations from case-insensitive ones', () => {
    const strength3 = normalizeIndexSpec({
      v: 2,
      name: 'a_1',
      key: { a: 1 },
      collation: { locale: 'th', strength: 3 },
    });
    const caseLevel = normalizeIndexSpec({
      v: 2,
      name: 'b_1',
      key: { b: 1 },
      collation: { locale: 'en', strength: 1, caseLevel: true },
    });
    const simple = normalizeIndexSpec({
      v: 2,
      name: 'c_1',
      key: { c: 1 },
      collation: { locale: 'simple' },
    });

    expect(strength3.pgTraits).toEqual(['collation']);
    expect(caseLevel.pgTraits).toEqual(['collation']);
    expect(simple.pgTraits).toEqual([]);
  });

  /**
   * #2986 — the Solana rail declares `{ locale: 'simple' }` explicitly, and
   * the server stores the binary collation as no collation at all. A code
   * declaration and its live index must normalize to the same shape, or every
   * code-vs-live diff reports a collation mismatch on a correct index.
   */
  it('normalizes the binary collation to no collation, the way the server stores it', () => {
    const declared = normalizeIndexSpec({
      name: 'uniq_withdraw_solana_payout_id',
      key: { solana_payout_id: 1 },
      unique: true,
      collation: { locale: 'simple' },
    });
    const live = normalizeIndexSpec({
      v: 2,
      name: 'uniq_withdraw_solana_payout_id',
      key: { solana_payout_id: 1 },
      unique: true,
    });
    const caseInsensitive = normalizeIndexSpec({
      name: 'uniq_withdraw_solana_payout_id',
      key: { solana_payout_id: 1 },
      unique: true,
      collation: { locale: 'en', strength: 2 },
    });

    expect(declared.collation).toBeNull();
    expect(declared.collation).toEqual(live.collation);
    expect(declared.meta.collationVersion).toBeNull();
    expect(caseInsensitive.collation).toEqual({ locale: 'en', strength: 2 });
  });

  it.each([
    ['text', { _fts: 'text', _ftsx: 1 }],
    ['2dsphere', { location: '2dsphere' }],
    ['2d', { legacy: '2d' }],
    ['hashed', { shard: 'hashed' }],
    ['wildcard', { '$**': 1 }],
    ['path wildcard', { 'attrs.$**': 1 }],
  ])('flags a %s index as having no direct Postgres equivalent', (_, key) => {
    expect(normalizeIndexSpec({ v: 2, name: 'x', key }).pgTraits).toEqual([
      'no-direct-equivalent',
    ]);
  });

  it('reports multikey from the probed array paths, including dotted prefixes', () => {
    // A path through an array of subdocuments ({ items: [{ sku }] }) makes
    // items.sku multikey even though items.sku itself is never an array.
    const arrayPaths = new Map([
      ['items', true],
      ['tags', true],
      ['status', false],
    ]);

    const uniqueDotted = normalizeIndexSpec(
      { v: 2, name: 'items.sku_1', key: { 'items.sku': 1 }, unique: true },
      arrayPaths,
    );
    const plain = normalizeIndexSpec(
      { v: 2, name: 'tags_1', key: { tags: 1 } },
      arrayPaths,
    );
    const scalar = normalizeIndexSpec(
      { v: 2, name: 'status_1', key: { status: 1 } },
      arrayPaths,
    );

    expect(uniqueDotted.multikey).toBe(true);
    expect(uniqueDotted.multikeyFields).toEqual(['items.sku']);
    // Unique over an array is uniqueness across elements of all documents:
    // no plain Postgres UNIQUE expresses that.
    expect(uniqueDotted.pgTraits).toEqual([
      'unique-on-optional-field',
      'multikey',
      'no-direct-equivalent',
    ]);
    expect(plain.multikey).toBe(true);
    expect(plain.pgTraits).toEqual(['multikey']);
    expect(scalar.multikey).toBe(false);
    expect(scalar.multikeyFields).toEqual([]);
    expect(scalar.pgTraits).toEqual([]);
    expect(PG_TRAIT_LABELS.multikey).toBe(
      'multikey (array) — needs child table / GIN, no plain UNIQUE',
    );
  });

  it('detects an array at the leaf of a dotted path', () => {
    const index = normalizeIndexSpec(
      { v: 2, name: 'a.b_1', key: { 'a.b': 1 } },
      new Map([
        ['a', false],
        ['a.b', true],
      ]),
    );

    expect(index.multikey).toBe(true);
    expect(index.multikeyFields).toEqual(['a.b']);
  });

  it('reports multikey as unknown when a key field was not probed', () => {
    const unprobed = normalizeIndexSpec({
      v: 2,
      name: 'tags_1',
      key: { tags: 1 },
      unique: true,
    });
    const partlyProbed = normalizeIndexSpec(
      { v: 2, name: 'a_1_b_1', key: { a: 1, b: 1 } },
      new Map([['a', false]]),
    );

    expect(unprobed.multikey).toBe('unknown');
    expect(unprobed.multikeyUnknownFields).toEqual(['tags']);
    expect(unprobed.pgTraits).toEqual(['unique-on-optional-field']);
    expect(partlyProbed.multikey).toBe('unknown');
    expect(partlyProbed.multikeyFields).toEqual([]);
    expect(partlyProbed.multikeyUnknownFields).toEqual(['b']);
  });

  it('never treats _id, text, geo, hashed or wildcard keys as multikey candidates', () => {
    for (const key of [
      { _id: 1 },
      { _fts: 'text', _ftsx: 1 },
      { location: '2dsphere' },
      { legacy: '2d' },
      { shard: 'hashed' },
      { '$**': 1 },
      { 'attrs.$**': 1 },
    ]) {
      const index = normalizeIndexSpec({ v: 2, name: 'x', key });

      expect(index.multikey).toBe(false);
      expect(index.multikeyUnknownFields).toEqual([]);
    }
  });

  it('keeps unknown options verbatim with sorted keys and drops only ns', () => {
    const index = normalizeIndexSpec({
      v: 2,
      name: 'title_text',
      ns: 'test.offers',
      key: { _fts: 'text', _ftsx: 1 },
      weights: { title: 10, description: 1 },
      default_language: 'english',
      language_override: 'language',
      textIndexVersion: 3,
      background: true,
      hidden: true,
    });

    expect(index.hidden).toBe(true);
    expect(index.otherOptions).toEqual({
      background: true,
      default_language: 'english',
      language_override: 'language',
      textIndexVersion: 3,
      weights: { title: 10, description: 1 },
    });
    expect(Object.keys(index.otherOptions)).toEqual([
      'background',
      'default_language',
      'language_override',
      'textIndexVersion',
      'weights',
    ]);
    expect(index.meta).toEqual({ v: 2, collationVersion: null });
    expect(JSON.stringify(index)).not.toContain('test.offers');
  });
});

describe('buildMongoIndexBaseline', () => {
  const collections: FakeCollection[] = [
    {
      name: 'users',
      count: 12345,
      indexes: [
        { v: 2, key: { email: 1 }, name: 'email_1', unique: true },
        ID_INDEX,
        {
          v: 2,
          key: { username: 1 },
          name: 'Username_ci',
          collation: { locale: 'en', strength: 2 },
        },
      ],
    },
    { name: 'system.views', count: 1, indexes: [ID_INDEX] },
    {
      name: 'sessions',
      count: 9,
      indexes: [
        ID_INDEX,
        {
          v: 2,
          key: { createdAt: 1 },
          name: 'createdAt_1',
          expireAfterSeconds: 3600,
        },
      ],
    },
    { name: 'active_users_view', type: 'view' },
    { name: 'system.profile', count: 1, indexes: [] },
  ];

  it('skips system.* and views, sorts collections and indexes by name', async () => {
    const { db, calls } = fakeDb('test', collections);

    const baseline = await buildMongoIndexBaseline(db, {
      host: 'mongodb.railway.internal:27017',
      database: 'test',
    });

    expect(baseline.target).toEqual({
      host: 'mongodb.railway.internal:27017',
      database: 'test',
      databaseSource: 'uri',
    });
    expect(baseline.collections.map((c) => c.name)).toEqual([
      'active_users_view',
      'sessions',
      'users',
    ]);
    const users = baseline.collections.find((c) => c.name === 'users');
    expect(users.estimatedDocumentCount).toBe(12345);
    // Code-unit order, not locale order: uppercase < underscore < lowercase.
    expect(users.indexes.map((i) => i.name)).toEqual([
      'Username_ci',
      '_id_',
      'email_1',
    ]);
    const view = baseline.collections.find(
      (c) => c.name === 'active_users_view',
    );
    expect(view).toEqual({
      name: 'active_users_view',
      type: 'view',
      estimatedDocumentCount: null,
      indexes: null,
      skipped: 'views have no indexes of their own',
    });
    expect(calls).not.toContain('estimatedDocumentCount active_users_view');
    expect(calls).not.toContain('listIndexes active_users_view');
    expect(calls.some((c) => c.includes('system.'))).toBe(false);
  });

  it('summarizes index and trait counts with a stable trait legend', async () => {
    const { db } = fakeDb('test', collections);

    const baseline = await buildMongoIndexBaseline(db, {
      host: 'h',
      database: 'test',
    });

    expect(baseline.baselineVersion).toBe(2);
    expect(baseline.traitLegend).toEqual(PG_TRAIT_LABELS);
    expect(baseline.summary).toEqual({
      collectionCount: 3,
      indexedCollectionCount: 2,
      skippedCollectionCount: 1,
      indexCount: 5,
      traitCounts: {
        'unique-on-optional-field': 1,
        multikey: 0,
        partial: 0,
        ttl: 1,
        'collation-accent-and-case-insensitive': 0,
        'collation-case-insensitive': 1,
        collation: 0,
        'no-direct-equivalent': 0,
      },
      multikeyProbe: {
        mode: 'probed',
        maxTimeMS: MULTIKEY_PROBE_MAX_TIME_MS,
        probeCount: 3,
        arrayPathCount: 0,
        timedOutCount: 0,
        unknownIndexCount: 0,
      },
    });
  });

  it('reports the driver-resolved database when the URI names none', async () => {
    const { db } = fakeDb('test', collections);

    const baseline = await buildMongoIndexBaseline(db, {
      host: 'localhost:27017',
      database: null,
    });

    expect(baseline.target).toEqual({
      host: 'localhost:27017',
      database: 'test',
      databaseSource: 'driver-default',
    });
  });

  it('is byte-identical regardless of the order the server returns things', async () => {
    const reversed = [...collections].reverse().map((c) => ({
      ...c,
      indexes: c.indexes ? [...c.indexes].reverse() : c.indexes,
    }));

    const a = await buildMongoIndexBaseline(fakeDb('test', collections).db, {
      host: 'h',
      database: 'test',
    });
    const b = await buildMongoIndexBaseline(fakeDb('test', reversed).db, {
      host: 'h',
      database: 'test',
    });

    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it('touches only read methods on the database handle', async () => {
    const spy = spyingDb(fakeDb('test', collections).db);

    await buildMongoIndexBaseline(spy.db, { host: 'h', database: 'test' });

    expect([...spy.touched].sort()).toEqual([
      'coll.estimatedDocumentCount',
      'coll.findOne',
      'coll.listIndexes',
      'db.collection',
      'db.databaseName',
      'db.listCollections',
    ]);
  });

  it('fails the whole run instead of emitting a partial baseline', async () => {
    const { db } = fakeDb('test', collections);
    const failing: ReadOnlyBaselineDb = {
      ...db,
      collection: (name) => ({
        ...db.collection(name),
        listIndexes: () => ({
          toArray: async () => {
            throw new Error('not authorized on test to execute listIndexes');
          },
        }),
      }),
    };

    await expect(
      buildMongoIndexBaseline(failing, { host: 'h', database: 'test' }),
    ).rejects.toThrow(/not authorized/);
  });
});

describe('buildMongoIndexBaseline multikey probe', () => {
  const orders: FakeCollection = {
    name: 'orders',
    count: 3,
    indexes: [
      ID_INDEX,
      { v: 2, key: { 'items.sku': 1 }, name: 'items.sku_1', unique: true },
      { v: 2, key: { tags: 1 }, name: 'tags_1' },
      {
        v: 2,
        key: { status: 1, createdAt: -1 },
        name: 'status_1_createdAt_-1',
      },
      { v: 2, key: { _fts: 'text', _ftsx: 1 }, name: 'title_text' },
      {
        v: 2,
        key: { location: '2dsphere', tags: 1 },
        name: 'location_2dsphere_tags_1',
      },
    ],
    arrays: ['items', 'tags'],
  };
  const target = { host: 'h', database: 'test' };
  const byName = (baseline: MongoIndexBaseline) =>
    Object.fromEntries(
      baseline.collections[0].indexes.map((index) => [index.name, index]),
    );

  it('probes each distinct indexed path once, read-only, in code-unit order', async () => {
    const { db, calls } = fakeDb('test', [orders]);

    await buildMongoIndexBaseline(db, target);

    // items.sku is not probed: its prefix items already holds an array.
    // _id, _fts/_ftsx and the 2dsphere key are never probed.
    expect(calls.filter((c) => c.startsWith('findOne'))).toEqual([
      probeCall('orders', 'createdAt'),
      probeCall('orders', 'items'),
      probeCall('orders', 'status'),
      probeCall('orders', 'tags'),
    ]);
  });

  it('flags multikey indexes, and unique multikey as no direct equivalent', async () => {
    const baseline = await buildMongoIndexBaseline(
      fakeDb('test', [orders]).db,
      target,
    );
    const indexes = byName(baseline);

    expect(indexes['items.sku_1']).toMatchObject({
      multikey: true,
      multikeyFields: ['items.sku'],
      multikeyUnknownFields: [],
      pgTraits: [
        'unique-on-optional-field',
        'multikey',
        'no-direct-equivalent',
      ],
    });
    expect(indexes.tags_1).toMatchObject({
      multikey: true,
      multikeyFields: ['tags'],
      pgTraits: ['multikey'],
    });
    expect(indexes['status_1_createdAt_-1']).toMatchObject({
      multikey: false,
      multikeyFields: [],
      pgTraits: [],
    });
    expect(indexes.title_text).toMatchObject({
      multikey: false,
      pgTraits: ['no-direct-equivalent'],
    });
    expect(indexes.location_2dsphere_tags_1).toMatchObject({
      multikey: true,
      multikeyFields: ['tags'],
      pgTraits: ['multikey', 'no-direct-equivalent'],
    });
    expect(baseline.summary.traitCounts.multikey).toBe(3);
    expect(baseline.summary.multikeyProbe).toEqual({
      mode: 'probed',
      maxTimeMS: MULTIKEY_PROBE_MAX_TIME_MS,
      probeCount: 4,
      arrayPathCount: 2,
      timedOutCount: 0,
      unknownIndexCount: 0,
    });
  });

  it('keeps only the probe boolean: no _id or document value reaches the output', async () => {
    const baseline = await buildMongoIndexBaseline(
      fakeDb('test', [orders]).db,
      target,
    );
    const printed = `${JSON.stringify(baseline)}\n${formatBaselineSummary(baseline)}`;

    expect(printed).not.toContain(PROBE_HIT_ID);
    expect(printed).not.toContain(PROBE_HIT_EMAIL);
  });

  it('skips every probe with multikeyProbe:false and reports multikey as unknown', async () => {
    const { db, calls } = fakeDb('test', [orders]);

    const baseline = await buildMongoIndexBaseline(db, target, {
      multikeyProbe: false,
    });
    const indexes = byName(baseline);

    expect(calls.some((c) => c.startsWith('findOne'))).toBe(false);
    expect(indexes.tags_1).toMatchObject({
      multikey: 'unknown',
      multikeyFields: [],
      multikeyUnknownFields: ['tags'],
      pgTraits: [],
    });
    expect(indexes['items.sku_1'].pgTraits).toEqual([
      'unique-on-optional-field',
    ]);
    expect(indexes._id_.multikey).toBe(false);
    expect(indexes.title_text.multikey).toBe(false);
    expect(baseline.summary.multikeyProbe).toEqual({
      mode: 'skipped',
      maxTimeMS: null,
      probeCount: 0,
      arrayPathCount: 0,
      timedOutCount: 0,
      unknownIndexCount: 4,
    });
  });

  it('records a probe that hits maxTimeMS as unknown instead of guessing', async () => {
    const { db } = fakeDb('test', [
      {
        name: 'clicks',
        count: 50_000_000,
        indexes: [
          ID_INDEX,
          { v: 2, key: { offerId: 1 }, name: 'offerId_1' },
          { v: 2, key: { userId: 1 }, name: 'userId_1' },
        ],
        timeouts: ['offerId'],
      },
    ]);

    const baseline = await buildMongoIndexBaseline(db, target);
    const indexes = byName(baseline);

    expect(indexes.offerId_1).toMatchObject({
      multikey: 'unknown',
      multikeyUnknownFields: ['offerId'],
    });
    expect(indexes.userId_1.multikey).toBe(false);
    expect(baseline.summary.multikeyProbe).toMatchObject({
      probeCount: 2,
      timedOutCount: 1,
      unknownIndexCount: 1,
    });
  });

  it('fails the whole run when a probe fails for any other reason', async () => {
    const { db } = fakeDb('test', [
      {
        name: 'users',
        indexes: [{ v: 2, key: { email: 1 }, name: 'email_1' }],
        failures: ['email'],
      },
    ]);

    await expect(buildMongoIndexBaseline(db, target)).rejects.toThrow(
      /not authorized/,
    );
  });
});

describe('formatBaselineSummary', () => {
  it('prints the target, per-collection indexes and grouped Postgres traits', async () => {
    const { db } = fakeDb('test', [
      {
        name: 'users',
        count: 12345,
        indexes: [
          ID_INDEX,
          { v: 2, key: { email: 1 }, name: 'email_1', unique: true },
        ],
      },
      { name: 'active_users_view', type: 'view' },
    ]);
    const baseline = await buildMongoIndexBaseline(db, {
      host: 'mongodb.railway.internal:27017',
      database: 'test',
    });

    const text = formatBaselineSummary(baseline);

    expect(text).toContain(
      'Target: host=mongodb.railway.internal:27017 db=test (from URI)',
    );
    expect(text).toContain('users');
    expect(text).toContain('~12,345 docs');
    expect(text).toContain('email_1');
    expect(text).toContain('{ email: 1 }');
    expect(text).toContain('active_users_view');
    expect(text).toContain('skipped: views have no indexes of their own');
    expect(text).toContain(PG_TRAIT_LABELS['unique-on-optional-field']);
    expect(text).toContain('users.email_1');
  });

  it('prints the probe tally and each multikey index with its array fields', async () => {
    const { db } = fakeDb('test', [
      {
        name: 'orders',
        indexes: [
          ID_INDEX,
          { v: 2, key: { tags: 1 }, name: 'tags_1', unique: true },
          { v: 2, key: { status: 1 }, name: 'status_1' },
        ],
        arrays: ['tags'],
      },
    ]);
    const baseline = await buildMongoIndexBaseline(db, {
      host: 'h',
      database: 'test',
    });

    const text = formatBaselineSummary(baseline);

    expect(text).toContain(
      `Multikey probe: 2 read-only findOne probe(s), maxTimeMS=${MULTIKEY_PROBE_MAX_TIME_MS} each: 1 array path(s), 0 timed out, 0 index(es) unknown`,
    );
    expect(text).toContain('multikey=tags');
    expect(text).toContain(`${PG_TRAIT_LABELS.multikey}: 1`);
    expect(text).toContain('orders.tags_1');
  });

  it('says plainly when the probe was skipped', async () => {
    const { db } = fakeDb('test', [
      {
        name: 'orders',
        indexes: [ID_INDEX, { v: 2, key: { tags: 1 }, name: 'tags_1' }],
      },
    ]);
    const baseline = await buildMongoIndexBaseline(
      db,
      { host: 'h', database: 'test' },
      { multikeyProbe: false },
    );

    const text = formatBaselineSummary(baseline);

    expect(text).toContain(
      'Multikey probe: skipped (--no-multikey-probe): multikey is unknown for 1 index(es)',
    );
    expect(text).toContain('multikey=unknown');
  });
});

describe('export-mongo-index-baseline is read-only by construction', () => {
  it('contains no write, DDL or pipeline-output operation in its code', () => {
    const source = readFileSync(path.join(API_ROOT, SCRIPT), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');

    expect(source).not.toMatch(
      /\b(insert\w*|update\w*|delete\w*|drop\w*|createIndex\w*|createCollection|bulkWrite|replaceOne|findOneAnd\w*|rename\w*|aggregate|runCommand|command)\s*\(/,
    );
    expect(source).not.toMatch(/\$out|\$merge/);
  });

  it('reads documents only through the { $type: array } findOne probe', () => {
    const source = readFileSync(path.join(API_ROOT, SCRIPT), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');

    // No broader document read (find cursors, distinct, counts that scan).
    expect(source).not.toMatch(/\.(find|distinct|countDocuments|watch)\s*\(/);
    // Exactly one findOne call site, and it is the array probe.
    expect(source.match(/\.findOne\s*\(/g)).toHaveLength(1);
    expect(source).toMatch(
      /\.findOne\(\s*\{\s*\[path\]:\s*\{\s*\$type:\s*'array'\s*\}\s*\},\s*\{\s*projection:\s*\{\s*_id:\s*1\s*\},\s*maxTimeMS:/,
    );
  });
});

describe('export:mongo-index-baseline CLI', () => {
  const run = (args: string[], env: NodeJS.ProcessEnv) =>
    spawnSync(
      process.execPath,
      ['-r', './scripts/register-swc-runtime.cjs', SCRIPT, ...args],
      { cwd: API_ROOT, env, encoding: 'utf8', timeout: 60_000 },
    );

  it('refuses to start without MONGO_URI', () => {
    const env = { ...process.env };
    delete env.MONGO_URI;

    const result = run(['--json'], env);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('MONGO_URI is required.');
    expect(result.stdout).toBe('');
  });

  it('documents --no-multikey-probe and the probe cost in --help', () => {
    const result = run(['--help'], { ...process.env });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('--no-multikey-probe');
    expect(result.stdout).toMatch(/can scan the whole collection/);
  });

  it('accepts --no-multikey-probe (it still requires MONGO_URI)', () => {
    const env = { ...process.env };
    delete env.MONGO_URI;

    const result = run(['--no-multikey-probe'], env);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('MONGO_URI is required.');
  });

  it('rejects an unknown flag before connecting', () => {
    const result = run(['--apply'], {
      ...process.env,
      MONGO_URI: 'mongodb://127.0.0.1:1/test',
    });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Unknown argument: --apply');
  });

  it('never prints credentials when the connection fails', () => {
    const result = run(['--json'], {
      ...process.env,
      MONGO_URI:
        'mongodb://leakuser:leakpass@127.0.0.1:1/test?serverSelectionTimeoutMS=300&connectTimeoutMS=300',
    });

    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).not.toMatch(/leakuser|leakpass/);
    expect(result.stderr).toContain('export-mongo-index-baseline failed');
  });

  it('never prints credentials when the URI itself is rejected', () => {
    const result = run([], {
      ...process.env,
      MONGO_URI: 'postgres://pguser:pgsecretpw@db.example/test',
    });

    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).not.toMatch(/pguser|pgsecretpw/);
  });
});
