import { isDeepStrictEqual } from 'node:util';

import { Types } from 'mongoose';

import {
  parseGovernanceAuditOptions,
  renderGovernanceAudit,
  runMyCashbackGovernanceAudit,
  type GovernanceAuditDb,
} from '../../scripts/audit-usermycashbacks-governance';

/**
 * The governance audit (#2229, extended for #3027) is the evidence for
 * decision 4: whether `usermycashbacks.withdrawalPassword` and `buyerToken`
 * are purged or excluded before the migration. Its `--json` output is pasted
 * into tickets and the migration ledger, so plan §14.1 applies: counts keyed
 * by a fixed vocabulary, never a value. These specs run the real summary and
 * renderer against an in-memory fake of the Mongo surface the script uses.
 */

type Doc = Record<string, unknown>;

/** Marks a field that is absent, which Mongo treats differently from null. */
const MISSING = Symbol('missing');

/** Values reachable at a dotted path, descending into arrays as Mongo does. */
function valuesAt(value: unknown, segments: readonly string[]): unknown[] {
  if (segments.length === 0) return [value];
  if (Array.isArray(value)) {
    return value.flatMap((element) => valuesAt(element, segments));
  }
  if (value === null || typeof value !== 'object' || value instanceof Date) {
    return [];
  }
  const [head, ...rest] = segments;
  if (!Object.prototype.hasOwnProperty.call(value, head)) return [];
  return valuesAt((value as Doc)[head], rest);
}

/** A query compares an array field both as a whole and element by element. */
function candidates(values: readonly unknown[]): unknown[] {
  return values.flatMap((value) =>
    Array.isArray(value) ? [value, ...(value as unknown[])] : [value],
  );
}

function equalsAny(values: readonly unknown[], expected: unknown): boolean {
  if (expected === null) {
    // `{ field: null }` matches an explicit null and an absent field alike.
    return values.length === 0 || candidates(values).some((c) => c === null);
  }
  return candidates(values).some((c) => isDeepStrictEqual(c, expected));
}

function isOperatorObject(condition: unknown): condition is Doc {
  return (
    condition !== null &&
    typeof condition === 'object' &&
    !Array.isArray(condition) &&
    !(condition instanceof Date) &&
    Object.keys(condition).length > 0 &&
    Object.keys(condition).every((key) => key.startsWith('$'))
  );
}

/**
 * Mongo's PCRE `$` also matches just before a final newline, where a
 * JavaScript `$` does not. Emulate that for end-anchored patterns so the fake
 * cannot hide a classification that production would make.
 */
function pcreTest(
  pattern: string | RegExp,
  value: string,
  options?: string,
): boolean {
  const re = new RegExp(pattern, options);
  if (re.test(value)) return true;
  const endAnchored = re.source.endsWith('$') && !re.source.endsWith('\\$');
  return (
    endAnchored &&
    !re.multiline &&
    value.endsWith('\n') &&
    re.test(value.slice(0, -1))
  );
}

function matchesField(doc: Doc, path: string, condition: unknown): boolean {
  const values = valuesAt(doc, path.split('.'));
  if (!isOperatorObject(condition)) return equalsAny(values, condition);
  return Object.entries(condition).every(([operator, argument]) => {
    switch (operator) {
      case '$exists':
        return values.length > 0 === argument;
      case '$ne':
        return !equalsAny(values, argument);
      case '$regex':
        return candidates(values).some(
          (c) => typeof c === 'string' && pcreTest(argument as string, c),
        );
      case '$gt':
        return candidates(values).some(
          (c) => typeof c === 'number' && c > (argument as number),
        );
      default:
        throw new Error(`fake Mongo: unsupported query operator ${operator}`);
    }
  });
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Doc[]).some((clause) => matches(doc, clause));
    }
    if (key === '$and') {
      return (condition as Doc[]).every((clause) => matches(doc, clause));
    }
    if (key.startsWith('$')) {
      throw new Error(`fake Mongo: unsupported top-level operator ${key}`);
    }
    return matchesField(doc, key, condition);
  });
}

function bsonType(value: unknown): string {
  if (value === MISSING) return 'missing';
  if (value === null) return 'null';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number')
    return Number.isInteger(value) ? 'int' : 'double';
  if (typeof value === 'boolean') return 'bool';
  if (value instanceof Date) return 'date';
  if (value instanceof Types.ObjectId) return 'objectId';
  if (Array.isArray(value)) return 'array';
  return 'object';
}

/** Evaluates the aggregation expression subset the audit is allowed to use. */
function evaluate(doc: Doc, expression: unknown): unknown {
  if (typeof expression === 'string' && expression.startsWith('$')) {
    const values = valuesAt(doc, expression.slice(1).split('.'));
    return values.length === 0 ? MISSING : values[0];
  }
  if (
    expression === null ||
    typeof expression !== 'object' ||
    Array.isArray(expression)
  ) {
    return expression;
  }
  const keys = Object.keys(expression);
  if (keys.length !== 1) {
    throw new Error(`fake Mongo: expression with keys ${keys.join(',')}`);
  }
  const operator = keys[0];
  const argument = (expression as Doc)[operator];
  switch (operator) {
    case '$switch': {
      const { branches, default: fallback } = argument as {
        branches: { case: unknown; then: unknown }[];
        default?: unknown;
      };
      for (const branch of branches) {
        if (evaluate(doc, branch.case) === true) {
          return evaluate(doc, branch.then);
        }
      }
      if (fallback === undefined) {
        throw new Error(
          'fake Mongo: $switch matched nothing and has no default',
        );
      }
      return evaluate(doc, fallback);
    }
    case '$type':
      return bsonType(evaluate(doc, argument));
    case '$convert': {
      // Only `to: 'objectId'`, as mongod 8.0.28 applies it: an ObjectId is
      // kept, a 24-hex string in either letter case converts, null or a
      // missing input yields onNull, and anything else yields onError.
      const { input, to, onError, onNull } = argument as Doc;
      if (to !== 'objectId' || !('onError' in (argument as Doc))) {
        throw new Error('fake Mongo: $convert needs to objectId and onError');
      }
      const value = evaluate(doc, input);
      if (value === MISSING || value === null) return evaluate(doc, onNull);
      if (value instanceof Types.ObjectId) return value;
      if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
        return new Types.ObjectId(value.toLowerCase());
      }
      return evaluate(doc, onError);
    }
    case '$eq':
    case '$ne': {
      const [left, right] = argument as [unknown, unknown];
      const equal = isDeepStrictEqual(
        evaluate(doc, left),
        evaluate(doc, right),
      );
      return operator === '$eq' ? equal : !equal;
    }
    case '$regexMatch': {
      const { input, regex, options } = argument as {
        input: unknown;
        regex: string | RegExp;
        options?: string;
      };
      const value = evaluate(doc, input);
      if (value === MISSING || value === null) return false;
      if (typeof value !== 'string') {
        // Mongo aborts the whole aggregation here, so the audit must
        // establish the type in an earlier $switch branch.
        throw new Error('fake Mongo: $regexMatch needs input of type string');
      }
      return pcreTest(regex, value, options);
    }
    default:
      throw new Error(`fake Mongo: unsupported expression ${operator}`);
  }
}

function runPipeline(rows: readonly Doc[], pipeline: readonly Doc[]): Doc[] {
  let docs = [...rows];
  for (const stage of pipeline) {
    const keys = Object.keys(stage);
    if (keys.length !== 1) throw new Error('fake Mongo: malformed stage');
    const name = keys[0];
    const argument = stage[name];
    if (name === '$match') {
      docs = docs.filter((doc) => matches(doc, argument as Doc));
    } else if (name === '$unwind') {
      const field = (argument as string).slice(1);
      docs = docs.flatMap((doc) => {
        const value = doc[field];
        if (Array.isArray(value)) {
          return value.map((element) => ({ ...doc, [field]: element }));
        }
        return value === undefined || value === null ? [] : [doc];
      });
    } else if (name === '$group') {
      const { _id: idExpression, ...accumulators } = argument as Doc;
      for (const accumulator of Object.values(accumulators)) {
        if (!isDeepStrictEqual(accumulator, { $sum: 1 })) {
          throw new Error('fake Mongo: only { $sum: 1 } is supported');
        }
      }
      const groups = new Map<string, Doc>();
      for (const doc of docs) {
        const raw = evaluate(doc, idExpression);
        const id = raw === MISSING ? null : raw;
        // Mongo groups on the BSON value, type included. An ObjectId and its
        // hex string serialise to the same JSON, so key on the type as well,
        // or the fake would merge two values that Mongo keeps apart.
        const key = `${bsonType(id)}:${JSON.stringify(id)}`;
        const group = groups.get(key) ?? { _id: id };
        for (const field of Object.keys(accumulators)) {
          group[field] = ((group[field] as number | undefined) ?? 0) + 1;
        }
        groups.set(key, group);
      }
      docs = [...groups.values()];
    } else {
      throw new Error(`fake Mongo: unsupported stage ${name}`);
    }
  }
  return docs;
}

function sortValue(value: unknown): number {
  // Mongo sorts an absent or null field before every date.
  if (value === undefined || value === null) return Number.NEGATIVE_INFINITY;
  return (value as Date).getTime();
}

interface FakeDb extends GovernanceAuditDb {
  /** Every document the fake handed back to the audit, for leak checks. */
  readonly returned: unknown[];
  readonly calls: { find: number; aggregate: number; countDocuments: number };
}

function fakeDb(collections: Record<string, readonly Doc[]>): FakeDb {
  const returned: unknown[] = [];
  const calls = { find: 0, aggregate: 0, countDocuments: 0 };
  return {
    returned,
    calls,
    collection(name: string) {
      const rows = collections[name] ?? [];
      return {
        async countDocuments(filter: Doc = {}) {
          calls.countDocuments += 1;
          return rows.filter((doc) => matches(doc, filter)).length;
        },
        aggregate(pipeline: Doc[]) {
          calls.aggregate += 1;
          return {
            async toArray() {
              const out = runPipeline(rows, pipeline);
              returned.push(...out);
              return out;
            },
          };
        },
        find(filter: Doc = {}, options: { projection?: Doc } = {}) {
          calls.find += 1;
          const projected = Object.keys(options.projection ?? {});
          const found = rows.filter((doc) => matches(doc, filter));
          return {
            sort(spec: Record<string, 1 | -1>) {
              const [[field, direction]] = Object.entries(spec);
              const sorted = [...found].sort(
                (a, b) =>
                  direction * (sortValue(a[field]) - sortValue(b[field])),
              );
              return {
                limit(count: number) {
                  return {
                    async toArray() {
                      const out = sorted.slice(0, count).map((doc) => {
                        const picked: Doc = { _id: doc._id };
                        for (const key of projected) {
                          if (key in doc) picked[key] = doc[key];
                        }
                        return picked;
                      });
                      returned.push(...out);
                      return out;
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };
}

/**
 * Planted values that must never surface. Each is unique enough that a
 * `toContain` miss is meaningful; all are synthetic.
 */
const CANARY = {
  jwtToken:
    'eyJhbGciOiJIUzI1NiJ9.eyJjYW5hcnkiOiJidXllci10b2tlbiJ9.Q0FOQVJZLVNJR05BVFVSRQ',
  uuidToken: 'c0ffee11-2222-4333-8444-555566667777',
  hex24Token: '65f0c0ffee0123456789abcd',
  hex32Token: 'c0ffee00c0ffee00c0ffee00c0ffee00',
  hex32UpperToken: 'C0FFEE11C0FFEE11C0FFEE11C0FFEE11',
  hex40Token: 'c0ffee22c0ffee22c0ffee22c0ffee22c0ffee22',
  hex64Token:
    'c0ffee33c0ffee33c0ffee33c0ffee33c0ffee33c0ffee33c0ffee33c0ffee33',
  b64Token: 'bt_partner_credential_9876',
  paddedToken: ' bt_padded_canary_1234 ',
  newlineToken: 'c0ffee44c0ffee44c0ffee44c0ffee44\n',
  punctuatedToken: 'tok#canary#5555',
  nestedToken: 'CANARY-NESTED-TOKEN',
  bcryptHash: '$2b$10$CANARYcanaryCANARYcanaryCAuQ0FOQVJZLWhhc2gtdmFsdWU',
  hexHash: 'aaaabbbbccccddddeeeeffff00001111',
  plainPassword: 'plain-canary-secret',
  email: 'canary.leak@example.invalid',
  phone: '+66899990000',
  buyerId: 'canary-buyer-id-7f3a',
} as const;

function row(index: number, fields: Doc): Doc {
  return {
    _id: `mcb-${String(index).padStart(2, '0')}`,
    buyerId: `buyer-${index}`,
    email: `member${index}@example.invalid`,
    withdrawalPassword: null,
    balance: [],
    createdAt: new Date(Date.UTC(2021, 0, index)),
    updatedAt: new Date(Date.UTC(2023, 5, index)),
    ...fields,
  };
}

function myCashbackRows(): Doc[] {
  const rows = [
    row(1, { withdrawalPassword: undefined }),
    row(2, { balance: [{ amount: 25.5, currency: 'THB' }] }),
    row(3, {
      buyerToken: null,
      withdrawalPassword: '',
      balance: [{ amount: 0 }],
    }),
    row(4, {
      buyerToken: '',
      withdrawalPassword: CANARY.bcryptHash,
      balance: [{ amount: 12 }],
    }),
    row(5, {
      buyerToken: 12345,
      withdrawalPassword: CANARY.hexHash,
      balance: undefined,
    }),
    row(6, {
      buyerToken: { nested: CANARY.nestedToken },
      withdrawalPassword: CANARY.plainPassword,
    }),
    row(7, { buyerToken: CANARY.jwtToken, email: CANARY.email }),
    row(8, { buyerToken: CANARY.uuidToken, phoneNumber: CANARY.phone }),
    row(9, { buyerToken: CANARY.hex24Token, buyerId: CANARY.buyerId }),
    row(10, {
      buyerToken: CANARY.hex32Token,
      balance: [{ amount: 0 }, { amount: 3 }],
    }),
    row(11, { buyerToken: CANARY.hex32UpperToken }),
    row(12, { buyerToken: CANARY.hex40Token }),
    row(13, { buyerToken: CANARY.hex64Token }),
    row(14, { buyerToken: CANARY.b64Token }),
    row(15, { buyerToken: CANARY.paddedToken }),
    row(16, { buyerToken: CANARY.newlineToken }),
    row(17, { buyerToken: CANARY.punctuatedToken }),
  ];
  // Spreading `undefined` leaves the key present; Mongo has no such state,
  // so drop those keys to model a genuinely absent field.
  return rows.map((doc) =>
    Object.fromEntries(
      Object.entries(doc).filter(([, value]) => value !== undefined),
    ),
  );
}

/** Fixed, synthetic link ids. The schema types the field `[ObjectId]`. */
const LINKED_HEX = [
  '6510000000000000000000a7',
  '6510000000000000000000a8',
  '6510000000000000000000a9',
] as const;

function linkedId(index: number): Types.ObjectId {
  return new Types.ObjectId(LINKED_HEX[index]);
}

function userRows(): Doc[] {
  return [
    { _id: 'u1', mycashback_linked_ids: [linkedId(0), linkedId(1)] },
    { _id: 'u2', mycashback_linked_ids: [] },
    { _id: 'u3' },
    { _id: 'u4', mycashback_linked_ids: [linkedId(2)] },
  ];
}

function governanceDb(): FakeDb {
  return fakeDb({ usermycashbacks: myCashbackRows(), users: userRows() });
}

const EXPECTED_BUYER_TOKEN_DISTRIBUTION = {
  missing: 2,
  null: 1,
  empty: 1,
  non_string: 2,
  jwt: 1,
  uuid: 1,
  hex_24: 1,
  hex_32: 2,
  hex_40: 1,
  hex_64: 1,
  b64token: 1,
  other: 3,
};

/** Every key the value-free `--json` payload may contain, at any depth. */
const VALUE_FREE_KEYS = new Set([
  'totalRecords',
  'totalLinkedAccounts',
  'unlinkedRecords',
  'linkedIdTypeDistribution',
  'objectId',
  'string',
  'withdrawalPasswordDistribution',
  'nullOrEmpty',
  'bcryptHash',
  'shaOrMd5',
  'otherString',
  'buyerTokenDistribution',
  ...Object.keys(EXPECTED_BUYER_TOKEN_DISTRIBUTION),
  'balanceDistribution',
  'positiveBalanceCount',
  'zeroOrEmptyBalanceCount',
]);

function leaves(
  value: unknown,
  path: readonly string[] = [],
): { path: readonly string[]; value: unknown }[] {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return Object.entries(value).flatMap(([key, child]) =>
      leaves(child, [...path, key]),
    );
  }
  return [{ path, value }];
}

async function render(argv: readonly string[], db: FakeDb = governanceDb()) {
  const options = parseGovernanceAuditOptions(argv);
  const summary = await runMyCashbackGovernanceAudit(db, options);
  return renderGovernanceAudit(summary, options);
}

describe('usermycashbacks governance audit', () => {
  describe('parseGovernanceAuditOptions', () => {
    it('given no flags > then it prints the table without the date range', () => {
      expect(parseGovernanceAuditOptions([])).toEqual({
        json: false,
        includeDateRange: false,
      });
    });

    it('given --json and --include-date-range > then both are honoured', () => {
      expect(parseGovernanceAuditOptions(['--json'])).toEqual({
        json: true,
        includeDateRange: false,
      });
      expect(
        parseGovernanceAuditOptions(['--include-date-range', '--json']),
      ).toEqual({ json: true, includeDateRange: true });
    });
  });

  describe('buyerTokenDistribution', () => {
    it('given buyerToken in every shape, empty, null and missing > then each bucket has its exact count', async () => {
      const summary = await runMyCashbackGovernanceAudit(governanceDb());

      expect(summary.buyerTokenDistribution).toEqual(
        EXPECTED_BUYER_TOKEN_DISTRIBUTION,
      );
    });

    it('given the buckets > then they partition the collection', async () => {
      const summary = await runMyCashbackGovernanceAudit(governanceDb());
      const total = Object.values(summary.buyerTokenDistribution).reduce(
        (sum, count) => sum + count,
        0,
      );

      expect(total).toBe(summary.totalRecords);
    });

    it('given a hex token with a trailing newline > then it is other, not hex_32', async () => {
      // Mongo's PCRE `$` also matches before a final newline, unlike a JS
      // RegExp, so an anchored shape alone would count this as hex_32 in
      // production while a JS check said otherwise.
      const db = fakeDb({
        usermycashbacks: [row(1, { buyerToken: CANARY.newlineToken })],
        users: [],
      });
      const summary = await runMyCashbackGovernanceAudit(db);

      expect(summary.buyerTokenDistribution.other).toBe(1);
      expect(summary.buyerTokenDistribution.hex_32).toBe(0);
    });
  });

  describe('existing fields', () => {
    it('given the same rows > then the #2229 counts are unchanged', async () => {
      const summary = await runMyCashbackGovernanceAudit(governanceDb());

      expect(summary).toMatchObject({
        totalRecords: 17,
        totalLinkedAccounts: 3,
        unlinkedRecords: 14,
        withdrawalPasswordDistribution: {
          nullOrEmpty: 14,
          bcryptHash: 1,
          shaOrMd5: 1,
          otherString: 1,
        },
        balanceDistribution: {
          positiveBalanceCount: 3,
          zeroOrEmptyBalanceCount: 14,
        },
      });
    });
  });

  describe('linked accounts (#3180)', () => {
    it('given one user holding the same id twice > then it is one linked account', async () => {
      // Counting array elements let a duplicate raise totalLinkedAccounts
      // and lower unlinkedRecords.
      const db = fakeDb({
        usermycashbacks: myCashbackRows(),
        users: [
          { _id: 'u1', mycashback_linked_ids: [linkedId(0), linkedId(0)] },
          { _id: 'u2', mycashback_linked_ids: [linkedId(1)] },
        ],
      });
      const summary = await runMyCashbackGovernanceAudit(db);

      expect(summary.totalLinkedAccounts).toBe(2);
      expect(summary.unlinkedRecords).toBe(15);
    });

    it('given one account held as an ObjectId and as hex strings in any case > then it is one linked account', async () => {
      // The resolver treats an ObjectId and its 24-hex string in any letter
      // case as one account, so the audit must count it once, whether one
      // user or two hold the variants. Elements the resolver drops are not
      // accounts at all.
      const x = linkedId(0);
      const db = fakeDb({
        usermycashbacks: myCashbackRows(),
        users: [
          {
            _id: 'u1',
            mycashback_linked_ids: [
              x,
              x.toHexString(),
              x.toHexString().toUpperCase(),
            ],
          },
          { _id: 'u2', mycashback_linked_ids: [LINKED_HEX[0].toUpperCase()] },
          { _id: 'u3', mycashback_linked_ids: ['mcb-07', null] },
        ],
      });
      const summary = await runMyCashbackGovernanceAudit(db);

      expect(summary.totalLinkedAccounts).toBe(1);
      expect(summary.unlinkedRecords).toBe(16);
    });

    it('given a value held twice > then the type distribution counts each held element', async () => {
      // The distribution counts held elements, not distinct values, so a
      // repeat shows here while totalLinkedAccounts counts the account once.
      const db = fakeDb({
        usermycashbacks: myCashbackRows(),
        users: [
          { _id: 'u1', mycashback_linked_ids: [linkedId(0), linkedId(0)] },
        ],
      });
      const summary = await runMyCashbackGovernanceAudit(db);

      expect(summary.totalLinkedAccounts).toBe(1);
      expect(summary.linkedIdTypeDistribution).toEqual({
        objectId: 2,
        string: 0,
        null: 0,
        other: 0,
      });
    });

    it('given link ids of several BSON types > then each type is counted', async () => {
      // The unique index compares BSON values, so an ObjectId and its hex
      // string (in any case) are different keys to it. The distribution is
      // the value-free signal that such a representation exists.
      const x = linkedId(0);
      const db = fakeDb({
        usermycashbacks: myCashbackRows(),
        users: [
          {
            _id: 'u1',
            mycashback_linked_ids: [x, x.toHexString().toUpperCase(), null, 42],
          },
        ],
      });
      const summary = await runMyCashbackGovernanceAudit(db);

      expect(summary.linkedIdTypeDistribution).toEqual({
        objectId: 1,
        string: 1,
        null: 1,
        other: 1,
      });
      // The ObjectId and its upper-case string are one account, and the null
      // and the number are not accounts, as the resolver reads them.
      expect(summary.totalLinkedAccounts).toBe(1);
    });
  });

  describe('fake Mongo fidelity', () => {
    it('given an ObjectId and its lower-case hex string > then a $group on the raw value keeps them apart, as mongod 8.0.28 does', async () => {
      // Mongo groups on the BSON value, type included. Both values serialise
      // to the same JSON, so a fake keyed on JSON alone would merge them.
      const x = linkedId(0);
      const db = fakeDb({ probe: [{ v: x }, { v: x.toHexString() }] });
      const groups = await db
        .collection('probe')
        .aggregate([{ $group: { _id: '$v' } }])
        .toArray();

      expect(groups).toHaveLength(2);
    });
  });

  describe('value-free --json (plan §14.1)', () => {
    it('given the default --json payload > then every key is from the fixed vocabulary and every leaf is a count', async () => {
      const payload: unknown = JSON.parse(await render(['--json']));

      for (const leaf of leaves(payload)) {
        for (const key of leaf.path) {
          expect({ key, allowed: VALUE_FREE_KEYS.has(key) }).toEqual({
            key,
            allowed: true,
          });
        }
        expect({
          path: leaf.path.join('.'),
          isCount:
            typeof leaf.value === 'number' &&
            Number.isSafeInteger(leaf.value) &&
            leaf.value >= 0,
        }).toEqual({ path: leaf.path.join('.'), isCount: true });
      }
      expect((payload as Doc).buyerTokenDistribution).toEqual(
        EXPECTED_BUYER_TOKEN_DISTRIBUTION,
      );
    });

    it.each([
      [[] as string[]],
      [['--json']],
      [['--include-date-range']],
      [['--json', '--include-date-range']],
    ])(
      'given canary values in the rows > then the output for %j never contains them',
      async (argv) => {
        const output = await render(argv);

        for (const canary of Object.values(CANARY)) {
          expect(output).not.toContain(canary.trim());
        }
      },
    );

    it('given canary values in the rows > then no credential or contact value is read out of the database', async () => {
      // Classification runs inside Mongo; only bucket names and counts may
      // cross into this process, so a later logging change cannot leak them.
      const db = governanceDb();
      await runMyCashbackGovernanceAudit(db, { includeDateRange: true });
      const returned = JSON.stringify(db.returned);

      for (const canary of Object.values(CANARY)) {
        expect(returned).not.toContain(JSON.stringify(canary).slice(1, -1));
      }
    });

    it('given linked ids in users > then no link value is read out of the database or printed', async () => {
      const db = fakeDb({
        usermycashbacks: myCashbackRows(),
        users: [
          {
            _id: 'u1',
            mycashback_linked_ids: [linkedId(0), LINKED_HEX[1].toUpperCase()],
          },
          { _id: 'u2', mycashback_linked_ids: [LINKED_HEX[2]] },
        ],
      });
      const outputs = [await render([], db), await render(['--json'], db)];
      const seen = [JSON.stringify(db.returned), ...outputs].map((text) =>
        text.toLowerCase(),
      );

      for (const hex of LINKED_HEX) {
        for (const text of seen) {
          expect(text).not.toContain(hex);
        }
      }
    });
  });

  describe('date range', () => {
    it('given no --include-date-range > then no date is read or printed', async () => {
      const db = governanceDb();
      const json = await render(['--json'], db);
      const table = await render([], db);

      expect(db.calls.find).toBe(0);
      expect(JSON.parse(json)).not.toHaveProperty('timestamps');
      expect(json).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
      expect(table).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
      expect(table).not.toContain('Created Range');
    });

    it('given --include-date-range with --json > then the range is present and labelled as not value-free', async () => {
      const payload = JSON.parse(
        await render(['--json', '--include-date-range']),
      ) as Doc;

      expect(payload.valueFree).toBe(false);
      expect(payload.notice).toMatch(/not value-free/i);
      expect(payload.notice).toMatch(/operator use only/i);
      expect(payload.timestamps).toEqual({
        oldestCreatedAt: '2021-01-01T00:00:00.000Z',
        newestCreatedAt: '2021-01-17T00:00:00.000Z',
        oldestUpdatedAt: '2023-06-01T00:00:00.000Z',
        newestUpdatedAt: '2023-06-17T00:00:00.000Z',
      });
    });

    it('given --include-date-range without --json > then the table labels the range as not value-free', async () => {
      const table = await render(['--include-date-range']);

      expect(table).toMatch(/Timestamps \(NOT value-free: operator use only\)/);
      expect(table).toContain(
        '2021-01-01T00:00:00.000Z .. 2021-01-17T00:00:00.000Z',
      );
      expect(table).toContain(
        '2023-06-01T00:00:00.000Z .. 2023-06-17T00:00:00.000Z',
      );
    });
  });

  describe('table output', () => {
    it('given the default table > then it reports the buyer token buckets', async () => {
      const table = await render([]);

      expect(table).toContain('--- Buyer Token Posture ---');
      expect(table).toMatch(/hex_32\s*:?\s+2\b/);
      expect(table).toMatch(/other\s*:?\s+3\b/);
    });

    it('given the default table > then it reports the link representation counts', async () => {
      const table = await render([]);
      const [, after] = table.split('--- Link Representation (#3180) ---');
      const section = (after ?? '').split('\n---')[0];

      expect(after).toBeDefined();
      expect(section).toMatch(/objectId:\s+3\n/);
      expect(section).toMatch(/string:\s+0\n/);
      expect(section).toMatch(/null:\s+0\n/);
      expect(section).toMatch(/other:\s+0\n/);
    });
  });
});
