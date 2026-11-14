import mongoose from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import {
  NO_MONEY_GUARD,
  UnsafeStateError,
  classifyBalance,
  mongoReads,
  mongoWrites,
  parseMinimiseOptions,
  runMinimise,
} from '../../scripts/minimise-usermycashbacks';
import { UserSchema } from '../user/schemas/user.schema';

/**
 * #2229 on a REAL replica set. The unit spec proves the decisions with in-memory
 * ports; this proves what Mongo makes of the queries behind them: an array
 * balance, `$expr` as a write guard, a link stored three ways, `$nin` on a
 * missing field, the partial index, and a stale read racing a write.
 *
 * Every expectation below comes from how a fixture row was BUILT, not from
 * running the code under test. Skipped unless QA_LOCAL_MONGO_URI is a loopback
 * replica set, like the other *.mongo.spec.ts suites (CI sets none). Run it with
 * `npm run test:mongo -w gogocash-api -- src/pdpa/minimise-usermycashbacks.mongo.spec.ts`.
 * It runs in its own databases, dropped in afterAll, and touches nothing else.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const suite = baseMongoUri ? describe : describe.skip;

const { ObjectId, Decimal128 } = mongoose.Types;
const { Long } = mongoose.mongo;

const MISSING = Symbol('no such key');
const hex = (n: number) => (0xa1b2c3 * 4096 + n).toString(16).padStart(24, '0');

type Kind = 'eligible' | 'linked' | 'withdrawn' | 'money' | 'unreadable';
type Fixture = {
  n: number;
  label: string;
  balance: unknown;
  kind: Kind;
  /** Is the stored balance provably nothing, whoever else refers to the row? */
  zeroBalance: boolean;
  link?: 'object-id' | 'text' | 'upper-text';
  withdrawal?: 'object-id' | 'text';
  identity?:
    'full' | 'none' | 'blank' | 'phone-only' | 'array-phone' | 'seven-only';
};

const FIXTURES: Fixture[] = [
  // Rows the script may strip.
  {
    n: 1,
    label: 'one zero entry',
    balance: [{ amount: 0, currency: 'THB' }],
    kind: 'eligible',
    zeroBalance: true,
  },
  {
    n: 2,
    label: 'an empty list',
    balance: [],
    kind: 'eligible',
    zeroBalance: true,
    identity: 'none',
  },
  {
    n: 3,
    label: 'no balance key',
    balance: MISSING,
    kind: 'eligible',
    zeroBalance: true,
  },
  {
    n: 4,
    label: 'a null balance',
    balance: null,
    kind: 'eligible',
    zeroBalance: true,
    identity: 'blank',
  },
  {
    n: 5,
    label: 'an Int64 zero',
    balance: [{ amount: Long.fromNumber(0), currency: 'THB' }],
    kind: 'eligible',
    zeroBalance: true,
    identity: 'phone-only',
  },
  {
    n: 6,
    label: 'a negative zero',
    balance: [{ amount: -0, currency: 'THB' }],
    kind: 'eligible',
    zeroBalance: true,
  },
  {
    n: 7,
    label: 'two zero entries',
    balance: [
      { amount: 0, currency: 'THB' },
      { amount: 0, currency: 'USD' },
    ],
    kind: 'eligible',
    zeroBalance: true,
  },
  // A zero the JS reader will not vouch for: it keeps the row, Mongo would not.
  {
    n: 8,
    label: 'a Decimal128 zero',
    balance: [{ amount: Decimal128.fromString('0'), currency: 'THB' }],
    kind: 'unreadable',
    zeroBalance: true,
  },
  // Rows that hold money or cannot be read.
  {
    n: 10,
    label: 'a positive amount',
    balance: [{ amount: 12.5, currency: 'THB' }],
    kind: 'money',
    zeroBalance: false,
  },
  {
    n: 11,
    label: 'a debt',
    balance: [{ amount: -5, currency: 'THB' }],
    kind: 'money',
    zeroBalance: false,
  },
  {
    n: 12,
    label: 'a text amount',
    balance: [{ amount: '0', currency: 'THB' }],
    kind: 'unreadable',
    zeroBalance: false,
  },
  {
    n: 13,
    label: 'a null amount',
    balance: [{ amount: null, currency: 'THB' }],
    kind: 'unreadable',
    zeroBalance: false,
  },
  {
    n: 14,
    label: 'an entry with no amount',
    balance: [{ currency: 'THB' }],
    kind: 'unreadable',
    zeroBalance: false,
  },
  {
    n: 15,
    label: 'NaN',
    balance: [{ amount: Number.NaN, currency: 'THB' }],
    kind: 'unreadable',
    zeroBalance: false,
  },
  {
    n: 16,
    label: 'a balance that is a number',
    balance: 0,
    kind: 'unreadable',
    zeroBalance: false,
  },
  {
    n: 17,
    label: 'a balance that is one object',
    balance: { amount: 0 },
    kind: 'unreadable',
    zeroBalance: false,
  },
  {
    n: 18,
    label: 'a balance that is text',
    balance: '0',
    kind: 'unreadable',
    zeroBalance: false,
  },
  {
    n: 19,
    label: 'a bare number entry',
    balance: [5],
    kind: 'unreadable',
    zeroBalance: false,
  },
  {
    n: 20,
    label: 'a nested list entry',
    balance: [[{ amount: 0 }]],
    kind: 'unreadable',
    zeroBalance: false,
  },
  {
    n: 21,
    label: 'a zero beside a positive amount',
    balance: [{ amount: 0 }, { amount: 3 }],
    kind: 'money',
    zeroBalance: false,
  },
  // Rows somebody refers to, with nothing in their balance.
  {
    n: 22,
    label: 'linked by ObjectId',
    balance: [],
    kind: 'linked',
    zeroBalance: true,
    link: 'object-id',
  },
  {
    n: 23,
    label: 'linked by lower-case text',
    balance: [],
    kind: 'linked',
    zeroBalance: true,
    link: 'text',
  },
  {
    n: 24,
    label: 'linked by upper-case text',
    balance: [],
    kind: 'linked',
    zeroBalance: true,
    link: 'upper-text',
  },
  {
    n: 25,
    label: 'named by a withdrawal as an ObjectId',
    balance: [],
    kind: 'withdrawn',
    zeroBalance: true,
    withdrawal: 'object-id',
  },
  {
    n: 26,
    label: 'named by a withdrawal as text',
    balance: [],
    kind: 'withdrawn',
    zeroBalance: true,
    withdrawal: 'text',
  },
  // Linked and holding money: kept for both reasons.
  {
    n: 27,
    label: 'linked and positive',
    balance: [{ amount: 9, currency: 'THB' }],
    kind: 'linked',
    zeroBalance: false,
    link: 'object-id',
  },
  // Arrays where a string belongs: a value beside an empty string must not hide.
  {
    n: 28,
    label: 'a phone number stored as a list beside an empty string',
    balance: [],
    kind: 'eligible',
    zeroBalance: true,
    identity: 'array-phone',
  },
  {
    n: 29,
    label: 'a withdrawal password stored as a list beside an empty string',
    balance: [],
    kind: 'eligible',
    zeroBalance: true,
  },
  // A row whose only personal data is among the seven fields the founder added
  // on 13 Nov 2026: with the old strip list it had nothing to remove.
  {
    n: 30,
    label: 'only a note, a gender and the social handles',
    balance: [],
    kind: 'eligible',
    zeroBalance: true,
    identity: 'seven-only',
  },
];

// A MyCashBack buyer id is "tmn." plus the member's phone (the repository says
// so: transactions.service.ts, #5341). The default below is that shape. These
// are the ones that are not, or that only look different: the phone survives in
// the first three of the eligible rows however the strip goes.
const BUYER_ID: Record<number, { id: string; phone: boolean }> = {
  2: { id: 'BUYER-2', phone: false },
  3: { id: 'TMN.66812345003', phone: true },
  4: { id: ' tmn.0812345004 ', phone: true },
  5: { id: 'tmn.', phone: false },
  6: { id: 'tmn.abc', phone: false },
  // The shape of a phone id with a hash inside (32 digits): no phone survives
  // in it, so it is not counted (#2229 decision 1, the keyed-hash migration).
  7: { id: `tmn.${'7'.repeat(32)}`, phone: false },
  // Padded with white space that only JavaScript's `\s` knows (a no-break space,
  // a byte order mark). The phone is still in the id, and a server filter that
  // says only `\s` would not count it, so the founder's "phones left" number would
  // read 0 with the phone still there (#2229, privacy review). Built from code
  // points: an escape can be turned into an invisible character by an editor.
  28: { id: `${String.fromCharCode(0x00a0)}tmn.0812345028`, phone: true },
  29: { id: `tmn.0812345029${String.fromCharCode(0xfeff)}`, phone: true },
};
const buyerIdOf = (n: number) =>
  BUYER_ID[n]?.id ?? `tmn.0812345${String(n).padStart(3, '0')}`;
const phoneInBuyerId = (n: number) => BUYER_ID[n]?.phone ?? true;

// Every shape of stored password, one per row in turn.
const PASSWORDS: unknown[] = [
  `$2b$10$${'a'.repeat(53)}`,
  'd41d8cd98f00b204e9800998ecf8427e',
  'hunter2',
  '',
  null,
  MISSING,
  12345,
  { legacy: true },
  ' ',
];
const PASSWORD_OVERRIDE: Record<number, unknown> = {
  29: [`$2b$10$${'b'.repeat(53)}`, ''],
};
const passwordOf = (n: number) =>
  n in PASSWORD_OVERRIDE
    ? PASSWORD_OVERRIDE[n]
    : PASSWORDS[n % PASSWORDS.length];
const isEmptyPassword = (value: unknown) =>
  value === MISSING || value === null || value === '' || value === undefined;

const isBlank = (value: unknown) =>
  value === undefined || value === null || value === '';

/**
 * The fields the founder has ruled on, written out here and not read from the
 * script: 1 Nov 2026 (name, phone, email, birth date, address, photo) and 13 Nov
 * 2026 (the four social handles, gender, note and bannedNote). It is the unit
 * spec's list again. A row is built here to lose these fields, or to keep them,
 * whatever the script's own table says, so a table that drifts from the decision
 * fails on a real server instead of agreeing with itself.
 */
const FOUNDER_STRIP_FIELDS = [
  'address',
  'bannedNote',
  'city',
  'dateOfBirth',
  'email',
  'facebookIdentity',
  'firstName',
  'gender',
  'instagramIdentity',
  'lastName',
  'lineIdentity',
  'note',
  'phoneNumber',
  'pictureProfile',
  'twitterIdentity',
  'zipCode',
];

function identityOf(fixture: Fixture): Record<string, unknown> {
  const full = {
    firstName: `First${fixture.n}`,
    lastName: `Last${fixture.n}`,
    phoneNumber: `+6680000${fixture.n}`,
    email: `person${fixture.n}@example.test`,
    dateOfBirth: new Date(Date.UTC(1990, 0, 1 + fixture.n)),
    address: `${fixture.n} Example Road`,
    city: `City ${fixture.n}`,
    zipCode: `10${fixture.n}`,
    pictureProfile: `https://img.example.test/${fixture.n}.jpg`,
  };
  const seven = {
    facebookIdentity: `fb-${fixture.n}`,
    instagramIdentity: `ig-${fixture.n}`,
    twitterIdentity: `tw-${fixture.n}`,
    lineIdentity: `line-${fixture.n}`,
    gender: 'F',
    note: `note ${fixture.n}`,
    bannedNote: `banned note ${fixture.n}`,
  };
  switch (fixture.identity ?? 'full') {
    case 'none':
      return {};
    case 'blank':
      return {
        firstName: '',
        lastName: '',
        phoneNumber: '',
        email: '',
        dateOfBirth: null,
        address: '',
        city: '',
        zipCode: '',
        pictureProfile: null,
        facebookIdentity: '',
        instagramIdentity: '',
        twitterIdentity: '',
        lineIdentity: '',
        gender: '',
        note: '',
        bannedNote: '',
      };
    case 'phone-only':
      return { phoneNumber: full.phoneNumber };
    case 'array-phone':
      return { phoneNumber: [full.phoneNumber, ''] };
    case 'seven-only':
      return seven;
    default:
      return { ...full, ...seven };
  }
}

function documentOf(fixture: Fixture): Record<string, unknown> {
  const doc: Record<string, unknown> = {
    _id: new ObjectId(hex(fixture.n)),
    buyerId: buyerIdOf(fixture.n),
    buyerToken: `TOKEN-${fixture.n}`,
    publisherId: new ObjectId(hex(900 + fixture.n)),
    rating: 4,
    banned: false,
    metadata: { currentLanguage: 'th' },
    flags: { hasRequestTNGDToken: false },
    createdAt: new Date('2020-01-01T00:00:00Z'),
    updatedAt: new Date('2021-02-03T04:05:06Z'),
  };
  if (fixture.balance !== MISSING) doc.balance = fixture.balance;
  Object.assign(doc, identityOf(fixture));
  const password = passwordOf(fixture.n);
  if (password !== MISSING) doc.withdrawalPassword = password;
  return doc;
}

const hasIdentity = (doc: Record<string, unknown>) =>
  FOUNDER_STRIP_FIELDS.some((field) => !isBlank(doc[field]));

/**
 * What a stored row must look like after a complete apply, from its original
 * bytes: an eligible row that carried personal data loses exactly those fields;
 * any non-empty password goes; everything else, `updatedAt` included, is as it was.
 */
function expectedAfter(fixture: Fixture, original: Record<string, unknown>) {
  const doc = { ...original };
  if (fixture.kind === 'eligible' && hasIdentity(original)) {
    for (const field of FOUNDER_STRIP_FIELDS) delete doc[field];
  }
  if (!isEmptyPassword(doc.withdrawalPassword)) delete doc.withdrawalPassword;
  return doc;
}

const count = (kind: Kind) => FIXTURES.filter((f) => f.kind === kind).length;
const nonEmptyPasswordRows = FIXTURES.filter(
  (f) => !isEmptyPassword(passwordOf(f.n)),
).length;

suite('minimise-usermycashbacks on a real Mongo (#2229)', () => {
  jest.setTimeout(120_000);

  const database = `minimise_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let db: mongoose.mongo.Db;
  let bareDb: mongoose.mongo.Db;
  let bareConnection: mongoose.Connection;

  const rows = () => db.collection('usermycashbacks');
  const users = () => db.collection('users');
  const snapshot = () => rows().find({}).sort({ _id: 1 }).toArray();

  const link = (fixture: Fixture) =>
    fixture.link === 'object-id'
      ? new ObjectId(hex(fixture.n))
      : fixture.link === 'text'
        ? hex(fixture.n)
        : hex(fixture.n).toUpperCase();

  async function reset() {
    await rows().deleteMany({});
    await rows().insertMany(FIXTURES.map(documentOf));
    await users().deleteMany({});
    await users().insertMany([
      ...FIXTURES.filter((f) => f.link).map((f) => ({
        email: `member-${f.n}@example.test`,
        mycashback_linked_ids: [link(f)],
      })),
      // Users that link nothing, written the three ways the app can.
      { mycashback_linked_ids: [] },
      { mycashback_linked_ids: null },
      { email: 'no-field@example.test' },
    ]);
    const withdraws = db.collection('withdraws');
    await withdraws.deleteMany({});
    await withdraws.insertMany([
      ...FIXTURES.filter((f) => f.withdrawal).map((f) => ({
        mycashback_id: [
          f.withdrawal === 'object-id' ? new ObjectId(hex(f.n)) : hex(f.n),
        ],
      })),
      { mycashback_id: [] },
    ]);
  }

  const applyOptions = (extra: Record<string, unknown> = {}) => ({
    ...parseMinimiseOptions(['--apply']),
    sleepMs: 0,
    ...extra,
  });
  const dryOptions = (extra: Record<string, unknown> = {}) => ({
    ...parseMinimiseOptions([]),
    sleepMs: 0,
    ...extra,
  });
  const runApply = (extra: Record<string, unknown> = {}) =>
    runMinimise({
      reads: mongoReads(db),
      writes: mongoWrites(db),
      options: applyOptions(extra),
    });

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoUri, { autoIndex: false, autoCreate: false })
      .asPromise();
    db = connection.db!;
    // The index the link query relies on, taken from the real User schema so
    // the spec fails if that definition ever changes.
    const found = UserSchema.indexes().find(
      ([key]) => Object.keys(key).join() === 'mycashback_linked_ids',
    );
    expect(found).toBeDefined();
    const [key, options] = found!;
    expect(options).toMatchObject({
      name: 'uniq_user_mycashback_linked_id',
      unique: true,
      partialFilterExpression: { 'mycashback_linked_ids.0': { $exists: true } },
    });
    // Mongoose types its index key more loosely than the driver does.
    await db
      .collection('users')
      .createIndex(
        key as mongoose.mongo.IndexSpecification,
        { ...options } as mongoose.mongo.CreateIndexesOptions,
      );

    bareConnection = await mongoose
      .createConnection(
        localMongoDatabaseUri(baseMongoUri!, `${database}_bare`),
        {
          autoIndex: false,
          autoCreate: false,
        },
      )
      .asPromise();
    bareDb = bareConnection.db!;
    await bareDb.collection('users').insertOne({ mycashback_linked_ids: [] });
  });

  beforeEach(reset);

  afterAll(async () => {
    await db?.dropDatabase();
    await bareDb?.dropDatabase();
    await connection?.close();
    await bareConnection?.close();
  });

  it('given a dry run over the whole fixture > then every stored document is unchanged and the counts match how the rows were built', async () => {
    const before = await snapshot();
    const report = await runMinimise({
      reads: mongoReads(db),
      writes: null,
      options: dryOptions({ batchSize: 4 }),
    });
    expect(await snapshot()).toEqual(before);
    expect(report).toMatchObject({
      mode: 'dry-run',
      complete: true,
      scanned: FIXTURES.length,
      kept: {
        linked: count('linked'),
        withdraw_history: count('withdrawn'),
        money: count('money'),
        unreadable_balance: count('unreadable'),
      },
      eligible: count('eligible'),
      eligible_with_identity: FIXTURES.filter(
        (f) => f.kind === 'eligible' && hasIdentity(documentOf(f)),
      ).length,
      // The phone the strip cannot reach: in the eligible rows, a buyer id that
      // is "tmn." and digits, in any case, with stray spaces ignored.
      eligible_buyer_id_carries_phone: FIXTURES.filter(
        (f) => f.kind === 'eligible' && phoneInBuyerId(f.n),
      ).length,
      undeclared_fields: [],
      identity_stripped: 0,
      withdrawal_password: {
        non_empty_seen: nonEmptyPasswordRows,
        cleared: 0,
        non_empty_after: null,
      },
      linked_rows: FIXTURES.filter((f) => f.link).length,
      ok: true,
    });
  });

  it.each([4, 1000])(
    'given apply in batches of %s > then each row ends exactly as it was built to: eligible rows lose their personal fields, kept rows keep them, every password goes, updatedAt is untouched',
    async (batchSize) => {
      const before = await snapshot();
      const report = await runApply({ batchSize });
      const after = await snapshot();

      expect(after).toHaveLength(FIXTURES.length);
      FIXTURES.forEach((fixture, index) => {
        expect({
          n: fixture.n,
          label: fixture.label,
          doc: after[index],
        }).toEqual({
          n: fixture.n,
          label: fixture.label,
          doc: expectedAfter(fixture, before[index]),
        });
      });
      expect(
        await rows().countDocuments({
          withdrawalPassword: { $nin: [null, ''] },
        }),
      ).toBe(0);
      expect(report).toMatchObject({
        mode: 'apply',
        complete: true,
        scanned: FIXTURES.length,
        identity_stripped: FIXTURES.filter(
          (f) => f.kind === 'eligible' && hasIdentity(documentOf(f)),
        ).length,
        write_guard_rejected: 0,
        withdrawal_password: {
          non_empty_seen: nonEmptyPasswordRows,
          cleared: nonEmptyPasswordRows,
          non_empty_after: 0,
        },
        ok: true,
      });
    },
  );

  it('given a second apply over the first > then not one stored byte changes', async () => {
    await runApply({ batchSize: 5 });
    const settled = await snapshot();
    const second = await runApply({ batchSize: 5 });
    expect(await snapshot()).toEqual(settled);
    expect(second).toMatchObject({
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

  it('given every row handed straight to the strip write > then Mongo itself spares each row whose balance is not provably zero', async () => {
    const before = await snapshot();
    const result = await mongoWrites(db).stripIdentity(
      FIXTURES.map((f) => hex(f.n)),
    );
    const after = await snapshot();
    // The guard knows balances, not links: zero-balance rows that are linked are
    // the orchestrator's to spare. Money and unreadable balances are Mongo's.
    FIXTURES.forEach((fixture, index) => {
      const stripped = fixture.zeroBalance && hasIdentity(before[index]);
      const expected = { ...before[index] };
      if (stripped)
        for (const field of FOUNDER_STRIP_FIELDS) delete expected[field];
      expect({ n: fixture.n, label: fixture.label, doc: after[index] }).toEqual(
        {
          n: fixture.n,
          label: fixture.label,
          doc: expected,
        },
      );
    });
    expect(result.modified).toBe(
      FIXTURES.filter((f) => f.zeroBalance && hasIdentity(documentOf(f)))
        .length,
    );
  });

  it('given every balance shape > then the JS reader and Mongo guard agree, and differ only on a Decimal128 zero, where the JS reader is the stricter', async () => {
    const stored = await snapshot();
    const verdicts = await Promise.all(
      FIXTURES.map(async (fixture, index) => {
        const js = classifyBalance(stored[index].balance);
        const mongoPasses =
          (await rows().countDocuments({
            _id: new ObjectId(hex(fixture.n)),
            ...NO_MONEY_GUARD,
          })) === 1;
        return { n: fixture.n, js, mongoPasses, zero: fixture.zeroBalance };
      }),
    );
    for (const verdict of verdicts) {
      // Mongo passes a row exactly when its balance is provably zero.
      expect({ n: verdict.n, mongoPasses: verdict.mongoPasses }).toEqual({
        n: verdict.n,
        mongoPasses: verdict.zero,
      });
      // The JS reader never vouches for a row Mongo would refuse.
      if (verdict.js === 'none') expect(verdict.mongoPasses).toBe(true);
    }
    expect(
      verdicts.filter((v) => v.mongoPasses && v.js !== 'none').map((v) => v.n),
    ).toEqual([8]);
    expect(
      verdicts.filter((v) => !v.mongoPasses && v.js === 'none').map((v) => v.n),
    ).toEqual([]);
  });

  it('given a balance that turns positive after the rows were read > then the write guard spares the row and the report says so', async () => {
    const reads = mongoReads(db);
    const racing = {
      ...reads,
      rowBatch: async (...args: Parameters<typeof reads.rowBatch>) => {
        const page = await reads.rowBatch(...args);
        await rows().updateOne(
          { _id: new ObjectId(hex(1)) },
          { $set: { balance: [{ amount: 40, currency: 'THB' }] } },
        );
        return page;
      },
    };
    const report = await runMinimise({
      reads: racing,
      writes: mongoWrites(db),
      options: applyOptions(),
    });
    const spared = await rows().findOne({ _id: new ObjectId(hex(1)) });
    expect(spared).toMatchObject(identityOf(FIXTURES[0]));
    expect(report.write_guard_rejected).toBe(1);
    expect(report.ok).toBe(false);
    // The other eligible rows with data were stripped as usual.
    const row7 = await rows().findOne({ _id: new ObjectId(hex(7)) });
    for (const field of FOUNDER_STRIP_FIELDS)
      expect(row7).not.toHaveProperty(field);
  });

  it('given a link written after the preflight > then the per-batch read finds it and the row, which has personal data, is spared', async () => {
    const reads = mongoReads(db);
    let linked = false;
    const racing = {
      ...reads,
      rowBatch: async (...args: Parameters<typeof reads.rowBatch>) => {
        const page = await reads.rowBatch(...args);
        if (!linked) {
          linked = true;
          await users().insertOne({
            email: 'late-linker@example.test',
            mycashback_linked_ids: [new ObjectId(hex(3))],
          });
        }
        return page;
      },
    };
    const report = await runMinimise({
      reads: racing,
      writes: mongoWrites(db),
      options: applyOptions({ batchSize: 1000 }),
    });
    // Row 3 carries personal data, so this proves the row, not only the count.
    expect(await rows().findOne({ _id: new ObjectId(hex(3)) })).toMatchObject(
      identityOf(FIXTURES[2]),
    );
    expect(report.kept.linked).toBe(FIXTURES.filter((f) => f.link).length + 1);
    // Row 1 was never linked: stripped as usual.
    const row1 = await rows().findOne({ _id: new ObjectId(hex(1)) });
    for (const field of FOUNDER_STRIP_FIELDS)
      expect(row1).not.toHaveProperty(field);
  });

  it('given a link written after the counts but before the write > then the last look spares the row', async () => {
    // The per-batch read happens at the top of a batch; the last look happens
    // just before the strip. A link that lands between them is caught by the
    // second, not the first.
    const reads = mongoReads(db);
    let linked = false;
    const racing = {
      ...reads,
      rowsWithIdentity: async (
        ...args: Parameters<typeof reads.rowsWithIdentity>
      ) => {
        const found = await reads.rowsWithIdentity(...args);
        if (!linked) {
          linked = true;
          await users().insertOne({
            email: 'late-linker@example.test',
            mycashback_linked_ids: [new ObjectId(hex(3))],
          });
        }
        return found;
      },
    };
    const report = await runMinimise({
      reads: racing,
      writes: mongoWrites(db),
      options: applyOptions({ batchSize: 1000 }),
    });
    expect(await rows().findOne({ _id: new ObjectId(hex(3)) })).toMatchObject(
      identityOf(FIXTURES[2]),
    );
    expect(report.kept.linked).toBe(FIXTURES.filter((f) => f.link).length + 1);
    expect(report.write_guard_rejected).toBe(0);
    expect(report.ok).toBe(true);
    const row1 = await rows().findOne({ _id: new ObjectId(hex(1)) });
    for (const field of FOUNDER_STRIP_FIELDS)
      expect(row1).not.toHaveProperty(field);
  });

  it('given stored fields the schema does not declare > then a dry run lists them by name and count and is not ok, and apply refuses without writing', async () => {
    await rows().insertMany([
      {
        buyerId: 'tmn.0000000001',
        mobile: '0812345678',
        balance: [{ amount: 0, pending: 100 }],
        metadata: { extra: 1 },
        flags: { other: true },
      },
      {
        buyerId: 'tmn.0000000002',
        mobile: 'x',
        balance: [{ amount: 0, pending: 5 }, { amount: 0 }],
        // A key that is itself a value: counted, never shown.
        '0812345678': 'a key that is a value',
      },
    ]);
    const before = await snapshot();
    const report = await runMinimise({
      reads: mongoReads(db),
      writes: null,
      options: dryOptions(),
    });
    expect(report.undeclared_fields).toEqual([
      { path: 'balance.pending', count: 2 },
      { path: 'flags.other', count: 1 },
      { path: 'metadata.extra', count: 1 },
      { path: 'mobile', count: 2 },
      { path: '(a name that is not a plain identifier)', count: 1 },
    ]);
    expect(report.ok).toBe(false);
    expect(JSON.stringify(report)).not.toContain('0812345678');
    await expect(runApply()).rejects.toThrow(/not in the field table/);
    expect(await snapshot()).toEqual(before);
  });

  it('given nested fields stored in the wrong shape > then the census still runs and finds nothing undeclared', async () => {
    // In a query, `$type: 'object'` also matches a LIST that holds an object, so
    // a nested list once reached `$objectToArray` and crashed the census on a
    // real server. These are the shapes that did it, and their neighbours.
    await rows().insertMany([
      {
        buyerId: 'tmn.0000000005',
        balance: [[{ amount: 0 }]],
        metadata: [{ extra: 1 }],
        flags: 'text',
      },
      {
        buyerId: 'tmn.0000000006',
        balance: { amount: 0 },
        metadata: 5,
        flags: [[{ other: true }]],
      },
      { buyerId: 'tmn.0000000007', balance: 'zero', metadata: null, flags: [] },
    ]);
    const report = await runMinimise({
      reads: mongoReads(db),
      writes: null,
      options: dryOptions(),
    });
    expect(report.undeclared_fields).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('given a null beside a readable link, in a user and in a withdrawal > then the run goes on, counts the nulls, and the linked row is still spared', async () => {
    // A null names no row and the runtime resolver skips it, so it must not stop
    // a run that can read every link that matters. A null is a legal key in the
    // partial unique index, so this is the real shape.
    await users().insertOne({
      email: 'null-beside@example.test',
      mycashback_linked_ids: [new ObjectId(hex(3)), null],
    });
    await db.collection('withdraws').insertOne({ mycashback_id: [null] });
    const report = await runApply();
    expect(report.ignored_null_entries).toBe(2);
    expect(report.ok).toBe(true);
    expect(await rows().findOne({ _id: new ObjectId(hex(3)) })).toMatchObject(
      identityOf(FIXTURES[2]),
    );
  });

  it('given a list in an identity or password field > then it counts as present, and is never read as blank', async () => {
    // Rows 28 and 29 prove the strip and the clear end to end. This is the
    // blank test directly: a list holding a value beside an empty string is not
    // blank, and a row with nothing is.
    const lone = new ObjectId();
    const bare = new ObjectId();
    await rows().insertMany([
      {
        _id: lone,
        buyerId: 'tmn.0000000003',
        phoneNumber: ['+66811111111', ''],
      },
      { _id: bare, buyerId: 'tmn.0000000004' },
    ]);
    const reads = mongoReads(db);
    expect(await reads.linkedRowsWithoutIdentity([lone.toHexString()])).toBe(0);
    expect(await reads.linkedRowsWithoutIdentity([bare.toHexString()])).toBe(1);
    expect(await reads.rowsWithIdentity([lone.toHexString()])).toBe(1);
    expect(await reads.rowsWithIdentity([bare.toHexString()])).toBe(0);
  });

  it('given stray link entries > then the locator queries in the runbook find them', async () => {
    // These are the exact filters the runbook gives an operator to find the
    // entry that stops a run. They list candidates: a link written as hex text is
    // legal and is listed too.
    await users().insertMany([
      {
        email: 'stray-list@example.test',
        mycashback_linked_ids: [new ObjectId(hex(3)), 'junk'],
      },
      { email: 'stray-bare@example.test', mycashback_linked_ids: 'junk-bare' },
    ]);
    await db.collection('withdraws').insertOne({
      note: 'stray-withdraw',
      mycashback_id: [new ObjectId(hex(3)), 'nope'],
    });
    const emails = (docs: Array<Record<string, unknown>>) =>
      docs.map((doc) => doc.email);
    const listed = await users()
      .find(
        {
          mycashback_linked_ids: {
            $elemMatch: { $not: { $type: 'objectId' } },
          },
        },
        { projection: { email: 1 } },
      )
      .toArray();
    expect(emails(listed)).toEqual(
      expect.arrayContaining(['stray-list@example.test']),
    );
    const bare = await users()
      .find(
        {
          mycashback_linked_ids: {
            $exists: true,
            $not: { $type: 'array' },
            $ne: null,
          },
        },
        { projection: { email: 1 } },
      )
      .toArray();
    expect(emails(bare)).toEqual(['stray-bare@example.test']);
    const references = await db
      .collection('withdraws')
      .find(
        { mycashback_id: { $elemMatch: { $not: { $type: 'objectId' } } } },
        { projection: { note: 1 } },
      )
      .toArray();
    expect(references.map((doc) => doc.note)).toContain('stray-withdraw');
  });

  it('given the link read > then it uses the partial unique index through its hint, and cannot without the ".0 exists" term', async () => {
    const seen: unknown[][] = [];
    const spied = {
      collection: (name: string) => {
        const real = db.collection(name);
        if (name !== 'users') return real;
        return new Proxy(real, {
          get(target, prop) {
            if (prop === 'find') {
              return (...args: unknown[]) => {
                seen.push(args);
                return (target.find as (...a: unknown[]) => unknown)(...args);
              };
            }
            const value = Reflect.get(target, prop) as unknown;
            return typeof value === 'function'
              ? (value as (...a: unknown[]) => unknown).bind(target)
              : value;
          },
        });
      },
    } as unknown as mongoose.mongo.Db;
    await mongoReads(spied).linkEntriesHolding(FIXTURES.map((f) => hex(f.n)));
    expect(seen).toHaveLength(1);
    const [filter, options] = seen[0] as [Record<string, unknown>, object];

    const explained = (await users()
      .find(filter, options)
      .explain('executionStats')) as unknown as {
      queryPlanner: { winningPlan: unknown };
      executionStats: { totalKeysExamined: number; totalDocsExamined: number };
    };
    const plan = JSON.stringify(explained.queryPlanner.winningPlan);
    expect(plan).toContain('IXSCAN');
    expect(plan).toContain('uniq_user_mycashback_linked_id');
    expect(plan).not.toContain('COLLSCAN');
    // Only the users that hold a link are touched, never the whole collection.
    expect(explained.executionStats.totalDocsExamined).toBeLessThanOrEqual(
      FIXTURES.filter((f) => f.link).length,
    );

    // A hint does not enforce eligibility: it makes Mongo use the index whether
    // or not the query is inside the partial filter. So the term is proved the
    // way that matters, with the planner choosing for itself. With the term it
    // picks the partial index even unhinted; take the term away and the index is
    // not eligible, and the planner falls back to scanning every user.
    const unhinted = async (query: Record<string, unknown>) =>
      JSON.stringify(
        (
          (await users()
            .find(query, { projection: { mycashback_linked_ids: 1 } })
            .explain('queryPlanner')) as unknown as {
            queryPlanner: { winningPlan: unknown };
          }
        ).queryPlanner.winningPlan,
      );
    const withTerm = await unhinted(filter);
    expect(withTerm).toContain('uniq_user_mycashback_linked_id');
    expect(withTerm).not.toContain('COLLSCAN');
    const { 'mycashback_linked_ids.0': _partial, ...withoutPartialTerm } =
      filter;
    expect(await unhinted(withoutPartialTerm)).toContain('COLLSCAN');
  });

  it('given a users collection with no such index > then the link read fails loudly instead of scanning', async () => {
    await expect(
      mongoReads(bareDb).linkEntriesHolding([hex(1)]),
    ).rejects.toThrow();
  });

  it('given a stray link entry > then the run stops and no stored byte changes', async () => {
    await users().insertOne({ mycashback_linked_ids: ['junk'] });
    const before = await snapshot();
    await expect(runApply()).rejects.toThrow(UnsafeStateError);
    expect(await snapshot()).toEqual(before);
  });

  it('given a readable link stored as a bare value, not a list > then the row it names is still spared', async () => {
    // Sparing the row is the safe reading of a link written in the wrong shape.
    await users().insertOne({ mycashback_linked_ids: hex(1) });
    const before = await rows().findOne({ _id: new ObjectId(hex(1)) });
    const report = await runApply();
    const after = await rows().findOne({ _id: new ObjectId(hex(1)) });
    expect(after).toMatchObject(identityOf(FIXTURES[0]));
    expect(before).toHaveProperty('email');
    expect(report.kept.linked).toBe(FIXTURES.filter((f) => f.link).length + 1);
  });

  it('given a link stored as a bare value that is not an id > then the run stops and no stored byte changes', async () => {
    await users().insertOne({ mycashback_linked_ids: 'junk' });
    const before = await snapshot();
    await expect(runApply()).rejects.toThrow(UnsafeStateError);
    expect(await snapshot()).toEqual(before);
  });

  it('given a row whose _id is text > then the run stops and no stored byte changes', async () => {
    await rows().insertOne({ _id: 'legacy-text-id' as never, buyerId: 'X' });
    const before = await snapshot();
    await expect(runApply()).rejects.toThrow(UnsafeStateError);
    expect(await snapshot()).toEqual(before);
  });

  it('given a withdrawal naming something that is not an account id > then the run stops and no stored byte changes', async () => {
    await db.collection('withdraws').insertOne({ mycashback_id: ['nope'] });
    const before = await snapshot();
    await expect(runApply()).rejects.toThrow(UnsafeStateError);
    expect(await snapshot()).toEqual(before);
  });
});
