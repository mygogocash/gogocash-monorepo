import type mongoose from 'mongoose';
import { Types } from 'mongoose';
import { UserMyCashbackSchema } from '../user/schemas/user-my-cashback.schema';
import {
  CLEAR_EVERYWHERE_FIELDS,
  FIELD_DISPOSITION,
  MinimiseUsageError,
  NESTED_KNOWN,
  NO_MONEY_GUARD,
  OPEN_FIELDS,
  STRIP_FIELDS,
  UNDECLARED_FIELD_DISPOSITION,
  UnsafeStateError,
  USAGE,
  assertApplyAllowed,
  buildPorts,
  classifyBalance,
  connectionOptions,
  linkKey,
  mongoReads,
  mongoWrites,
  parseMinimiseOptions,
  runMinimise,
  runMinimiseCli,
} from '../../scripts/minimise-usermycashbacks';
import type {
  FieldCensus,
  MinimiseReads,
  MinimiseReport,
  MinimiseWrites,
} from '../../scripts/minimise-usermycashbacks';

/**
 * #2229, the founder's 1 Nov 2026 decision "Minimise": keep the legacy
 * MyCashBack rows that are linked to a member or still hold money; strip name,
 * phone, email, birth date, address and photo from every other row; empty the
 * old withdrawal password on every row. On 13 Nov 2026 he added seven more
 * personal fields to the strip ("2229 ok as recommended").
 *
 * The script destroys personal data that exists nowhere else but a backup, so
 * this spec pins three things independently of a database: how it is asked to
 * run, which fields the decision names, and who is spared. The query shapes are
 * proved on a real server in minimise-usermycashbacks.mongo.spec.ts.
 */

// The fields the founder has ruled on, written out here and not derived from the
// script, so that widening or narrowing the strip is a visible edit in this
// file. Both lists are pinned against the script's own, and every query shape
// below is built from the joined list.
//
// 1 Nov 2026: name, phone, email, birth date, address and photo. "Address" is
// street, city and postcode (confirmed 13 Nov).
const STRIPPED_BY_THE_1_NOV_DECISION = [
  'address',
  'city',
  'dateOfBirth',
  'email',
  'firstName',
  'lastName',
  'phoneNumber',
  'pictureProfile',
  'zipCode',
];
// 13 Nov 2026: the four social handles, gender, note and bannedNote.
// `buyerToken` was not part of it: it is decided separately, and `buyerId` is
// the keyed-hash migration's, not this script's.
const ADDED_BY_THE_13_NOV_DECISION = [
  'bannedNote',
  'facebookIdentity',
  'gender',
  'instagramIdentity',
  'lineIdentity',
  'note',
  'twitterIdentity',
];
const FOUNDER_STRIP = [
  ...STRIPPED_BY_THE_1_NOV_DECISION,
  ...ADDED_BY_THE_13_NOV_DECISION,
];

describe('minimise-usermycashbacks: options', () => {
  it('given no flags > then it is a dry run with the default batch size and pause', () => {
    expect(parseMinimiseOptions([])).toEqual({
      apply: false,
      batchSize: 1000,
      sleepMs: 25,
      maxBatches: null,
      scanTimeoutSec: 600,
      database: null,
      confirmTarget: null,
      confirmEnvironment: null,
      confirmBackup: null,
    });
  });

  it('given --dry-run > then it is a dry run', () => {
    expect(parseMinimiseOptions(['--dry-run']).apply).toBe(false);
  });

  it('given --apply > then apply is on and no confirmation is assumed', () => {
    const options = parseMinimiseOptions(['--apply']);
    expect(options.apply).toBe(true);
    expect(options.confirmTarget).toBeNull();
    expect(options.confirmEnvironment).toBeNull();
    expect(options.confirmBackup).toBeNull();
  });

  it('given both --apply and --dry-run in either order > then the dry run wins', () => {
    // An operator passing both is contradicting themselves. This script strips
    // personal data, so ambiguity must never resolve to the destructive reading.
    expect(parseMinimiseOptions(['--apply', '--dry-run']).apply).toBe(false);
    expect(parseMinimiseOptions(['--dry-run', '--apply']).apply).toBe(false);
  });

  it('given the tuning flags > then they are read as numbers', () => {
    expect(
      parseMinimiseOptions([
        '--batch-size=250',
        '--sleep-ms=0',
        '--max-batches=3',
      ]),
    ).toMatchObject({ batchSize: 250, sleepMs: 0, maxBatches: 3 });
  });

  it('given --scan-timeout-sec > then it is read as seconds', () => {
    expect(parseMinimiseOptions(['--scan-timeout-sec=1200'])).toMatchObject({
      scanTimeoutSec: 1200,
    });
  });

  it('given the three confirmations and a database > then they are kept as written', () => {
    expect(
      parseMinimiseOptions([
        '--apply',
        '--database=test',
        '--confirm-target=h1:27017/appdb',
        '--confirm-environment=preview',
        '--confirm-backup=snapshot-2026-11-16T0300Z',
      ]),
    ).toMatchObject({
      apply: true,
      database: 'test',
      confirmTarget: 'h1:27017/appdb',
      confirmEnvironment: 'preview',
      confirmBackup: 'snapshot-2026-11-16T0300Z',
    });
  });

  it.each([
    ['a misspelt apply', ['--aply']],
    ['a force flag', ['--force']],
    ['a bare word', ['apply']],
    ['an upper-case flag', ['--APPLY']],
    ['a flag with a value it does not take', ['--apply=true']],
    ['a confirmation with no value', ['--confirm-target']],
    ['a confirmation with an empty value', ['--confirm-backup=']],
    ['an environment confirmation with no value', ['--confirm-environment']],
    ['an environment with a space', ['--confirm-environment=pre view']],
    ['an empty database', ['--database=']],
    ['a database with a slash', ['--database=a/b']],
    ['a database with a space', ['--database=has space']],
    ['a database name that is too long', [`--database=${'a'.repeat(64)}`]],
    ['a batch size of zero', ['--batch-size=0']],
    ['a batch size over the cap', ['--batch-size=5001']],
    ['a fractional batch size', ['--batch-size=1.5']],
    ['a text batch size', ['--batch-size=abc']],
    ['an empty batch size', ['--batch-size=']],
    ['a negative pause', ['--sleep-ms=-1']],
    ['a pause over the cap', ['--sleep-ms=5001']],
    ['zero batches', ['--max-batches=0']],
    ['a negative batch cap', ['--max-batches=-2']],
    ['a scan limit under a minute', ['--scan-timeout-sec=59']],
    ['a scan limit over two hours', ['--scan-timeout-sec=7201']],
    ['a fractional scan limit', ['--scan-timeout-sec=60.5']],
    ['a text scan limit', ['--scan-timeout-sec=ten']],
    ['a repeated flag', ['--batch-size=10', '--batch-size=20']],
    [
      'a repeated confirmation',
      ['--confirm-target=a/b', '--confirm-target=c/d'],
    ],
    // A flag table that is a plain object also answers for inherited keys.
    ['an inherited object key', ['--constructor=1']],
    ['the prototype key', ['--__proto__=x']],
    ['another inherited key', ['--toString=1']],
    ['a third inherited key', ['--hasOwnProperty=1']],
  ])('given %s > then it is a usage error', (_name, argv) => {
    expect(() => parseMinimiseOptions(argv)).toThrow(MinimiseUsageError);
  });

  it.each([
    [
      'a connection string passed as a bare word',
      'mongodb://appuser:Sup3rS3cret@mongodb.railway.internal:27017/gogocash',
    ],
    ['a bare word with a password in it', 'hunter2-is-my-password'],
    [
      'a flag whose value is a connection string',
      '--aply=mongodb://appuser:Sup3rS3cret@h:27017/x',
    ],
  ])('given %s > then the refusal never echoes it', (_name, argument) => {
    let message = '';
    try {
      parseMinimiseOptions([argument]);
    } catch (error) {
      expect(error).toBeInstanceOf(MinimiseUsageError);
      message = (error as Error).message;
    }
    expect(message).not.toBe('');
    expect(message).not.toContain('Sup3rS3cret');
    expect(message).not.toContain('hunter2');
    expect(message).not.toContain('mongodb://');
    expect(message).not.toContain('railway');
  });
});

describe('minimise-usermycashbacks: the apply gate', () => {
  const URI =
    'mongodb://app:s3cr3t%2Fpw@mongodb.railway.internal:27017/gogocash';
  const LABEL = 'mongodb.railway.internal:27017/gogocash';
  const BACKUP = 'snapshot-2026-11-16T0300Z';
  const ENV = { RAILWAY_ENVIRONMENT_NAME: 'production' };

  const apply = (overrides: Record<string, unknown> = {}) => ({
    ...parseMinimiseOptions(['--apply']),
    confirmTarget: LABEL,
    confirmEnvironment: 'production',
    confirmBackup: BACKUP,
    ...overrides,
  });

  it('given the exact target, the environment and a backup reference > then apply is allowed and the label comes back', () => {
    expect(assertApplyAllowed(apply(), URI, ENV)).toBe(LABEL);
  });

  it('given several hosts and a query string > then the label lists the hosts and the database only', () => {
    const uri =
      'mongodb://u:p@h1.example.net:27017,h2.example.net:27017/appdb?replicaSet=rs0';
    const label = 'h1.example.net:27017,h2.example.net:27017/appdb';
    expect(assertApplyAllowed(apply({ confirmTarget: label }), uri, ENV)).toBe(
      label,
    );
  });

  it('given no target confirmation > then apply is refused and says which flag is missing', () => {
    expect(() =>
      assertApplyAllowed(apply({ confirmTarget: null }), URI, ENV),
    ).toThrow(
      new RegExp(
        `--confirm-target=${LABEL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
      ),
    );
  });

  it('given a target confirmation for another database > then apply is refused', () => {
    expect(() =>
      assertApplyAllowed(
        apply({ confirmTarget: 'mongodb.railway.internal:27017/other' }),
        URI,
        ENV,
      ),
    ).toThrow(MinimiseUsageError);
  });

  it('given no environment confirmation > then apply is refused and names the environment it is in', () => {
    expect(() =>
      assertApplyAllowed(apply({ confirmEnvironment: null }), URI, ENV),
    ).toThrow(/--confirm-environment=production/);
  });

  it('given the confirmation of another environment > then apply is refused', () => {
    // A command that was rehearsed on preview must not run on production just
    // because the two databases happen to carry the same name.
    expect(() =>
      assertApplyAllowed(apply({ confirmEnvironment: 'preview' }), URI, ENV),
    ).toThrow(/--confirm-environment=production/);
  });

  it('given no RAILWAY_ENVIRONMENT_NAME in the environment > then apply is refused, because it only runs in a Railway container', () => {
    expect(() => assertApplyAllowed(apply(), URI, {})).toThrow(
      /RAILWAY_ENVIRONMENT_NAME/,
    );
    expect(() =>
      assertApplyAllowed(apply(), URI, { RAILWAY_ENVIRONMENT_NAME: '  ' }),
    ).toThrow(/RAILWAY_ENVIRONMENT_NAME/);
  });

  it('given no backup reference > then apply is refused', () => {
    expect(() =>
      assertApplyAllowed(apply({ confirmBackup: null }), URI, ENV),
    ).toThrow(/--confirm-backup/);
  });

  it.each([
    ['too short', 'short'],
    ['with a space', 'snapshot taken today'],
    ['with a quote', "snap'shot-2026-11-16"],
  ])(
    'given a backup reference %s > then apply is refused',
    (_name, reference) => {
      expect(() =>
        assertApplyAllowed(apply({ confirmBackup: reference }), URI, ENV),
      ).toThrow(MinimiseUsageError);
    },
  );

  it('given a URI with no database name and no --database > then apply is refused and says how to name one', () => {
    expect(() =>
      assertApplyAllowed(apply(), 'mongodb://u:p@h1.example.net:27017', ENV),
    ).toThrow(/--database=/);
  });

  it('given a URI with no database name and --database > then the label uses that database', () => {
    // Preview runs on a database named "test" and its MONGO_URI carries no path
    // (knowledge/delivery/environments.md). The name is typed, not guessed.
    const label = 'h1.example.net:27017/test';
    expect(
      assertApplyAllowed(
        apply({ database: 'test', confirmTarget: label }),
        'mongodb://u:p@h1.example.net:27017',
        ENV,
      ),
    ).toBe(label);
  });

  it('given a URI that names a database and the same --database > then it is fine', () => {
    expect(assertApplyAllowed(apply({ database: 'gogocash' }), URI, ENV)).toBe(
      LABEL,
    );
  });

  it('given a URI that names one database and --database another > then apply is refused', () => {
    expect(() =>
      assertApplyAllowed(apply({ database: 'test' }), URI, ENV),
    ).toThrow(/conflicts/);
  });

  it('given a URI that cannot be read safely > then apply is refused', () => {
    expect(() => assertApplyAllowed(apply(), 'not-a-uri', ENV)).toThrow(
      MinimiseUsageError,
    );
  });

  it('given any refusal > then the message never carries the URI or its credentials', () => {
    const attempts: Array<() => unknown> = [
      () => assertApplyAllowed(apply({ confirmTarget: null }), URI, ENV),
      () => assertApplyAllowed(apply({ confirmTarget: 'x/y' }), URI, ENV),
      () => assertApplyAllowed(apply({ confirmBackup: null }), URI, ENV),
      () => assertApplyAllowed(apply({ confirmEnvironment: null }), URI, ENV),
      () => assertApplyAllowed(apply(), URI, {}),
      () => assertApplyAllowed(apply(), URI.replace('/gogocash', ''), ENV),
      () => assertApplyAllowed(apply({ database: 'test' }), URI, ENV),
    ];
    for (const attempt of attempts) {
      let message = '';
      try {
        attempt();
      } catch (error) {
        // A refusal is a usage error; any other failure is not the gate talking.
        expect(error).toBeInstanceOf(MinimiseUsageError);
        message = (error as Error).message;
      }
      expect(message).not.toBe('');
      expect(message).not.toContain('s3cr3t');
      expect(message).not.toContain('app:');
      expect(message).not.toContain('mongodb://');
    }
  });
});

describe('minimise-usermycashbacks: which fields', () => {
  // Pinned on purpose to the founder's decisions, not derived from the code
  // under test: the 1 Nov 2026 list (name, phone, email, birth date, address
  // and photo) and the seven fields he added on 13 Nov 2026. Widening this list
  // again is the founder's call.
  it('given the 1 Nov and 13 Nov decisions > then the stripped fields are exactly the sixteen he named', () => {
    expect(FOUNDER_STRIP).toHaveLength(16);
    expect([...STRIP_FIELDS].sort()).toEqual([...FOUNDER_STRIP].sort());
  });

  it.each(ADDED_BY_THE_13_NOV_DECISION)(
    'given the 13 Nov decision > then %s is stripped from the last class and is no longer an open question',
    (field) => {
      expect(FIELD_DISPOSITION[field]).toEqual({ kind: 'stripped' });
      expect(STRIP_FIELDS).toContain(field);
      expect(OPEN_FIELDS).not.toContain(field);
    },
  );

  it('given the 1 Nov decision > then the withdrawal password is the one field emptied on every row', () => {
    expect([...CLEAR_EVERYWHERE_FIELDS]).toEqual(['withdrawalPassword']);
  });

  it('given the two lists > then no field is in both and the password is never an identity field', () => {
    // Non-empty first: with both lists empty every check below is vacuously true.
    expect(STRIP_FIELDS.length).toBeGreaterThan(0);
    expect(CLEAR_EVERYWHERE_FIELDS.length).toBeGreaterThan(0);
    for (const field of CLEAR_EVERYWHERE_FIELDS) {
      expect(STRIP_FIELDS).not.toContain(field);
    }
    expect(STRIP_FIELDS).not.toContain('withdrawalPassword');
  });

  it('given the open fields > then they are the two paths the decisions leave to something else', () => {
    // `buyerId` waits for its keyed-hash migration (founder, 13 Nov: a separate
    // reviewed change that rewrites it and `conversions.aff_sub1` together), and
    // `buyerToken` is decided separately (the schema requires it). Left untouched
    // until then. Changing this list is a policy change, so it fails here first.
    expect([...OPEN_FIELDS].sort()).toEqual(['buyerId', 'buyerToken']);
  });

  it('given every top-level path of the MyCashback schema > then each has a disposition and none is stale', () => {
    // Derived from the real schema, never from a hand-written list: a field
    // added tomorrow fails here until someone decides what happens to it, and a
    // field the schema loses cannot linger in the table.
    //
    // The version key (`__v`) is in every stored row but not in `schema.paths`:
    // Mongoose adds it when a model is compiled. It is read from the schema's
    // own option, so there is no hand-written exception.
    const versionKey = UserMyCashbackSchema.get('versionKey');
    const schemaPaths = new Set([
      ...Object.keys(UserMyCashbackSchema.paths).map(
        (path) => path.split('.')[0],
      ),
      ...(typeof versionKey === 'string' ? [versionKey] : []),
    ]);
    expect(schemaPaths.has('__v')).toBe(true);
    expect(new Set(Object.keys(FIELD_DISPOSITION))).toEqual(schemaPaths);
  });

  it('given the disposition table > then the lists are exactly the paths it marks', () => {
    expect(Object.keys(FIELD_DISPOSITION).length).toBeGreaterThan(10);
    const marked = (kind: string) =>
      Object.entries(FIELD_DISPOSITION)
        .filter(([, value]) => (value as { kind: string }).kind === kind)
        .map(([path]) => path)
        .sort();
    expect(marked('stripped')).toEqual([...STRIP_FIELDS].sort());
    expect(marked('cleared_everywhere')).toEqual(
      [...CLEAR_EVERYWHERE_FIELDS].sort(),
    );
    expect(marked('open')).toEqual([...OPEN_FIELDS].sort());
  });

  it('given a kept or open path > then it states why', () => {
    let checked = 0;
    for (const [path, value] of Object.entries(FIELD_DISPOSITION)) {
      const entry = value as { kind: string; why?: string };
      if (entry.kind === 'kept' || entry.kind === 'open') {
        checked += 1;
        expect(`${path}: ${entry.why ?? ''}`).toMatch(/^[^:]+: \S.{8,}/);
      }
    }
    // The schema has 20+ kept or open paths; a table that is empty proves nothing.
    expect(checked).toBeGreaterThan(15);
  });

  it('given the identifiers the reward reconciler and the audit rely on > then they are never stripped', () => {
    for (const protectedPath of [
      '_id',
      'buyerId',
      'balance',
      'publisherId',
      'createdAt',
      'updatedAt',
    ]) {
      expect(STRIP_FIELDS).not.toContain(protectedPath);
      expect(CLEAR_EVERYWHERE_FIELDS).not.toContain(protectedPath);
    }
    // And the table itself says they are kept, so the lists cannot drift away
    // from it unnoticed. `buyerId` is the one that is kept AND open: see below.
    for (const keptPath of [
      '_id',
      'balance',
      'publisherId',
      'createdAt',
      'updatedAt',
    ]) {
      expect(FIELD_DISPOSITION[keptPath]).toMatchObject({ kind: 'kept' });
    }
  });

  it('given buyerId > then it is open, because for a MyCashBack buyer it is "tmn." plus the phone number', () => {
    // The repository says so itself: transactions.service.ts (#5341) calls it
    // `tmn.<phone>`, and the reward reconciler joins conversions on it. It
    // cannot simply be stripped, and it must not be called "just an id": the
    // phone the decision strips survives inside it.
    expect(FIELD_DISPOSITION.buyerId).toMatchObject({ kind: 'open' });
    expect(
      (FIELD_DISPOSITION.buyerId as { why: string }).why.toLowerCase(),
    ).toContain('phone');
  });

  it('given the nested tables > then they are exactly the paths of the real sub-schemas', () => {
    // Read from the schema itself, so a field added to Balance, Metadata or
    // Flags fails here until someone decides what it is.
    for (const name of ['balance', 'metadata', 'flags'] as const) {
      const nested = (
        UserMyCashbackSchema.path(name) as unknown as {
          schema: { paths: Record<string, unknown> };
        }
      ).schema;
      expect([...NESTED_KNOWN[name]].sort()).toEqual(
        Object.keys(nested.paths).sort(),
      );
    }
  });

  it('given the table of fields stored but not declared > then none is a schema path, and each states what it is', () => {
    // Empty today. An entry is added only after a dry run has shown a stored
    // field the schema does not declare and someone has decided what it is.
    const schemaPaths = new Set(
      Object.keys(UserMyCashbackSchema.paths).map((path) => path.split('.')[0]),
    );
    for (const [path, value] of Object.entries(UNDECLARED_FIELD_DISPOSITION)) {
      expect(schemaPaths.has(path)).toBe(false);
      expect(path).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
      const entry = value as { kind: string; why?: string };
      if (entry.kind !== 'stripped' && entry.kind !== 'cleared_everywhere') {
        expect(entry.why ?? '').toMatch(/\S.{8,}/);
      }
    }
  });
});

describe('minimise-usermycashbacks: who holds money', () => {
  // Only a balance that is provably nothing frees a row. Anything else, a debt
  // and a value that cannot be read included, keeps the row: a wrong "no money"
  // destroys the only record of what a former member is owed.
  it.each([
    ['missing', undefined],
    ['null', null],
    ['an empty list', []],
    ['one zero entry', [{ amount: 0, currency: 'THB' }]],
    [
      'several zero entries',
      [
        { amount: 0, currency: 'THB' },
        { amount: 0, currency: 'USD' },
      ],
    ],
    ['a negative zero', [{ amount: -0, currency: 'THB' }]],
  ])(
    'given a balance that is %s > then the row holds no money',
    (_name, balance) => {
      expect(classifyBalance(balance)).toBe('none');
    },
  );

  it.each([
    ['a positive amount', [{ amount: 12.5, currency: 'THB' }]],
    ['one satang', [{ amount: 0.01, currency: 'THB' }]],
    ['a debt', [{ amount: -5, currency: 'THB' }]],
    ['a zero beside a positive amount', [{ amount: 0 }, { amount: 3 }]],
    [
      'a positive amount after an unreadable one',
      [{ amount: 'x' }, { amount: 3 }],
    ],
  ])('given %s > then the row holds money', (_name, balance) => {
    expect(classifyBalance(balance)).toBe('money');
  });

  it.each([
    ['an amount written as text', [{ amount: '0' }]],
    ['a null amount', [{ amount: null }]],
    ['an entry with no amount', [{ currency: 'THB' }]],
    ['NaN', [{ amount: Number.NaN }]],
    ['Infinity', [{ amount: Number.POSITIVE_INFINITY }]],
    ['a bare number entry', [5]],
    ['a null entry', [null]],
    ['a nested list entry', [[{ amount: 0 }]]],
    ['a Decimal128 zero', [{ amount: Types.Decimal128.fromString('0') }]],
    ['a balance that is one object, not a list', { amount: 0 }],
    ['a balance that is text', '0'],
    ['a balance that is a number', 0],
    ['a zero beside an entry with no amount', [{ amount: 0 }, {}]],
  ])(
    'given %s > then it is unreadable, so the row is kept',
    (_name, balance) => {
      expect(classifyBalance(balance)).toBe('unreadable');
    },
  );
});

describe('minimise-usermycashbacks: who is linked', () => {
  const HEX = '65a1b2c3d4e5f60718293a4b';

  it('given an ObjectId > then its lower-case hex is the key', () => {
    expect(linkKey(new Types.ObjectId(HEX))).toBe(HEX);
  });

  it.each([
    ['lower-case hex text', HEX],
    ['upper-case hex text', HEX.toUpperCase()],
    [
      'mixed-case hex text',
      `${HEX.slice(0, 12).toUpperCase()}${HEX.slice(12)}`,
    ],
  ])('given %s > then it is the same key as the ObjectId', (_name, text) => {
    // users.mycashback_linked_ids is a Mixed path: a link can be stored as
    // text, and a row linked that way must not look unlinked.
    expect(linkKey(text)).toBe(HEX);
  });

  it('given an ObjectId from another copy of bson > then it is recognised by its type tag', () => {
    const lookalike = { _bsontype: 'ObjectId', toHexString: () => HEX };
    expect(linkKey(lookalike)).toBe(HEX);
  });

  it.each([
    ['an empty string', ''],
    ['a short string', 'abc'],
    ['23 hex characters', HEX.slice(0, 23)],
    ['25 hex characters', `${HEX}a`],
    ['24 characters that are not all hex', `${HEX.slice(0, 23)}g`],
    ['hex with a leading space', ` ${HEX}`],
    ['hex with a trailing newline', `${HEX}\n`],
    ['an extended-JSON object', { $oid: HEX }],
    [
      'an object with the wrong type tag',
      { _bsontype: 'Binary', toHexString: () => HEX },
    ],
    ['a number', 12345],
    ['a boolean', true],
    ['a date', new Date(0)],
    ['an array', [HEX]],
    ['an empty object', {}],
    ['null', null],
    ['undefined', undefined],
  ])('given %s > then it is not a link key', (_name, value) => {
    expect(linkKey(value)).toBeNull();
  });
});

describe('minimise-usermycashbacks: the run', () => {
  // Ids carry letters, so an upper-case copy really differs from the original.
  const hex = (n: number) =>
    (0xa1b2c3 * 4096 + n).toString(16).padStart(24, '0');
  const blank = (value: unknown) =>
    value === undefined || value === null || value === '';
  // Every row a report counts as scanned is in exactly one class, so these add
  // up on a complete run and on a run that stopped part way alike.
  const accountedFor = (report: MinimiseReport) =>
    report.kept.linked +
    report.kept.withdraw_history +
    report.kept.money +
    report.kept.unreadable_balance +
    report.eligible;

  type MemoryRow = {
    id: string;
    balance?: unknown;
    identity: Record<string, unknown>;
    password?: unknown;
    buyerId?: string;
  };
  // A JS stand-in for the regex the Mongo adapter uses; the regex itself is
  // proved on a real server in minimise-usermycashbacks.mongo.spec.ts.
  // An id with exactly 32 digits is a hash (#2229 decision 1, the keyed-hash
  // migration): it has the shape of a phone id and holds no phone.
  const PHONE_BUYER_ID = /^\s*tmn\.(?!\d{32}\s*$)\d+\s*$/i;

  // One sentinel per identity field the script may strip, whatever the list is.
  const identityOf = (n: number): Record<string, unknown> =>
    Object.fromEntries(
      STRIP_FIELDS.map((field) => [
        field,
        field === 'dateOfBirth'
          ? new Date(Date.UTC(1990, 0, 1 + n))
          : `SENTINEL-${field}-${n}`,
      ]),
    );
  const passwordOf = (n: number) => `SENTINEL-PASSWORD-HASH-${n}`;
  const person = (n: number, extra: Partial<MemoryRow> = {}): MemoryRow => ({
    id: hex(n),
    balance: [],
    identity: identityOf(n),
    password: passwordOf(n),
    // Realistic: a MyCashBack buyer id is "tmn." plus the member's phone.
    buyerId: `tmn.0812345${String(n).padStart(3, '0')}`,
    ...extra,
  });

  /**
   * The two ports over plain arrays. `stripIdentity` re-checks the balance the
   * way Mongo's write-time guard does; that guard itself is proved on a real
   * server in minimise-usermycashbacks.mongo.spec.ts, not here.
   */
  function memoryWorld(
    rows: MemoryRow[],
    seed: { users?: unknown[][]; withdraws?: unknown[][] } = {},
  ) {
    const state = rows.map((row) => ({
      ...row,
      identity: { ...row.identity },
    }));
    const users = (seed.users ?? []).map((entries) => [...entries]);
    const withdraws = (seed.withdraws ?? []).map((refs) => [...refs]);
    // What a census of the stored documents would find. Clean by default: every
    // name the tables know, and nothing else.
    const census: FieldCensus = {
      top: Object.fromEntries(
        Object.keys(FIELD_DISPOSITION).map((name) => [name, rows.length]),
      ),
      balance: Object.fromEntries(
        NESTED_KNOWN.balance.map((name) => [name, rows.length]),
      ),
      metadata: Object.fromEntries(
        NESTED_KNOWN.metadata.map((name) => [name, rows.length]),
      ),
      flags: Object.fromEntries(
        NESTED_KNOWN.flags.map((name) => [name, rows.length]),
      ),
    };
    const calls = {
      rowBatches: 0,
      strips: [] as string[][],
      clears: 0,
      buyerIdChecks: [] as string[][],
      linkLookups: [] as string[][],
    };
    const hooks: {
      afterRowBatch?: (batchNumber: number) => void;
      afterIdentityCount?: () => void;
      beforeStrip?: () => void;
    } = {};
    const get = (n: number) => state.find((row) => row.id === hex(n))!;
    const hasIdentity = (row: MemoryRow) =>
      STRIP_FIELDS.some((field) => !blank(row.identity[field]));
    const inIds = (ids: readonly string[]) =>
      state.filter((row) => ids.includes(row.id));
    const inSpan = (after: string | null, upto: string) =>
      state.filter(
        (row) => (after === null || row.id > after) && row.id <= upto,
      );

    const reads: MinimiseReads = {
      rowBatch: async (after, limit) => {
        calls.rowBatches += 1;
        const page = state
          .filter((row) => after === null || row.id > after)
          .sort((a, b) => (a.id < b.id ? -1 : 1))
          .slice(0, limit)
          // A leaky adapter on purpose: it hands back personal values, the
          // password and the buyer id beside the two fields it was asked for. The
          // run must still never repeat any of them.
          .map((row) => ({
            id: row.id,
            balance: row.balance,
            ...row.identity,
            withdrawalPassword: row.password,
            buyerId: row.buyerId,
          }));
        hooks.afterRowBatch?.(calls.rowBatches);
        return page;
      },
      linkEntriesHolding: async (ids) => {
        calls.linkLookups.push([...ids]);
        return users
          .filter((entries) =>
            entries.some((entry) => ids.includes(linkKey(entry) ?? '')),
          )
          .flat();
      },
      allLinkEntries: async () => users.flat(),
      allWithdrawReferences: async () => withdraws.flat(),
      nonObjectIdRows: async () => 0,
      fieldCensus: async () => census,
      buyerIdsCarryingPhone: async (ids) => {
        calls.buyerIdChecks.push([...ids]);
        return inIds(ids).filter((row) =>
          PHONE_BUYER_ID.test(row.buyerId ?? ''),
        ).length;
      },
      rowsWithIdentity: async (ids) => {
        const count = inIds(ids).filter(hasIdentity).length;
        hooks.afterIdentityCount?.();
        return count;
      },
      passwordsInSpan: async (after, upto) =>
        inSpan(after, upto).filter((row) => !blank(row.password)).length,
      passwordsRemaining: async () =>
        state.filter((row) => !blank(row.password)).length,
      linkedRowsWithoutIdentity: async (ids) =>
        inIds(ids).filter((row) => !hasIdentity(row)).length,
    };

    const writes: MinimiseWrites = {
      stripIdentity: async (ids) => {
        hooks.beforeStrip?.();
        calls.strips.push([...ids]);
        const targets = inIds(ids).filter(
          (row) => hasIdentity(row) && classifyBalance(row.balance) === 'none',
        );
        for (const row of targets) {
          for (const field of STRIP_FIELDS) delete row.identity[field];
        }
        return { matched: targets.length, modified: targets.length };
      },
      clearPasswords: async (after, upto) => {
        calls.clears += 1;
        const targets = inSpan(after, upto).filter(
          (row) => !blank(row.password),
        );
        for (const row of targets) delete row.password;
        return { matched: targets.length, modified: targets.length };
      },
    };

    return {
      state,
      users,
      withdraws,
      census,
      reads,
      writes,
      calls,
      hooks,
      get,
    };
  }
  type World = ReturnType<typeof memoryWorld>;

  async function run(
    world: World,
    mode: { apply: boolean },
    overrides: Record<string, unknown> = {},
  ) {
    const logs: string[] = [];
    const report: MinimiseReport = await runMinimise({
      reads: world.reads,
      writes: mode.apply ? world.writes : null,
      options: {
        ...parseMinimiseOptions([]),
        sleepMs: 0,
        batchSize: 3,
        apply: mode.apply,
        ...overrides,
      },
      log: (line) => logs.push(line),
      sleep: async () => undefined,
    });
    return { report, logs };
  }
  const APPLY = { apply: true };
  const DRY = { apply: false };

  it('given a row linked to a member > then its identity survives and only its password is emptied', async () => {
    const world = memoryWorld([person(1), person(2)], {
      users: [[new Types.ObjectId(hex(1))]],
    });
    const { report } = await run(world, APPLY);
    expect(world.get(1).identity).toEqual(identityOf(1));
    expect(world.get(1).password).toBeUndefined();
    expect(world.get(2).identity).toEqual({});
    expect(report.kept.linked).toBe(1);
    expect(report.identity_stripped).toBe(1);
  });

  it('given a link stored as upper-case hex text > then the row is still linked', async () => {
    const world = memoryWorld([person(1)], {
      users: [[hex(1).toUpperCase()]],
    });
    const { report } = await run(world, APPLY);
    expect(world.get(1).identity).toEqual(identityOf(1));
    expect(report.kept.linked).toBe(1);
  });

  it('given a row a withdrawal refers to, as an ObjectId or as text > then it is kept', async () => {
    const world = memoryWorld([person(1), person(2), person(3)], {
      withdraws: [[new Types.ObjectId(hex(1))], [hex(2).toUpperCase()]],
    });
    const { report } = await run(world, APPLY);
    expect(world.get(1).identity).toEqual(identityOf(1));
    expect(world.get(2).identity).toEqual(identityOf(2));
    expect(world.get(3).identity).toEqual({});
    expect(report.kept.withdraw_history).toBe(2);
  });

  it('given rows holding money or an unreadable balance > then they are kept and counted apart', async () => {
    const world = memoryWorld([
      person(1, { balance: [{ amount: 5, currency: 'THB' }] }),
      person(2, { balance: [{ amount: -3, currency: 'THB' }] }),
      person(3, { balance: [{ amount: '0', currency: 'THB' }] }),
      person(4, { balance: 'zero' }),
      person(5),
    ]);
    const { report } = await run(world, APPLY);
    for (const n of [1, 2, 3, 4]) {
      expect(world.get(n).identity).toEqual(identityOf(n));
    }
    expect(world.get(5).identity).toEqual({});
    expect(report.kept).toMatchObject({ money: 2, unreadable_balance: 2 });
  });

  it('given a row that is both linked and holding money > then it is counted once, as linked', async () => {
    const world = memoryWorld(
      [person(1, { balance: [{ amount: 9, currency: 'THB' }] })],
      { users: [[hex(1)]], withdraws: [[hex(1)]] },
    );
    const { report } = await run(world, DRY);
    expect(report.kept).toEqual({
      linked: 1,
      withdraw_history: 0,
      money: 0,
      unreadable_balance: 0,
    });
    expect(report.scanned).toBe(1);
  });

  it('given an unlinked row with no money > then exactly its personal fields go and nothing else', async () => {
    const world = memoryWorld([
      person(1, { balance: [{ amount: 0, currency: 'THB' }] }),
    ]);
    await run(world, APPLY);
    expect(world.get(1).identity).toEqual({});
    expect(world.get(1).balance).toEqual([{ amount: 0, currency: 'THB' }]);
    expect(world.calls.strips).toEqual([[hex(1)]]);
  });

  it('given rows whose only personal data is one of the seven fields added on 13 Nov > then an unlinked row loses them, a linked row and a row holding money keep them, and the count says so', async () => {
    // The names are written out here, not read from the script: with the old
    // table none of these rows has anything to strip, and this goes red.
    const sevenFields = (n: number) => ({
      facebookIdentity: `fb-${n}`,
      instagramIdentity: `ig-${n}`,
      twitterIdentity: `tw-${n}`,
      lineIdentity: `line-${n}`,
      gender: 'F',
      note: `note ${n}`,
      bannedNote: `banned note ${n}`,
    });
    expect(Object.keys(sevenFields(1)).sort()).toEqual(
      [...ADDED_BY_THE_13_NOV_DECISION].sort(),
    );
    const world = memoryWorld(
      [
        person(1, { identity: sevenFields(1) }),
        person(2, { identity: sevenFields(2) }),
        person(3, { identity: sevenFields(3), balance: [{ amount: 5 }] }),
        // One field of the seven is enough to make a row worth writing.
        person(4, { identity: { note: 'only a note' } }),
      ],
      { users: [[new Types.ObjectId(hex(2))]] },
    );
    const { report } = await run(world, APPLY);
    expect(world.get(1).identity).toEqual({});
    expect(world.get(4).identity).toEqual({});
    expect(world.get(2).identity).toEqual(sevenFields(2));
    expect(world.get(3).identity).toEqual(sevenFields(3));
    expect(report.eligible).toBe(2);
    expect(report.eligible_with_identity).toBe(2);
    expect(report.identity_stripped).toBe(2);
  });

  it('given more rows than a batch > then every row is seen exactly once across the batches', async () => {
    const rows = [1, 2, 3, 4, 5, 6, 7].map((n) => person(n));
    const world = memoryWorld(rows);
    const { report } = await run(world, APPLY);
    expect(report.batches).toBe(3);
    expect(report.scanned).toBe(7);
    expect(world.calls.rowBatches).toBe(3);
    expect(world.calls.strips.flat().sort()).toEqual(
      rows.map((r) => r.id).sort(),
    );
    expect(world.state.every((row) => row.password === undefined)).toBe(true);
  });

  it('given rows with no personal data left > then they are eligible but nothing is written for them', async () => {
    const world = memoryWorld([
      person(1, { identity: {}, password: undefined }),
      person(2, { identity: {}, password: undefined }),
    ]);
    const { report } = await run(world, APPLY);
    expect(report.eligible).toBe(2);
    expect(report.eligible_with_identity).toBe(0);
    expect(world.calls.strips).toEqual([]);
    expect(world.calls.clears).toBe(0);
  });

  it('given a dry run > then nothing is written and the counts say what apply would do', async () => {
    const world = memoryWorld(
      [person(1), person(2), person(3, { balance: [{ amount: 1 }] })],
      { users: [[hex(1)]] },
    );
    const before = JSON.stringify(world.state);
    const { report } = await run(world, DRY);
    expect(JSON.stringify(world.state)).toBe(before);
    expect(world.calls.strips).toEqual([]);
    expect(world.calls.clears).toBe(0);
    expect(report).toMatchObject({
      mode: 'dry-run',
      complete: true,
      scanned: 3,
      eligible: 1,
      eligible_with_identity: 1,
      identity_stripped: 0,
      withdrawal_password: {
        non_empty_seen: 3,
        cleared: 0,
        non_empty_after: null,
      },
      ok: true,
    });
  });

  it('given a dry run handed a write port > then it refuses before reading anything', async () => {
    const world = memoryWorld([person(1)]);
    await expect(
      runMinimise({
        reads: world.reads,
        writes: world.writes,
        options: { ...parseMinimiseOptions([]), apply: false },
      }),
    ).rejects.toThrow(/dry run/i);
    expect(world.calls.rowBatches).toBe(0);
  });

  it('given apply with no write port > then it refuses before reading anything', async () => {
    const world = memoryWorld([person(1)]);
    await expect(
      runMinimise({
        reads: world.reads,
        writes: null,
        options: { ...parseMinimiseOptions([]), apply: true },
      }),
    ).rejects.toThrow(/apply/i);
    expect(world.calls.rowBatches).toBe(0);
  });

  it.each([
    ['a link entry that is not an id', { users: [[hex(1), 'not-an-id']] }],
    ['a link that is a bare number', { users: [[42]] }],
    ['a withdrawal reference that is not an id', { withdraws: [['nope']] }],
  ])(
    'given %s > then it stops before reading rows, in a dry run and in apply',
    async (_name, seed) => {
      for (const mode of [DRY, APPLY]) {
        const world = memoryWorld([person(1), person(2)], seed);
        await expect(run(world, mode)).rejects.toThrow(UnsafeStateError);
        expect(world.calls.rowBatches).toBe(0);
        expect(world.calls.strips).toEqual([]);
        expect(world.calls.clears).toBe(0);
      }
    },
  );

  it('given a row whose _id is not an ObjectId > then it stops before reading rows', async () => {
    const world = memoryWorld([person(1)]);
    world.reads.nonObjectIdRows = async () => 3;
    await expect(run(world, APPLY)).rejects.toThrow(UnsafeStateError);
    expect(world.calls.rowBatches).toBe(0);
  });

  it('given a link that appears after a batch was read > then the row is spared', async () => {
    const world = memoryWorld([person(1), person(2)]);
    world.hooks.afterRowBatch = (batchNumber) => {
      if (batchNumber === 1) world.users.push([new Types.ObjectId(hex(2))]);
    };
    const { report } = await run(world, APPLY);
    // Row 2 was linked after the batch was read but before it was written: kept.
    expect(world.get(2).identity).toEqual(identityOf(2));
    // Row 1 never was: stripped as usual.
    expect(world.get(1).identity).toEqual({});
    expect(report.kept.linked).toBe(1);
    expect(report.identity_stripped).toBe(1);
  });

  it('given a dry run and a link that appears after a batch was read > then the row is counted as linked', async () => {
    // The last look protects a write. A dry run has none, so its counts rest on
    // the per-batch read alone.
    const world = memoryWorld([person(1), person(2)]);
    world.hooks.afterRowBatch = (batchNumber) => {
      if (batchNumber === 1) world.users.push([new Types.ObjectId(hex(2))]);
    };
    const { report } = await run(world, DRY);
    expect(report.kept.linked).toBe(1);
    expect(report.eligible).toBe(1);
    expect(report.eligible_with_identity).toBe(1);
  });

  it('given a balance that changes between the read and the write > then the write guard spares the row and the report says so', async () => {
    const world = memoryWorld([person(1), person(2)]);
    world.hooks.beforeStrip = () => {
      world.get(2).balance = [{ amount: 75, currency: 'THB' }];
    };
    const { report } = await run(world, APPLY);
    expect(world.get(2).identity).toEqual(identityOf(2));
    expect(world.get(1).identity).toEqual({});
    expect(report.write_guard_rejected).toBe(1);
    expect(report.identity_stripped).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toMatch(/changed between/);
  });

  it('given --max-batches > then it stops early, says it is incomplete, and skips the all-empty check', async () => {
    const world = memoryWorld([1, 2, 3, 4, 5, 6, 7].map((n) => person(n)));
    const { report } = await run(world, APPLY, { batchSize: 2, maxBatches: 2 });
    expect(report).toMatchObject({
      complete: false,
      batches: 2,
      scanned: 4,
      withdrawal_password: { non_empty_after: null },
      ok: true,
    });
    expect(world.get(5).identity).toEqual(identityOf(5));
    // The recount is skipped, but the check of linked rows is not: an incomplete
    // apply is exactly when an operator relies on it before going on.
    expect(report.linked_rows_without_identity.after).toEqual(
      expect.any(Number),
    );
    expect(report.scanned).toBe(accountedFor(report));
  });

  it('given a second apply over the result of the first > then it changes nothing', async () => {
    const world = memoryWorld([person(1), person(2), person(3)], {
      users: [[hex(3)]],
    });
    await run(world, APPLY);
    const settled = JSON.stringify(world.state);
    const { report } = await run(world, APPLY);
    expect(JSON.stringify(world.state)).toBe(settled);
    expect(report).toMatchObject({
      eligible_with_identity: 0,
      identity_stripped: 0,
      withdrawal_password: {
        non_empty_seen: 0,
        cleared: 0,
        non_empty_after: 0,
      },
      ok: true,
    });
  });

  it('given a withdrawal password left after a complete apply > then the run is not ok', async () => {
    const world = memoryWorld([person(1)]);
    world.reads.passwordsRemaining = async () => 2;
    const { report } = await run(world, APPLY);
    expect(report.ok).toBe(false);
    expect(report.withdrawal_password.non_empty_after).toBe(2);
    expect(report.problems.join(' ')).toMatch(/withdrawal password/);
  });

  it('given a linked row that has lost its identity during the run > then the run is not ok', async () => {
    const world = memoryWorld([person(1), person(2)], { users: [[hex(1)]] });
    let reads = 0;
    world.reads.linkedRowsWithoutIdentity = async () => {
      reads += 1;
      return reads === 1 ? 0 : 1;
    };
    const { report } = await run(world, APPLY);
    expect(report.linked_rows_without_identity).toEqual({
      before: 0,
      after: 1,
    });
    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toMatch(/linked row/);
  });

  it('given the report > then it names the fields by path only', async () => {
    const world = memoryWorld([person(1)]);
    const { report } = await run(world, DRY);
    expect(report.fields).toEqual({
      stripped: [...STRIP_FIELDS],
      cleared_everywhere: [...CLEAR_EVERYWHERE_FIELDS],
      open_left_untouched: [...OPEN_FIELDS],
    });
    expect(report.linked_rows).toBe(0);
  });

  it('given eligible rows whose buyer id carries a phone > then the report counts them, and kept rows are not counted', async () => {
    const world = memoryWorld(
      [
        person(1, { buyerId: 'tmn.0812345001' }),
        person(2, { buyerId: 'BUYER-2' }),
        person(3, { buyerId: 'TMN.66812345003' }),
        // Kept rows keep their phone on purpose; they are not the question.
        person(4, { buyerId: 'tmn.0812345004' }),
        person(5, { buyerId: 'tmn.0812345005', balance: [{ amount: 7 }] }),
        // Eligible, with an id in the shape of a phone id and a hash inside: no
        // phone survives in it, so it is not counted.
        person(6, { buyerId: `tmn.${'7'.repeat(32)}` }),
      ],
      { users: [[hex(4)]] },
    );
    for (const mode of [DRY, APPLY]) {
      // One batch: the kept rows that carry a phone sit beside the eligible
      // ones, so a count over every row of the batch would show.
      const { report } = await run(world, mode, { batchSize: 10 });
      expect(report.eligible).toBe(4);
      // 1 and 3 are eligible and carry a phone in the buyer id: the number the
      // founder needs, because that phone survives the strip. 6 does not.
      expect(report.eligible_buyer_id_carries_phone).toBe(2);
    }
    // Only eligible rows are ever asked about.
    for (const ids of world.calls.buyerIdChecks) {
      for (const id of ids)
        expect([hex(1), hex(2), hex(3), hex(6)]).toContain(id);
    }
  });

  it('given no eligible rows > then the buyer id read is never made', async () => {
    const world = memoryWorld([person(1)], { users: [[hex(1)]] });
    const { report } = await run(world, DRY);
    expect(report.eligible_buyer_id_carries_phone).toBe(0);
    expect(world.calls.buyerIdChecks).toEqual([]);
  });

  it('given a link that lands after the counts but before the write > then the last look spares the row and the counts agree', async () => {
    // The first link read is at the top of the batch. Everything between it and
    // the write is a window; the last look, just before the write, shrinks it.
    const world = memoryWorld([person(1), person(2)]);
    world.hooks.afterIdentityCount = () => {
      world.users.push([new Types.ObjectId(hex(2))]);
    };
    const { report } = await run(world, APPLY);
    expect(world.get(2).identity).toEqual(identityOf(2));
    expect(world.get(1).identity).toEqual({});
    expect(report).toMatchObject({
      eligible: 1,
      eligible_with_identity: 1,
      eligible_buyer_id_carries_phone: 1,
      identity_stripped: 1,
      write_guard_rejected: 0,
      ok: true,
    });
    expect(report.kept.linked).toBe(1);
    expect(world.calls.strips).toEqual([[hex(1)]]);
  });

  it('given a dry run, an apply with data to strip and an apply with none > then links are read once, twice and once per batch', async () => {
    const dry = memoryWorld([person(1), person(2)]);
    await run(dry, DRY);
    expect(dry.calls.linkLookups).toHaveLength(1);

    const apply = memoryWorld([person(1), person(2)]);
    await run(apply, APPLY);
    expect(apply.calls.linkLookups).toHaveLength(2);
    expect(apply.calls.linkLookups[1]).toEqual([hex(1), hex(2)]);

    // Nothing to write, so there is nothing for a last look to protect.
    const bare = memoryWorld([
      person(1, { identity: {}, password: undefined }),
    ]);
    await run(bare, APPLY);
    expect(bare.calls.linkLookups).toHaveLength(1);
  });

  it('given a null beside a readable link > then the run goes on, counts the null, and still spares the row', async () => {
    // A null names no row, and the runtime resolver skips it too. It must not
    // stop a run that can read every link that matters.
    for (const mode of [DRY, APPLY]) {
      const world = memoryWorld([person(1), person(2)], {
        users: [[hex(1), null, undefined]],
      });
      const { report } = await run(world, mode);
      expect(report.ignored_null_entries).toBe(2);
      expect(report.kept.linked).toBe(1);
      expect(report.ok).toBe(true);
    }
  });

  it('given nulls in withdrawal references > then they are ignored and counted, and a readable one still keeps its row', async () => {
    const world = memoryWorld([person(1), person(2)], {
      withdraws: [[null, hex(2)]],
    });
    const { report } = await run(world, APPLY);
    expect(report.ignored_null_entries).toBe(1);
    expect(report.kept.withdraw_history).toBe(1);
    expect(world.get(2).identity).toEqual(identityOf(2));
    expect(world.get(1).identity).toEqual({});
  });

  it('given a null in a per-batch link read > then it is ignored, but a junk entry there still stops the run', async () => {
    const world = memoryWorld([person(1), person(2)]);
    world.reads.linkEntriesHolding = async () => [null];
    const { report } = await run(world, APPLY);
    expect(report.ok).toBe(true);

    const junk = memoryWorld([person(1), person(2)]);
    junk.reads.linkEntriesHolding = async () => ['junk'];
    await expect(run(junk, APPLY)).rejects.toThrow(UnsafeStateError);
    expect(junk.calls.strips).toEqual([]);
  });

  // The last look reads through the same port as the per-batch read. A junk
  // entry on every call would be caught by either check, so each of these hands
  // it to one call only, and the other check cannot cover for it.
  it('given a junk entry that only the per-batch link read sees > then the run stops before it writes', async () => {
    const world = memoryWorld([person(1), person(2)]);
    const clean = world.reads.linkEntriesHolding;
    let calls = 0;
    world.reads.linkEntriesHolding = async (ids) => {
      calls += 1;
      return calls === 1 ? ['junk'] : clean(ids);
    };
    await expect(run(world, APPLY)).rejects.toThrow(UnsafeStateError);
    expect(calls).toBe(1);
    expect(world.calls.strips).toEqual([]);
    expect(world.get(1).identity).toEqual(identityOf(1));
  });

  it('given a junk entry that only the last look sees > then the run stops before it writes', async () => {
    const world = memoryWorld([person(1), person(2)]);
    const clean = world.reads.linkEntriesHolding;
    let calls = 0;
    world.reads.linkEntriesHolding = async (ids) => {
      calls += 1;
      return calls === 2 ? ['junk'] : clean(ids);
    };
    await expect(run(world, APPLY)).rejects.toThrow(UnsafeStateError);
    expect(calls).toBe(2);
    expect(world.calls.strips).toEqual([]);
    expect(world.get(2).identity).toEqual(identityOf(2));
  });

  it('given a read that fails in the middle of a run > then it returns the report of what it did, incomplete and not ok, naming the failure without its message', async () => {
    const world = memoryWorld([1, 2, 3, 4, 5, 6, 7].map((n) => person(n)));
    const identityCount = world.reads.rowsWithIdentity;
    let counts = 0;
    world.reads.rowsWithIdentity = async (ids) => {
      counts += 1;
      if (counts === 2) {
        throw Object.assign(
          new Error('mongodb://app:s3cr3t%2Fpw@h:27017/x timed out'),
          { name: 'MongoServerError', codeName: 'MaxTimeMSExpired' },
        );
      }
      return identityCount(ids);
    };
    const { report } = await run(world, APPLY, { batchSize: 3 });
    expect(report.complete).toBe(false);
    expect(report.ok).toBe(false);
    // The first batch was written; the second failed before its write.
    expect(report.identity_stripped).toBe(3);
    expect(world.calls.strips).toHaveLength(1);
    expect(world.get(1).identity).toEqual({});
    expect(world.get(4).identity).toEqual(identityOf(4));
    const text = report.problems.join(' ');
    expect(text).toMatch(
      /stopped after 1 finished batch by MongoServerError MaxTimeMSExpired/,
    );
    expect(text).toMatch(/the next batch may be partly written/);
    expect(text).toMatch(/run again; otherwise fix it first/);
    expect(text).not.toContain('s3cr3t');
    expect(text).not.toContain('mongodb://');
    // It stopped there: nothing later ran, and the recount was skipped.
    expect(report.withdrawal_password.non_empty_after).toBeNull();
    // The report agrees with itself: the failed batch is in none of the counts.
    expect(report.batches).toBe(1);
    expect(report.scanned).toBe(3);
    expect(report.scanned).toBe(accountedFor(report));
    // The check of linked rows still ran after an incomplete apply.
    expect(report.linked_rows_without_identity.after).toEqual(
      expect.any(Number),
    );
  });

  it.each([
    [1, 'the very first row read', 0, 'stopped after 0 finished batches by'],
    [
      2,
      'the row read of the second batch',
      1,
      'stopped after 1 finished batch by',
    ],
  ])(
    'given a failure on row read number %i (%s) > then the report names the batches that finished, and its counts add up',
    async (failOn, _what, finished, expected) => {
      const world = memoryWorld([1, 2, 3, 4, 5, 6, 7].map((n) => person(n)));
      const rowBatch = world.reads.rowBatch;
      let calls = 0;
      world.reads.rowBatch = async (after, limit) => {
        calls += 1;
        if (calls === failOn) {
          throw Object.assign(new Error('socket closed'), {
            name: 'MongoNetworkError',
          });
        }
        return rowBatch(after, limit);
      };
      const { report } = await run(world, APPLY, { batchSize: 3 });
      expect(report.complete).toBe(false);
      expect(report.ok).toBe(false);
      expect(report.batches).toBe(finished);
      expect(report.scanned).toBe(finished * 3);
      expect(report.scanned).toBe(accountedFor(report));
      expect(report.problems.join(' ')).toContain(expected);
    },
  );

  it('given the final withdrawal password recount fails > then the run still returns its report, not ok, and names the failure without its message', async () => {
    const world = memoryWorld([person(1)]);
    world.reads.passwordsRemaining = async () => {
      throw Object.assign(
        new Error('mongodb://app:s3cr3t%2Fpw@h:27017/x timed out'),
        { name: 'MongoServerError', codeName: 'MaxTimeMSExpired' },
      );
    };
    const { report } = await run(world, APPLY);
    expect(report.ok).toBe(false);
    expect(report.complete).toBe(true);
    expect(report.scanned).toBe(1);
    expect(report.identity_stripped).toBe(1);
    expect(report.withdrawal_password.non_empty_after).toBeNull();
    const text = report.problems.join(' ');
    expect(text).toContain('MaxTimeMSExpired');
    expect(text).toMatch(/final withdrawal password recount/);
    expect(text).not.toContain('s3cr3t');
    expect(text).not.toContain('mongodb://');
  });

  it('given the final check of linked rows fails > then the run still returns its report, not ok', async () => {
    const world = memoryWorld([person(1), person(2)], { users: [[hex(1)]] });
    let reads = 0;
    world.reads.linkedRowsWithoutIdentity = async () => {
      reads += 1;
      if (reads === 1) return 0;
      throw Object.assign(new Error('boom'), { name: 'MongoNetworkError' });
    };
    const { report } = await run(world, APPLY);
    expect(report.ok).toBe(false);
    expect(report.linked_rows_without_identity).toEqual({
      before: 0,
      after: null,
    });
    expect(report.problems.join(' ')).toMatch(/MongoNetworkError/);
  });

  it('given stored fields the tables know > then the census finds nothing undeclared', async () => {
    const world = memoryWorld([person(1)]);
    const { report } = await run(world, DRY);
    expect(report.undeclared_fields).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('given stored fields the schema does not declare > then a dry run lists them with counts, still counts the rows, and is not ok', async () => {
    const world = memoryWorld([person(1), person(2)]);
    world.census.top.mobile = 12;
    world.census.balance.pending = 3;
    world.census.metadata.extra = 1;
    world.census.flags.other = 2;
    const { report } = await run(world, DRY);
    expect(report.undeclared_fields).toEqual([
      { path: 'balance.pending', count: 3 },
      { path: 'flags.other', count: 2 },
      { path: 'metadata.extra', count: 1 },
      { path: 'mobile', count: 12 },
    ]);
    // The rest of the dry run still happens, so the founder sees both.
    expect(report.scanned).toBe(2);
    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toMatch(/not in the field table/);
    expect(report.problems.join(' ')).toContain('balance.pending');
    expect(report.problems.join(' ')).toContain('mobile');
  });

  it('given stored fields the schema does not declare > then apply refuses before it reads a single row and writes nothing', async () => {
    const world = memoryWorld([person(1), person(2)]);
    world.census.balance.pending = 3;
    await expect(run(world, APPLY)).rejects.toThrow(UnsafeStateError);
    await expect(run(world, APPLY)).rejects.toThrow(/balance\.pending/);
    expect(world.calls.rowBatches).toBe(0);
    expect(world.calls.strips).toEqual([]);
    expect(world.calls.clears).toBe(0);
    expect(world.get(1).identity).toEqual(identityOf(1));
  });

  it('given a stored field name that is not a plain identifier > then it is counted but its name is never shown', async () => {
    // A key can itself be a value (a phone number, an email). It is reported as
    // a count under a fixed label and nowhere else.
    const world = memoryWorld([person(1)]);
    world.census.top['0812345678'] = 4;
    world.census.top['person@example.test'] = 2;
    world.census.balance[''] = 1;
    // A LINE user id is a plain identifier to a regex and a value to a person;
    // so is anything longer than a field name has any reason to be. The long
    // name uses no hex digit, so only the length bound can hide it.
    world.census.top.U0123456789abcdef0123456789abcdef = 1;
    world.census.top[`q${'z'.repeat(40)}`] = 1;
    const { report, logs } = await run(world, DRY);
    expect(report.undeclared_fields).toEqual([
      { path: '(a name that is not a plain identifier)', count: 9 },
    ]);
    const haystack = `${JSON.stringify(report)}\n${logs.join('\n')}`;
    expect(haystack).not.toContain('0812345678');
    expect(haystack).not.toContain('person@example.test');
    expect(haystack).not.toContain('U0123456789abcdef');
    expect(haystack).not.toContain('zzzzzzzzzzzzzzzz');
  });

  it('given stored field names around the value-like bounds > then 15 hex digits and 8 digits are shown, and 16 hex digits and 9 digits are counted under the fixed label', async () => {
    // A phone number (9 or more digits) or an id (16 or more hex digits) is a
    // value even when a letter in front makes it pass for an identifier.
    const eightDigits = 'q12345678';
    const fifteenHex = `q${'abcdef'.repeat(2)}abc`;
    const world = memoryWorld([person(1)]);
    world.census.top[eightDigits] = 1;
    world.census.top[fifteenHex] = 2;
    world.census.top[`${fifteenHex}d`] = 3;
    world.census.top.q123456789 = 4;
    world.census.top.u0812345678 = 5;
    const { report, logs } = await run(world, DRY);
    expect(report.undeclared_fields).toEqual([
      { path: eightDigits, count: 1 },
      { path: fifteenHex, count: 2 },
      { path: '(a name that is not a plain identifier)', count: 12 },
    ]);
    const haystack = `${JSON.stringify(report)}\n${logs.join('\n')}`;
    expect(haystack).not.toContain('q123456789');
    expect(haystack).not.toContain('0812345678');
  });

  it('given a stored field name of exactly 40 characters > then it is shown, and one of 41 is counted under the fixed label', async () => {
    const shown = `q${'z'.repeat(39)}`;
    const world = memoryWorld([person(1)]);
    world.census.top[shown] = 2;
    world.census.top[`${shown}z`] = 3;
    const { report } = await run(world, DRY);
    expect(report.undeclared_fields).toEqual([
      { path: shown, count: 2 },
      { path: '(a name that is not a plain identifier)', count: 3 },
    ]);
  });

  it('given a name that only looks like one the nested tables know > then it is reported', async () => {
    const world = memoryWorld([person(1)]);
    world.census.balance.Amount = 1; // wrong case: not the stored field
    const { report } = await run(world, DRY);
    expect(report.undeclared_fields).toEqual([
      { path: 'balance.Amount', count: 1 },
    ]);
  });

  it('given an adapter that returns more than it was asked for > then neither the report nor the log shows a value, a password, a buyer id or an id', async () => {
    const world = memoryWorld(
      [
        person(1),
        person(2, { balance: [{ amount: 8, currency: 'THB' }] }),
        person(3),
        person(4),
        person(5, { balance: 'unreadable' }),
      ],
      { users: [[hex(1)]], withdraws: [[hex(3)]] },
    );
    const planted: string[] = [];
    for (const row of world.state) {
      planted.push(
        row.id,
        row.id.toUpperCase(),
        String(row.password),
        String(row.buyerId),
      );
      for (const value of Object.values(row.identity)) {
        planted.push(
          value instanceof Date ? value.toISOString() : String(value),
        );
      }
    }
    for (const mode of [DRY, APPLY]) {
      const { report, logs } = await run(world, mode);
      const haystack = `${JSON.stringify(report)}\n${logs.join('\n')}`;
      expect(logs.length).toBeGreaterThan(0);
      for (const value of planted) expect(haystack).not.toContain(value);
    }
  });

  it('given random mixes of rows and batch sizes > then every kept row keeps its identity, every other row loses it, and every password goes', async () => {
    // Rows are built from known categories, so the expectation comes from how
    // each row was made, never from re-running the classifier under test.
    type Category =
      | 'linked-object-id'
      | 'linked-text'
      | 'linked-upper'
      | 'withdrawn'
      | 'money'
      | 'debt'
      | 'unreadable'
      | 'zero'
      | 'empty-list'
      | 'missing';
    const KEPT: Category[] = [
      'linked-object-id',
      'linked-text',
      'linked-upper',
      'withdrawn',
      'money',
      'debt',
      'unreadable',
    ];
    const CATEGORIES: Category[] = [...KEPT, 'zero', 'empty-list', 'missing'];
    let state = 20260215;
    const next = () => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return state / 2147483648;
    };

    for (let trial = 0; trial < 40; trial += 1) {
      const count = 1 + Math.floor(next() * 23);
      const categories: Category[] = [];
      const rows: MemoryRow[] = [];
      const users: unknown[][] = [];
      const withdraws: unknown[][] = [];
      for (let n = 1; n <= count; n += 1) {
        const category = CATEGORIES[Math.floor(next() * CATEGORIES.length)];
        categories.push(category);
        const balances: Record<Category, unknown> = {
          'linked-object-id': [],
          'linked-text': [],
          'linked-upper': [{ amount: 0 }],
          withdrawn: [],
          money: [{ amount: 1 + Math.floor(next() * 500) }],
          debt: [{ amount: -1 }],
          unreadable: [{ amount: 'n/a' }],
          zero: [{ amount: 0 }, { amount: 0 }],
          'empty-list': [],
          missing: undefined,
        };
        rows.push(person(n, { balance: balances[category] }));
        if (category === 'linked-object-id')
          users.push([new Types.ObjectId(hex(n))]);
        if (category === 'linked-text') users.push([hex(n)]);
        if (category === 'linked-upper') users.push([hex(n).toUpperCase()]);
        if (category === 'withdrawn')
          withdraws.push([new Types.ObjectId(hex(n))]);
      }

      const world = memoryWorld(rows, { users, withdraws });
      const batchSize = 1 + Math.floor(next() * 7);
      const { report } = await run(world, APPLY, { batchSize });

      expect(report.scanned).toBe(count);
      expect(report.ok).toBe(true);
      categories.forEach((category, index) => {
        const n = index + 1;
        const expected = KEPT.includes(category) ? identityOf(n) : {};
        expect({ trial, n, category, identity: world.get(n).identity }).toEqual(
          {
            trial,
            n,
            category,
            identity: expected,
          },
        );
        expect(world.get(n).password).toBeUndefined();
      });
      const keptCount = categories.filter((c) => KEPT.includes(c)).length;
      expect(report.eligible).toBe(count - keptCount);
      const keptTotal =
        report.kept.linked +
        report.kept.withdraw_history +
        report.kept.money +
        report.kept.unreadable_balance;
      expect(keptTotal).toBe(keptCount);
    }
  });
});

type Call = { collection: string; op: string; args: unknown[] };
/**
 * A database that can do four things only: find, countDocuments, aggregate and
 * updateMany. Any other call (a delete, an insert, a replace, a drop) is a
 * TypeError, so the adapters cannot reach anything destructive. The aggregate
 * is read-only; a spec checks its pipeline has no writing stage.
 */
function recordingDb(
  seed: {
    find?: Record<string, unknown[]>;
    counts?: number[];
    aggregate?: unknown[];
  } = {},
) {
  const calls: Call[] = [];
  const counts = [...(seed.counts ?? [])];
  const db = {
    collection: (collection: string) => ({
      find: (...args: unknown[]) => {
        calls.push({ collection, op: 'find', args });
        return { toArray: async () => seed.find?.[collection] ?? [] };
      },
      countDocuments: async (...args: unknown[]) => {
        calls.push({ collection, op: 'countDocuments', args });
        return counts.length > 0 ? (counts.shift() as number) : 0;
      },
      updateMany: async (...args: unknown[]) => {
        calls.push({ collection, op: 'updateMany', args });
        return { matchedCount: 3, modifiedCount: 2 };
      },
      aggregate: (...args: unknown[]) => {
        calls.push({ collection, op: 'aggregate', args });
        return {
          toArray: async () =>
            seed.aggregate ?? [
              { top: [], balance: [], metadata: [], flags: [] },
            ],
        };
      },
    }),
  } as unknown as mongoose.mongo.Db;
  return { db, calls };
}

describe('minimise-usermycashbacks: the Mongo adapters', () => {
  // CI sets no Mongo, so these pin the SHAPE of every query. What Mongo makes of
  // those shapes (array balances, mixed id types, the write guard, the index) is
  // proved on a real server in minimise-usermycashbacks.mongo.spec.ts.
  const HEX1 = '65a1b2c3d4e5f60718293a4b';
  const HEX2 = '65a1b2c3d4e5f60718293a4c';
  const NON_EMPTY = { $nin: [null, ''] };
  // `FOUNDER_STRIP`, the founder's own list, is written out at the top of this
  // file and not read from the script, so a change to either shows up here.
  const byJson = (a: object, b: object) =>
    JSON.stringify(a) < JSON.stringify(b) ? -1 : 1;
  // A stored array is never "blank": `['hash', '']` would otherwise slip past a
  // `$nin: [null, '']`, so every field also counts as present when it is one.
  const present = (field: string) => ({
    $or: [{ [field]: NON_EMPTY }, { [field]: { $type: 'array' } }],
  });
  const blankField = (field: string) => ({
    $and: [
      { [field]: { $in: [null, ''] } },
      { [field]: { $not: { $type: 'array' } } },
    ],
  });

  it('given a first page > then it reads only _id and balance, sorted by _id, under a limit and a time cap', async () => {
    const { db, calls } = recordingDb({
      find: {
        usermycashbacks: [{ _id: new Types.ObjectId(HEX1), balance: [] }],
      },
    });
    const rows = await mongoReads(db, 1234).rowBatch(null, 500);
    expect(calls).toEqual([
      {
        collection: 'usermycashbacks',
        op: 'find',
        args: [
          {},
          {
            projection: { _id: 1, balance: 1 },
            sort: { _id: 1 },
            limit: 500,
            maxTimeMS: 1234,
          },
        ],
      },
    ]);
    expect(rows).toEqual([{ id: HEX1, balance: [] }]);
  });

  it('given a later page > then it continues strictly after the last id', async () => {
    const { db, calls } = recordingDb();
    await mongoReads(db).rowBatch(HEX1, 10);
    const [filter] = calls[0].args as [{ _id: { $gt: Types.ObjectId } }];
    expect(Object.keys(filter)).toEqual(['_id']);
    expect(Object.keys(filter._id)).toEqual(['$gt']);
    expect(filter._id.$gt.toHexString()).toBe(HEX1);
  });

  it('given the row read > then no personal or credential field is ever projected', async () => {
    const { db, calls } = recordingDb();
    await mongoReads(db).rowBatch(null, 10);
    const [, options] = calls[0].args as [unknown, { projection: object }];
    const projected = Object.keys(options.projection);
    for (const field of [
      ...STRIP_FIELDS,
      ...CLEAR_EVERYWHERE_FIELDS,
      ...OPEN_FIELDS,
    ]) {
      expect(projected).not.toContain(field);
    }
    expect(projected.sort()).toEqual(['_id', 'balance']);
  });

  it.each([
    ['hex text', HEX1],
    ['a number', 7],
    ['null', null],
  ])(
    'given a row whose _id is %s > then the read refuses',
    async (_name, id) => {
      const { db } = recordingDb({
        find: { usermycashbacks: [{ _id: id, balance: [] }] },
      });
      await expect(mongoReads(db).rowBatch(null, 10)).rejects.toThrow(
        UnsafeStateError,
      );
    },
  );

  it('given row ids > then links are matched as ObjectIds and as text, through the named index, reading only the link field', async () => {
    const { db, calls } = recordingDb({
      find: {
        users: [
          { mycashback_linked_ids: [new Types.ObjectId(HEX1), 'x'] },
          { mycashback_linked_ids: 'stray' },
        ],
      },
    });
    const entries = await mongoReads(db, 99).linkEntriesHolding([HEX1, HEX2]);
    expect(calls).toHaveLength(1);
    expect(calls[0].collection).toBe('users');
    const [filter, options] = calls[0].args as [
      Record<string, unknown> & { mycashback_linked_ids: { $in: unknown[] } },
      Record<string, unknown>,
    ];
    expect(Object.keys(filter).sort()).toEqual([
      'mycashback_linked_ids',
      'mycashback_linked_ids.0',
    ]);
    // Without this term the planner cannot use the partial unique index and
    // every batch would scan the whole users collection.
    expect(filter['mycashback_linked_ids.0']).toEqual({ $exists: true });
    const forms = filter.mycashback_linked_ids.$in.map((form) =>
      typeof form === 'string'
        ? `text:${form}`
        : `oid:${(form as Types.ObjectId).toHexString()}`,
    );
    expect(forms.sort()).toEqual(
      [`oid:${HEX1}`, `oid:${HEX2}`, `text:${HEX1}`, `text:${HEX2}`].sort(),
    );
    // A hint to a missing index fails loudly instead of scanning silently.
    expect(options).toEqual({
      projection: { mycashback_linked_ids: 1 },
      hint: 'uniq_user_mycashback_linked_id',
      maxTimeMS: 99,
    });
    expect(entries).toHaveLength(3);
  });

  it('given no row ids > then it asks Mongo nothing', async () => {
    const { db, calls } = recordingDb();
    expect(await mongoReads(db).linkEntriesHolding([])).toEqual([]);
    expect(calls).toEqual([]);
  });

  it.each([
    ['users', 'mycashback_linked_ids', 'allLinkEntries'],
    ['withdraws', 'mycashback_id', 'allWithdrawReferences'],
  ] as const)(
    'given the preflight read of %s > then arrays and stray values are both returned, and only that field is read',
    async (collection, field, method) => {
      const { db, calls } = recordingDb({
        find: {
          [collection]: [
            { [field]: [new Types.ObjectId(HEX1), new Types.ObjectId(HEX2)] },
            { [field]: 'stray' },
          ],
        },
      });
      const entries = await mongoReads(db, 7, 70)[method]();
      expect(entries).toHaveLength(3);
      expect(calls).toEqual([
        {
          collection,
          op: 'find',
          args: [
            {
              $or: [
                { [`${field}.0`]: { $exists: true } },
                {
                  [field]: {
                    $exists: true,
                    $not: { $type: 'array' },
                    $ne: null,
                  },
                },
              ],
            },
            { projection: { [field]: 1 }, maxTimeMS: 70 },
          ],
        },
      ]);
    },
  );

  it('given the rows check > then it counts _ids that are not ObjectIds', async () => {
    const { db, calls } = recordingDb({ counts: [4] });
    expect(await mongoReads(db, 5, 50).nonObjectIdRows()).toBe(4);
    expect(calls).toEqual([
      {
        collection: 'usermycashbacks',
        op: 'countDocuments',
        args: [{ _id: { $not: { $type: 'objectId' } } }, { maxTimeMS: 50 }],
      },
    ]);
  });

  it('given the default caps > then each read over the whole collection gets longer than a read of one batch', async () => {
    const { db, calls } = recordingDb();
    const reads = mongoReads(db);
    await reads.rowBatch(null, 5);
    await reads.nonObjectIdRows();
    await reads.allLinkEntries();
    await reads.allWithdrawReferences();
    await reads.passwordsRemaining();
    await reads.fieldCensus();
    const caps = calls.map((call) => {
      const options = call.args[call.args.length - 1] as { maxTimeMS: number };
      return options.maxTimeMS;
    });
    const [perBatch, ...wholeCollection] = caps;
    expect(perBatch).toBe(120_000);
    expect(wholeCollection).toHaveLength(5);
    for (const cap of wholeCollection) {
      expect(cap).toBe(600_000);
    }
  });

  it('given eligible ids > then "still has identity" is any strip field present, not null and not empty', async () => {
    const { db, calls } = recordingDb({ counts: [6] });
    expect(await mongoReads(db).rowsWithIdentity([HEX1, HEX2])).toBe(6);
    const [filter] = calls[0].args as [
      { _id: { $in: Types.ObjectId[] }; $or: Record<string, unknown>[] },
    ];
    expect(Object.keys(filter).sort()).toEqual(['$or', '_id']);
    expect(filter._id.$in.map((id) => id.toHexString())).toEqual([HEX1, HEX2]);
    expect([...filter.$or].sort(byJson)).toEqual(
      FOUNDER_STRIP.map(present).sort(byJson),
    );
  });

  it('given the census > then it is one read-only aggregate over the collection, under the whole-collection time cap, folded into name counts', async () => {
    const { db, calls } = recordingDb({
      aggregate: [
        {
          top: [
            { _id: 'email', n: 5 },
            { _id: 'mobile', n: 2 },
          ],
          balance: [{ _id: 'amount', n: 9 }],
          metadata: [],
          flags: [{ _id: 'other', n: 1 }],
        },
      ],
    });
    const census = await mongoReads(db, 7, 70).fieldCensus();
    expect(census).toEqual({
      top: { email: 5, mobile: 2 },
      balance: { amount: 9 },
      metadata: {},
      flags: { other: 1 },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      collection: 'usermycashbacks',
      op: 'aggregate',
    });
    const [pipeline, options] = calls[0].args as [
      Array<{ $facet?: Record<string, unknown[]> }>,
      unknown,
    ];
    expect(pipeline).toHaveLength(1);
    expect(Object.keys(pipeline[0].$facet ?? {}).sort()).toEqual([
      'balance',
      'flags',
      'metadata',
      'top',
    ]);
    // Names only: nothing in it can write, and nothing returns a value.
    const text = JSON.stringify(pipeline);
    expect(text).not.toContain('$out');
    expect(text).not.toContain('$merge');
    expect(options).toEqual({ maxTimeMS: 70 });
  });

  it('given an empty collection > then the census is empty, not an error', async () => {
    const { db } = recordingDb({ aggregate: [] });
    expect(await mongoReads(db).fieldCensus()).toEqual({
      top: {},
      balance: {},
      metadata: {},
      flags: {},
    });
  });

  it('given eligible ids > then the buyer id check counts, in those rows, a buyer id that is "tmn." and digits, in any case, unless it has exactly 32 digits, which is a hash', async () => {
    const { db, calls } = recordingDb({ counts: [2] });
    expect(await mongoReads(db, 5).buyerIdsCarryingPhone([HEX1, HEX2])).toBe(2);
    const [filter, options] = calls[0].args as [
      {
        _id: { $in: Types.ObjectId[] };
        buyerId: { $regex: string; $options: string };
      },
      unknown,
    ];
    expect(calls[0].op).toBe('countDocuments');
    expect(Object.keys(filter).sort()).toEqual(['_id', 'buyerId']);
    expect(filter._id.$in.map((id) => id.toHexString())).toEqual([HEX1, HEX2]);
    // Written out, not read from the helper: a hashed id (32 digits) is left out,
    // and the padding is `\s` plus every other character JavaScript's `trim()`
    // strips, because MongoDB's `\s` knows only the six ASCII ones. The code
    // points are listed by hand, not as escapes (an editor can turn those into
    // invisible characters).
    const padding = `[\\s${String.fromCharCode(
      0x00a0,
      0x1680,
      0x2000,
      0x2001,
      0x2002,
      0x2003,
      0x2004,
      0x2005,
      0x2006,
      0x2007,
      0x2008,
      0x2009,
      0x200a,
      0x2028,
      0x2029,
      0x202f,
      0x205f,
      0x3000,
      0xfeff,
    )}]`;
    expect(filter.buyerId).toEqual({
      $regex: `^${padding}*(?:tmn)\\.(?!\\d{32}${padding}*(?![\\s\\S]))\\d+${padding}*(?![\\s\\S])`,
      $options: 'i',
    });
    expect(options).toEqual({ maxTimeMS: 5 });
  });

  it('given no eligible ids > then the buyer id check asks nothing', async () => {
    const { db, calls } = recordingDb();
    expect(await mongoReads(db).buyerIdsCarryingPhone([])).toBe(0);
    expect(calls).toEqual([]);
  });

  it('given a span of rows > then the password count is bounded by _id and looks at the password field only', async () => {
    const { db, calls } = recordingDb({ counts: [2, 5] });
    const reads = mongoReads(db, 11, 110);
    expect(await reads.passwordsInSpan(HEX1, HEX2)).toBe(2);
    expect(await reads.passwordsRemaining()).toBe(5);
    const [{ _id, $or }, spanOptions] = calls[0].args as [
      { _id: { $gt: Types.ObjectId; $lte: Types.ObjectId }; $or: unknown[] },
      unknown,
    ];
    expect(_id.$gt.toHexString()).toBe(HEX1);
    expect(_id.$lte.toHexString()).toBe(HEX2);
    expect($or).toEqual([present('withdrawalPassword')]);
    expect(spanOptions).toEqual({ maxTimeMS: 11 });
    // The recount covers the whole collection, so it gets the longer cap.
    expect(calls[1].args).toEqual([
      { $or: [present('withdrawalPassword')] },
      { maxTimeMS: 110 },
    ]);
  });

  it('given the first span > then it has no lower bound', async () => {
    const { db, calls } = recordingDb();
    await mongoReads(db).passwordsInSpan(null, HEX2);
    const [{ _id }] = calls[0].args as [{ _id: Record<string, unknown> }];
    expect(Object.keys(_id)).toEqual(['$lte']);
  });

  it('given linked ids > then "no identity left" needs every strip field null, empty or missing, counted in chunks', async () => {
    const ids = Array.from({ length: 2500 }, (_, n) =>
      (0xa1b2c3 * 4096 + n).toString(16).padStart(24, '0'),
    );
    const { db, calls } = recordingDb({ counts: [1, 2, 3] });
    expect(await mongoReads(db).linkedRowsWithoutIdentity(ids)).toBe(6);
    expect(calls.map((call) => call.op)).toEqual([
      'countDocuments',
      'countDocuments',
      'countDocuments',
    ]);
    const [filter] = calls[0].args as [
      { _id: { $in: unknown[] }; $and: Record<string, unknown>[] },
    ];
    expect(filter._id.$in).toHaveLength(1000);
    expect([...filter.$and].sort(byJson)).toEqual(
      FOUNDER_STRIP.map(blankField).sort(byJson),
    );
    expect(
      (calls[2].args[0] as { _id: { $in: unknown[] } })._id.$in,
    ).toHaveLength(500);
  });

  it('given no linked ids > then nothing is asked', async () => {
    const { db, calls } = recordingDb();
    expect(await mongoReads(db).linkedRowsWithoutIdentity([])).toBe(0);
    expect(calls).toEqual([]);
  });

  it('given eligible ids > then the strip write is bounded by id, the money guard and "still has identity", and unsets the personal fields only', async () => {
    const { db, calls } = recordingDb();
    const result = await mongoWrites(db, 21).stripIdentity([HEX1, HEX2]);
    expect(result).toEqual({ matched: 3, modified: 2 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      collection: 'usermycashbacks',
      op: 'updateMany',
    });
    const [filter, update, options] = calls[0].args as [
      {
        _id: { $in: Types.ObjectId[] };
        $expr: unknown;
        $or: Record<string, unknown>[];
      },
      { $unset: Record<string, string> },
      Record<string, unknown>,
    ];
    expect(Object.keys(filter).sort()).toEqual(['$expr', '$or', '_id']);
    expect(filter._id.$in.map((id) => id.toHexString())).toEqual([HEX1, HEX2]);
    // Mongo re-checks "holds no money" at write time, whatever was read earlier.
    expect(filter.$expr).toEqual(NO_MONEY_GUARD.$expr);
    expect([...filter.$or].sort(byJson)).toEqual(
      FOUNDER_STRIP.map(present).sort(byJson),
    );
    expect(Object.keys(update)).toEqual(['$unset']);
    expect(Object.keys(update.$unset).sort()).toEqual(
      [...FOUNDER_STRIP].sort(),
    );
    expect(Object.values(update.$unset).every((value) => value === '')).toBe(
      true,
    );
    for (const protectedPath of [
      '_id',
      'buyerId',
      'buyerToken',
      'balance',
      'publisherId',
      'createdAt',
      'updatedAt',
      'withdrawalPassword',
    ]) {
      expect(Object.keys(update.$unset)).not.toContain(protectedPath);
    }
    expect(options).toEqual({ maxTimeMS: 21 });
  });

  it('given a span > then the password write unsets the password only, on every row of the span that carries one', async () => {
    const { db, calls } = recordingDb();
    const result = await mongoWrites(db, 21).clearPasswords(HEX1, HEX2);
    expect(result).toEqual({ matched: 3, modified: 2 });
    const [filter, update, options] = calls[0].args as [
      { _id: Record<string, Types.ObjectId>; $or: unknown[] },
      unknown,
      unknown,
    ];
    expect(Object.keys(filter).sort()).toEqual(['$or', '_id']);
    expect(filter.$or).toEqual([present('withdrawalPassword')]);
    expect(update).toEqual({ $unset: { withdrawalPassword: '' } });
    expect(options).toEqual({ maxTimeMS: 21 });
  });

  it('given every adapter call > then only find, countDocuments, aggregate and updateMany are ever used', async () => {
    const { db, calls } = recordingDb();
    const reads = mongoReads(db);
    await reads.rowBatch(null, 5);
    await reads.linkEntriesHolding([HEX1]);
    await reads.allLinkEntries();
    await reads.allWithdrawReferences();
    await reads.nonObjectIdRows();
    await reads.fieldCensus();
    await reads.rowsWithIdentity([HEX1]);
    await reads.buyerIdsCarryingPhone([HEX1]);
    await reads.passwordsInSpan(null, HEX1);
    await reads.passwordsRemaining();
    await reads.linkedRowsWithoutIdentity([HEX1]);
    const writes = mongoWrites(db);
    await writes.stripIdentity([HEX1]);
    await writes.clearPasswords(null, HEX1);
    expect(new Set(calls.map((call) => call.op))).toEqual(
      new Set(['find', 'countDocuments', 'aggregate', 'updateMany']),
    );
    expect(
      calls.filter((call) => call.op === 'updateMany').map((c) => c.collection),
    ).toEqual(['usermycashbacks', 'usermycashbacks']);
  });

  it('given a dry run > then no write port is built at all, and apply builds one', () => {
    const { db } = recordingDb();
    const dry = buildPorts(db, parseMinimiseOptions([]));
    expect(dry.writes).toBeNull();
    expect(Object.keys(dry.reads)).not.toContain('stripIdentity');
    expect(Object.keys(dry.reads)).not.toContain('clearPasswords');
    const apply = buildPorts(db, parseMinimiseOptions(['--apply']));
    expect(Object.keys(apply.writes ?? {}).sort()).toEqual([
      'clearPasswords',
      'stripIdentity',
    ]);
  });

  it('given --scan-timeout-sec > then the reads over the whole collection get it and the reads of one batch keep theirs', async () => {
    const { db, calls } = recordingDb();
    const { reads } = buildPorts(
      db,
      parseMinimiseOptions(['--scan-timeout-sec=90']),
    );
    await reads.rowBatch(null, 5);
    await reads.nonObjectIdRows();
    await reads.passwordsRemaining();
    const caps = calls.map(
      (call) =>
        (call.args[call.args.length - 1] as { maxTimeMS: number }).maxTimeMS,
    );
    expect(caps).toEqual([120_000, 90_000, 90_000]);
  });

  it('given the money guard > then it is a single $expr', () => {
    expect(Object.keys(NO_MONEY_GUARD)).toEqual(['$expr']);
  });

  it('given the money guard > then it is exactly the text that was proved on a real server', () => {
    // CI cannot run this expression: only the real-Mongo spec evaluates it, and
    // CI skips that. So the text is pinned here. Any edit, however small, fails
    // this test until the real-Mongo spec has been run against the edit and
    // this copy is updated in the same change.
    expect(NO_MONEY_GUARD).toEqual({
      $expr: {
        $and: [
          { $in: [{ $type: '$balance' }, ['missing', 'null', 'array']] },
          {
            $eq: [
              {
                $size: {
                  $filter: {
                    input: {
                      $cond: [{ $isArray: '$balance' }, '$balance', []],
                    },
                    as: 'entry',
                    cond: {
                      $not: [
                        {
                          $and: [
                            { $eq: [{ $type: '$$entry' }, 'object'] },
                            { $eq: ['$$entry.amount', 0] },
                          ],
                        },
                      ],
                    },
                  },
                },
              },
              0,
            ],
          },
        ],
      },
    });
  });
});

describe('minimise-usermycashbacks: the command line', () => {
  const URI =
    'mongodb://app:s3cr3t%2Fpw@mongodb.railway.internal:27017/gogocash';
  const BARE_URI = 'mongodb://app:s3cr3t%2Fpw@mongodb.railway.internal:27017';
  const LABEL = 'mongodb.railway.internal:27017/gogocash';
  const BARE_LABEL = 'mongodb.railway.internal:27017/test';
  const BACKUP = 'snapshot-2026-11-16T0300Z';
  const ENV = { MONGO_URI: URI, RAILWAY_ENVIRONMENT_NAME: 'production' };
  const APPLY = [
    '--apply',
    `--confirm-target=${LABEL}`,
    '--confirm-environment=production',
    `--confirm-backup=${BACKUP}`,
  ];
  // One unlinked row that holds no money and carries data: the smallest run
  // that reaches both writes. The counts feed, in order: the rows check, the
  // identity count, the buyer id count, the password count and (apply only) the
  // password recount.
  const ONE_ROW = (recount: number) => ({
    find: {
      usermycashbacks: [
        { _id: new Types.ObjectId('65a1b2c3d4e5f60718293a4b'), balance: [] },
      ],
    },
    counts: [0, 1, 0, 1, recount],
  });

  function cli(
    argv: string[],
    options: {
      env?: { MONGO_URI?: string; RAILWAY_ENVIRONMENT_NAME?: string };
      seed?: Parameters<typeof recordingDb>[0];
      connectError?: Error;
    } = {},
  ) {
    const { db, calls } = recordingDb(options.seed);
    const out: string[] = [];
    const err: string[] = [];
    const stats = { connects: 0, closes: 0 };
    const databases: Array<string | null> = [];
    const code = () =>
      runMinimiseCli(argv, options.env ?? ENV, {
        connect: async (_uri, database) => {
          stats.connects += 1;
          databases.push(database);
          if (options.connectError) throw options.connectError;
          return {
            db,
            close: async () => {
              stats.closes += 1;
            },
          };
        },
        out: (line) => out.push(line),
        err: (line) => err.push(line),
      });
    const writesIn = () => calls.filter((call) => call.op === 'updateMany');
    return { code, out, err, calls, stats, databases, writesIn };
  }

  it('given --help > then it prints the usage and never connects', async () => {
    const run = cli(['--help']);
    expect(await run.code()).toBe(0);
    expect(run.stats.connects).toBe(0);
    const usage = run.out.join('\n');
    expect(usage).toBe(USAGE);
    for (const word of [
      '--apply',
      '--dry-run',
      '--database',
      '--confirm-target',
      '--confirm-environment',
      '--confirm-backup',
      '--max-batches',
      'dry run',
    ]) {
      expect(usage).toContain(word);
    }
  });

  it.each([
    ['an unknown flag', ['--aply'], ENV, /Unknown argument/],
    [
      'a connection string passed as an argument',
      [URI],
      ENV,
      /Unknown argument/,
    ],
    ['no MONGO_URI', [], {}, /MONGO_URI/],
    [
      'a URI that is not a Mongo URI',
      [],
      { MONGO_URI: 'not-a-uri' },
      /MONGO_URI/,
    ],
    [
      'a --database that conflicts with the URI',
      ['--database=test'],
      ENV,
      /conflicts/,
    ],
  ])(
    'given %s > then it exits 2 without connecting, and shows no credential',
    async (_name, argv, env, message) => {
      const run = cli(argv, { env });
      expect(await run.code()).toBe(2);
      expect(run.stats.connects).toBe(0);
      const text = run.err.join('\n');
      expect(text).toMatch(message);
      expect(text).not.toContain('s3cr3t');
      // No URI that carries a user name is ever echoed. (The scheme alone may
      // appear: a refusal can say what kind of URI it wanted.)
      expect(text).not.toMatch(/mongodb(\+srv)?:\/\/[^\s]*@/);
    },
  );

  it('given --apply with no confirmations > then it exits 2 naming the target, and never connects', async () => {
    const run = cli(['--apply']);
    expect(await run.code()).toBe(2);
    expect(run.stats.connects).toBe(0);
    expect(run.err.join('\n')).toContain(`--confirm-target=${LABEL}`);
  });

  it('given --apply with the wrong target > then it exits 2 and never connects', async () => {
    const run = cli([
      '--apply',
      '--confirm-target=mongodb.railway.internal:27017/preview',
      '--confirm-environment=production',
      `--confirm-backup=${BACKUP}`,
    ]);
    expect(await run.code()).toBe(2);
    expect(run.stats.connects).toBe(0);
  });

  it('given --apply with the target but no environment confirmation > then it exits 2 naming the environment, and never connects', async () => {
    const run = cli([
      '--apply',
      `--confirm-target=${LABEL}`,
      `--confirm-backup=${BACKUP}`,
    ]);
    expect(await run.code()).toBe(2);
    expect(run.stats.connects).toBe(0);
    expect(run.err.join('\n')).toContain('--confirm-environment=production');
  });

  it('given --apply typed for preview but run in production > then it exits 2 and never connects', async () => {
    const run = cli([
      '--apply',
      `--confirm-target=${LABEL}`,
      '--confirm-environment=preview',
      `--confirm-backup=${BACKUP}`,
    ]);
    expect(await run.code()).toBe(2);
    expect(run.stats.connects).toBe(0);
  });

  it('given --apply outside a Railway container > then it exits 2 and never connects', async () => {
    const run = cli(APPLY, { env: { MONGO_URI: URI } });
    expect(await run.code()).toBe(2);
    expect(run.stats.connects).toBe(0);
    expect(run.err.join('\n')).toContain('RAILWAY_ENVIRONMENT_NAME');
  });

  it('given --apply with the target and the environment but no backup > then it exits 2 and never connects', async () => {
    const run = cli([
      '--apply',
      `--confirm-target=${LABEL}`,
      '--confirm-environment=production',
    ]);
    expect(await run.code()).toBe(2);
    expect(run.stats.connects).toBe(0);
    expect(run.err.join('\n')).toContain('--confirm-backup');
  });

  it('given a dry run > then it connects, reads, writes nothing and prints a counts-only report', async () => {
    const run = cli([], { seed: ONE_ROW(0) });
    expect(await run.code()).toBe(0);
    expect(run.stats).toEqual({ connects: 1, closes: 1 });
    expect(run.databases).toEqual([null]);
    expect(run.writesIn()).toEqual([]);
    const text = run.out.join('\n');
    expect(text).toContain('DRY RUN (writes nothing)');
    expect(text).toContain(LABEL);
    expect(text).toContain('"mode": "dry-run"');
    expect(text).not.toContain('s3cr3t');
    expect(text).not.toContain('65a1b2c3d4e5f60718293a4b');
  });

  it('given a dry run on a URI that names no database > then it says so and how to name one, and uses the driver default', async () => {
    const run = cli([], { env: { MONGO_URI: BARE_URI }, seed: ONE_ROW(0) });
    expect(await run.code()).toBe(0);
    expect(run.databases).toEqual([null]);
    const text = run.out.join('\n');
    expect(text).toContain('(driver default)');
    expect(text).toContain('--database=');
  });

  it('given a dry run with --database on a URI that names none > then the connection is opened on that database', async () => {
    const run = cli(['--database=test'], {
      env: { MONGO_URI: BARE_URI },
      seed: ONE_ROW(0),
    });
    expect(await run.code()).toBe(0);
    expect(run.databases).toEqual(['test']);
    expect(run.out.join('\n')).toContain(BARE_LABEL);
  });

  it('given apply on a URI that names no database > then --database and the label built from it open the gate', async () => {
    const run = cli(
      [
        '--apply',
        '--database=test',
        `--confirm-target=${BARE_LABEL}`,
        '--confirm-environment=production',
        `--confirm-backup=${BACKUP}`,
      ],
      { env: { ...ENV, MONGO_URI: BARE_URI }, seed: ONE_ROW(0) },
    );
    expect(await run.code()).toBe(0);
    expect(run.databases).toEqual(['test']);
    expect(run.writesIn()).toHaveLength(2);
  });

  it('given a dry run with both flags > then the dry run wins and nothing is written', async () => {
    const run = cli([...APPLY, '--dry-run'], { seed: ONE_ROW(0) });
    expect(await run.code()).toBe(0);
    expect(run.writesIn()).toEqual([]);
    expect(run.out.join('\n')).toContain('DRY RUN');
  });

  it('given apply with the target, the environment and a backup reference > then it writes, says which backup, and exits 0', async () => {
    const run = cli(APPLY, { seed: ONE_ROW(0) });
    expect(await run.code()).toBe(0);
    expect(run.stats).toEqual({ connects: 1, closes: 1 });
    expect(run.writesIn().map((call) => call.collection)).toEqual([
      'usermycashbacks',
      'usermycashbacks',
    ]);
    const text = run.out.join('\n');
    expect(text).toContain('APPLY (writes)');
    expect(text).toContain(BACKUP);
    expect(text).toContain('"mode": "apply"');
    expect(text).not.toContain('s3cr3t');
  });

  it('given a withdrawal password still present after a complete apply > then it exits 3 and says so', async () => {
    const run = cli(APPLY, { seed: ONE_ROW(2) });
    expect(await run.code()).toBe(3);
    expect(run.stats.closes).toBe(1);
    expect(run.err.join('\n')).toMatch(/withdrawal password/);
  });

  it('given a link entry that cannot be read > then it exits 3, writes nothing and still closes the connection', async () => {
    const run = cli(APPLY, {
      seed: {
        find: { users: [{ mycashback_linked_ids: ['junk'] }] },
      },
    });
    expect(await run.code()).toBe(3);
    expect(run.writesIn()).toEqual([]);
    expect(run.stats).toEqual({ connects: 1, closes: 1 });
    expect(run.err.join('\n')).toMatch(/cannot be read/);
  });

  it('given a stored field the schema does not declare > then a dry run exits 3 and names it', async () => {
    const run = cli([], {
      seed: {
        aggregate: [
          {
            top: [{ _id: 'mobile', n: 4 }],
            balance: [],
            metadata: [],
            flags: [],
          },
        ],
      },
    });
    expect(await run.code()).toBe(3);
    expect(run.writesIn()).toEqual([]);
    expect(run.err.join('\n')).toContain('mobile');
    expect(run.out.join('\n')).toContain('"undeclared_fields"');
  });

  it('given a stored field the schema does not declare > then apply exits 3 before writing and still closes the connection', async () => {
    const run = cli(APPLY, {
      seed: {
        aggregate: [
          {
            top: [],
            balance: [{ _id: 'pending', n: 4 }],
            metadata: [],
            flags: [],
          },
        ],
      },
    });
    expect(await run.code()).toBe(3);
    expect(run.writesIn()).toEqual([]);
    expect(run.stats).toEqual({ connects: 1, closes: 1 });
    expect(run.err.join('\n')).toContain('balance.pending');
  });

  it('given a failure that quotes the URI > then the credentials are redacted and it exits 1', async () => {
    const run = cli([], {
      connectError: new Error(`connection to ${URI} refused (app:s3cr3t%2Fpw)`),
    });
    expect(await run.code()).toBe(1);
    const text = run.err.join('\n');
    expect(text).toContain('<redacted>');
    expect(text).not.toContain('s3cr3t');
    expect(text).not.toContain('app:');
    expect(run.stats.closes).toBe(0);
  });
});

describe('minimise-usermycashbacks: the connection', () => {
  // The audit scripts read from a secondary. This one must not: a link written
  // a moment ago has to be visible, and a strip must be acknowledged by a
  // majority before it is reported. The command line builds its connection from
  // exactly these options.
  it('given no database > then it reads from the primary and writes with majority', () => {
    expect(connectionOptions(null)).toEqual({
      appName: 'minimise-usermycashbacks',
      readPreference: 'primary',
      writeConcern: { w: 'majority' },
    });
  });

  it('given a database > then it is added and nothing else changes', () => {
    expect(connectionOptions('test')).toEqual({
      appName: 'minimise-usermycashbacks',
      readPreference: 'primary',
      writeConcern: { w: 'majority' },
      dbName: 'test',
    });
  });
});
