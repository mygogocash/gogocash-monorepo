import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { AdminGuardAccountsPort } from './admin-guard-accounts.port';

/**
 * The contract every `AdminGuardAccountsPort` adapter keeps (#6402 Part 15).
 * The MongoDB adapter runs it on a real replica set and on an in-memory
 * stand-in for its connection (CI); a later store runs the same suite.
 *
 * The read meets a decoy stored BEFORE the wanted account: account 1 is the
 * twin of account 2, with the same name, role, generation and scope and
 * another id and email, so a read that lost its id clause answers the twin.
 * Unknown ids are probed below and above every stored id, so a read whose id
 * clause widened to a range finds a stored row. Every stored account also
 * holds fields the read leaves out (the hash, a note, the times, `__v`).
 * Each answer is compared whole, with its types: the store's id as the
 * harness names it (`idOf`), every other value exactly as stored. A field the
 * row lacks stays absent, a stored null stays null, and a value of another
 * type keeps its type: no default and no cast. One port answers changes made
 * between its calls. A store failure is a rejection with the store's own
 * error, never a null.
 */
export type SeedAccount = { _id: string } & Record<string, unknown>;

export interface AdminGuardAccountsContractHarness {
  port(): AdminGuardAccountsPort;
  /** Empties the accounts. */
  reset(): Promise<void>;
  /** Stores accounts outside the port, as given (`_id` as 24 hex digits), in order. */
  store(rows: SeedAccount[]): Promise<void>;
  /** The store's id for 24 hex digits (an ObjectId on MongoDB). */
  idOf(hex: string): unknown;
  /** Counts reads sent to the store while the callback runs. */
  countReads(run: () => Promise<void>): Promise<number>;
  /** Runs against a failing store and captures the error from that read. */
  observeStoreFailure(
    run: (port: AdminGuardAccountsPort) => Promise<unknown>,
  ): Promise<{ result: unknown; storeError: Error }>;
}

/**
 * What a call fails with. It must fail: a call that answers instead returns a
 * marker the caller's `expect` rejects, so a swallowed store error cannot pass.
 */
const ANSWERED = Symbol('answered instead of failing');
async function failureOf(call: () => unknown): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return error;
  }
  return ANSWERED;
}

/** Account `n`'s id: 24 hex digits, `15ac` then the counter. */
const accountHex = (n: number) => `15ac${n.toString(16).padStart(20, '0')}`;
/** Below every stored id: a read widened to `$gte` would find a row. */
const BELOW_HEX = '000000000000000000000f15';
/** Above every stored id: a read widened to `$lte` would find a row. */
const ABOVE_HEX = 'ffffffffffffffffffff0f15';

const SEEDED = new Date('2099-11-01T05:00:00.000Z');

/** The fields the read answers beside the id. */
const READ_FIELDS = [
  'email',
  'username',
  'role',
  'session_version',
  'scope',
] as const;

/** A stored row with `keys` left out (a legacy row that never had them). */
function without(row: SeedAccount, ...keys: string[]): SeedAccount {
  const copy: SeedAccount = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/**
 * Account `n` as stored: a country-scoped superadmin at generation 3, with
 * the fields the read leaves out.
 */
function account(n: number, row: Record<string, unknown> = {}): SeedAccount {
  return {
    _id: accountHex(n),
    username: `Synthetic Admin ${n}`,
    email: `admin-${n}@example.invalid`,
    password: `synthetic-hash-${n}`,
    role: 'superadmin',
    session_version: 3,
    scope: { kind: 'country', countryCodes: ['TH'], regionIds: [] },
    notes: 'a field the read leaves out',
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...row,
  };
}

/** The twin (account 1), stored first, then the target (account 2). */
function twinAndTarget(
  target: Record<string, unknown> = {},
  twin: Record<string, unknown> = {},
): SeedAccount[] {
  return [
    account(1, {
      username: 'Synthetic Admin 2',
      email: 'admin-2-twin@example.invalid',
      ...twin,
    }),
    account(2, target),
  ];
}

export function describeAdminGuardAccountsPortContract(
  name: string,
  makeHarness: () => AdminGuardAccountsContractHarness,
): void {
  describe(`AdminGuardAccountsPort contract: ${name}`, () => {
    let h: AdminGuardAccountsContractHarness;

    beforeEach(async () => {
      h = makeHarness();
      await h.reset();
    });

    /** A stored account as the read answers it: its id, and the five fields it holds. */
    const read = (row: SeedAccount): Record<string, unknown> => {
      const out: Record<string, unknown> = { _id: h.idOf(row._id) };
      for (const field of READ_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(row, field)) {
          out[field] = row[field];
        }
      }
      return out;
    };

    describe('findAdminForRequest', () => {
      it('answers the account of that id: its id and the five fields, as stored, and no other field', async () => {
        await h.store(twinAndTarget());
        const found = await h.port().findAdminForRequest(accountHex(2));
        expectPlainRow(found);
        expect(found).toStrictEqual({
          _id: h.idOf(accountHex(2)),
          email: 'admin-2@example.invalid',
          username: 'Synthetic Admin 2',
          role: 'superadmin',
          session_version: 3,
          scope: { kind: 'country', countryCodes: ['TH'], regionIds: [] },
        });
      });

      it('answers null for an id no account holds, below or above every stored id', async () => {
        await h.store(twinAndTarget());
        expect(await h.port().findAdminForRequest(BELOW_HEX)).toBeNull();
        expect(await h.port().findAdminForRequest(ABOVE_HEX)).toBeNull();
      });

      it('answers an account stored without a role, a generation or a scope with none of them: no default is added', async () => {
        const target = without(account(2), 'role', 'session_version', 'scope');
        await h.store([twinAndTarget()[0], target]);
        expect(await h.port().findAdminForRequest(accountHex(2))).toStrictEqual(
          {
            _id: h.idOf(accountHex(2)),
            email: 'admin-2@example.invalid',
            username: 'Synthetic Admin 2',
          },
        );
      });

      it('answers an account that holds none of the five fields with its id alone', async () => {
        const target: SeedAccount = {
          _id: accountHex(2),
          password: 'synthetic-hash-2',
          notes: 'a field the read leaves out',
        };
        await h.store([twinAndTarget()[0], target]);
        expect(await h.port().findAdminForRequest(accountHex(2))).toStrictEqual(
          { _id: h.idOf(accountHex(2)) },
        );
      });

      it('answers every value as stored: a null stays null, a generation stored as text stays text, a negative or fractional one as it is, a scope whole', async () => {
        const rows = [
          account(2, { role: null, session_version: null, scope: null }),
          account(3, { role: 'admin', session_version: '3' }),
          account(4, { session_version: -1 }),
          account(5, {
            session_version: 1.5,
            scope: {
              kind: 'region',
              regionIds: ['sea'],
              countryCodes: [],
              note: 'a key the schema does not name',
            },
          }),
        ];
        await h.store([twinAndTarget()[0], ...rows]);
        for (const row of rows) {
          expect(await h.port().findAdminForRequest(row._id)).toStrictEqual(
            read(row),
          );
        }
      });

      it('names the same account by the capitals of its id', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        expect(
          await h.port().findAdminForRequest(accountHex(2).toUpperCase()),
        ).toStrictEqual(read(rows[1]));
      });

      it('reads the store on every call: a role changed, then the account deleted, shows on the next read of the same port', async () => {
        const port = h.port();
        const rows = twinAndTarget();
        await h.store(rows);
        expect(await port.findAdminForRequest(accountHex(2))).toStrictEqual(
          read(rows[1]),
        );

        const changed = twinAndTarget({ role: 'viewer', session_version: 4 });
        await h.reset();
        await h.store(changed);
        expect(await port.findAdminForRequest(accountHex(2))).toStrictEqual(
          read(changed[1]),
        );

        await h.reset();
        await h.store([changed[0]]);
        expect(await port.findAdminForRequest(accountHex(2))).toBeNull();
      });

      it("rejects a text that is not an id's text, and the store still answers after it", async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        const port = h.port();
        for (const text of ['not-an-admin-id', 'z'.repeat(24)]) {
          const reads = await h.countReads(async () => {
            await expect(port.findAdminForRequest(text)).rejects.toBeInstanceOf(
              Error,
            );
          });
          expect(reads).toBe(0);
        }
        const reads = await h.countReads(async () => {
          expect(await port.findAdminForRequest(accountHex(2))).toStrictEqual(
            read(rows[1]),
          );
        });
        expect(reads).toBe(1);
      });

      it("rejects when the store is down, with the store's own failure, and never answers null", async () => {
        await h.store(twinAndTarget());
        const { result, storeError } = await h.observeStoreFailure((port) =>
          failureOf(() => port.findAdminForRequest(accountHex(2))),
        );
        expect(result).not.toBe(ANSWERED);
        expect(result).toBe(storeError);
      });
    });
  });
}
