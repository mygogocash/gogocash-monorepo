import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  MemberEmailClaimCode,
  MyCashbackClaimPort,
} from './mycashback-claim.port';

/**
 * The contract every `MyCashbackClaimPort` adapter keeps (#6399 Part 12,
 * PR B). The MongoDB adapter runs it on a real replica set and on an
 * in-memory stand-in for its models (CI); a later store runs the same suite.
 *
 * Every read and write meets decoys: a code of the same member for another
 * address, of another member for the same address, of the same address on
 * the phone channel, accounts stored under another number or address (an
 * address in another letter case among them), extra fields stored on every
 * account, and members that hold other accounts. Two links that race for
 * one account link it once. A store failure is a rejection, never null, an
 * empty list or a refusal.
 */
export type Row = Record<string, unknown>;

export interface MyCashbackClaimContractHarness {
  port(): MyCashbackClaimPort;
  /** Empties the codes, the members and the accounts (the unique fences stay). */
  reset(): Promise<void>;
  /** Stores codes outside the port, as given (ids already the store's own), in order. */
  storeCodes(rows: Row[]): Promise<void>;
  /** Stores members outside the port, as given, in order. */
  storeMembers(rows: Row[]): Promise<void>;
  /** Stores MyCashback accounts outside the port, as given, in order. */
  storeAccounts(rows: Row[]): Promise<void>;
  /** Every code as stored, in stored order. */
  storedCodes(): Promise<Row[]>;
  /** Every member as stored, in stored order. */
  storedMembers(): Promise<Row[]>;
  /** Deletes the code with id `hex` outside the port. */
  removeCode(hex: string): Promise<void>;
  /**
   * Adds a unique key on the codes' hash until the next `reset`, so that a
   * write of a hash already stored is refused as a duplicate. No store holds
   * such a key; it stands in for a unique key's refusal, which no store
   * raises on demand.
   */
  fenceCodeHashes(): Promise<void>;
  /** The store's id for 24 hex digits (an ObjectId on MongoDB). */
  idOf(hex: string): unknown;
  /** A port whose store fails every read and refuses every write. */
  brokenPort(): MyCashbackClaimPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
  /**
   * Optional Postgres capability flags (`0045_user_identity_and_erasure_tables.sql`
   * declares `expires_at`, `attempts`, `verified` NOT NULL, omits `__v`, and raises
   * SQLSTATE `23505` on unique violations).
   */
  supportsNullExpiresAt?: boolean;
  supportsMissingAttemptsVerified?: boolean;
  supportsVersionField?: boolean;
  duplicateKeyErrorMatch?: Record<string, unknown>;
}

/**
 * What a call fails with. It must fail: a call that answers instead returns
 * a marker the caller's `expect` rejects, so a swallowed error cannot pass.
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

const hexOf = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(18, '0')}`;
const memberHex = (n: number) => hexOf('6399b1', n);
const accountHex = (n: number) => hexOf('6399ac', n);
const codeHex = (n: number) => hexOf('6399cc', n);

const SEEDED = new Date('2099-11-01T05:00:00.000Z');
/** The clock the contract runs at: what a write stamps. */
const CONTRACT_NOW = new Date('2099-11-18T05:00:00.000Z');
const minutesFromNow = (minutes: number) =>
  new Date(CONTRACT_NOW.getTime() + minutes * 60_000);

const ADDRESS = 'claim-a@example.invalid';
const OTHER_ADDRESS = 'claim-b@example.invalid';

/** A code as stored, `n` its id; member 1's live email code for ADDRESS by default. */
function code(n: number, row: Row = {}): Row {
  return {
    _id: codeHex(n),
    userId: memberHex(1),
    channel: 'email',
    target: ADDRESS,
    otpHash: `synthetic-hash-${n}`,
    expiresAt: minutesFromNow(5),
    attempts: 0,
    verified: false,
    linkedMyCashbackIds: [],
    conflictedMyCashbackIds: [],
    verifiedAt: null,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...row,
  };
}

/** A member as stored. */
function member(n: number, row: Row = {}): Row {
  return {
    _id: memberHex(n),
    email: `member${n}@example.invalid`,
    id_firebase: `synthetic-firebase-uid-${n}`,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...row,
  };
}

/** A MyCashback account as stored, with fields a claim never reads. */
function account(n: number, row: Row = {}): Row {
  return {
    _id: accountHex(n),
    buyerId: `synthetic-buyer-${n}`,
    buyerToken: `synthetic-token-${n}`,
    username: `synthetic-mycashback-${n}`,
    phoneNumber: `+6680000${String(n).padStart(4, '0')}`,
    email: `account${n}@example.invalid`,
    banned: false,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...row,
  };
}

/** Removes the named fields from a row. */
function without(row: Row, ...fields: string[]): Row {
  const out = { ...row };
  for (const field of fields) delete out[field];
  return out;
}

const ID_FIELDS = ['_id', 'userId'] as const;
const ID_LIST_FIELDS = [
  'linkedMyCashbackIds',
  'conflictedMyCashbackIds',
  'mycashback_linked_ids',
] as const;

export function describeMyCashbackClaimPortContract(
  name: string,
  makeHarness: () => MyCashbackClaimContractHarness,
): void {
  describe(`MyCashbackClaimPort contract: ${name}`, () => {
    let h: MyCashbackClaimContractHarness;
    const withVersion = (row: Row, version: number): Row =>
      (h.supportsVersionField ?? true) ? { ...row, __v: version } : row;
    const maybeWithoutVersion = (row: Row): Row => {
      if (h.supportsVersionField ?? true) return row;
      const out = { ...row };
      delete out.__v;
      return out;
    };

    beforeAll(() => {
      // Only the clock: the driver's own timers keep running.
      jest.useFakeTimers({
        now: CONTRACT_NOW,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
    });
    afterAll(() => {
      jest.useRealTimers();
    });
    beforeEach(async () => {
      h = makeHarness();
      await h.reset();
    });

    /** A row with its ids the store's own, as a read answers it. */
    const asStored = (row: Row): Row => {
      const out: Row = { ...row };
      for (const key of ID_FIELDS) {
        if (typeof row[key] === 'string') out[key] = h.idOf(row[key]);
      }
      for (const key of ID_LIST_FIELDS) {
        if (Array.isArray(row[key])) {
          out[key] = (row[key] as string[]).map((hex) => h.idOf(hex));
        }
      }
      return out;
    };
    const storeCodes = (rows: Row[]) => h.storeCodes(rows.map(asStored));
    const storeMembers = (rows: Row[]) => h.storeMembers(rows.map(asStored));
    const storeAccounts = (rows: Row[]) => h.storeAccounts(rows.map(asStored));

    const expectStoreDown = async (call: () => unknown) => {
      const error = await failureOf(call);
      expect(error).not.toBe(ANSWERED);
      expect(h.isStoreDownError(error)).toBe(true);
    };

    /** The code `findEmailCode` answers for member `n` and ADDRESS; must exist. */
    const readCode = async (n = 1, target = ADDRESS) => {
      const found = await h.port().findEmailCode(memberHex(n), target);
      if (!found) throw new Error('the seeded code was not found');
      return found;
    };

    describe('findAccountsByPhone', () => {
      it('answers the accounts stored under any of the numbers, exactly, each with its id and phone number only, in stored order', async () => {
        const rows = [
          account(1, { phoneNumber: '+66800000201' }),
          account(2, { phoneNumber: '0800000999' }),
          account(3, { phoneNumber: '0800000201', banned: true }),
          without(account(4, { phoneNumber: '+66800000201' }), 'email'),
          account(5, { phoneNumber: '+668000002010' }),
        ];
        await storeAccounts(rows);
        const found = await h
          .port()
          .findAccountsByPhone(['+66800000201', '0800000201'], 21);
        expectPlainRow(found);
        expect(found).toStrictEqual([
          { phoneNumber: '+66800000201', id: accountHex(1) },
          { phoneNumber: '0800000201', id: accountHex(3) },
          { phoneNumber: '+66800000201', id: accountHex(4) },
        ]);
      });

      it('answers at most `limit` accounts', async () => {
        const rows = [1, 2, 3].map((n) =>
          account(n, { phoneNumber: '+66800000201' }),
        );
        await storeAccounts(rows);
        expect(
          await h.port().findAccountsByPhone(['+66800000201'], 2),
        ).toStrictEqual([
          { phoneNumber: '+66800000201', id: accountHex(1) },
          { phoneNumber: '+66800000201', id: accountHex(2) },
        ]);
      });

      it('answers an empty list when no account holds the numbers', async () => {
        await storeAccounts([account(1)]);
        expect(
          await h.port().findAccountsByPhone(['+66800000201'], 21),
        ).toStrictEqual([]);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().findAccountsByPhone(['+66800000201'], 21),
        );
      });
    });

    describe('findAccountsByEmail', () => {
      it('answers the accounts stored under any of the lower-case addresses, exactly, never one stored with a capital letter, each with its id and email only, in stored order', async () => {
        const rows = [
          account(1, { email: 'CLAIM-A@EXAMPLE.INVALID' }),
          account(2, { email: ADDRESS }),
          account(3, { email: 'claim-z@example.invalid' }),
          account(4, { email: 'claim-c@example.invalid', banned: true }),
          account(5, { email: 'claim-a@example.invalid.other' }),
          account(6, { email: 'Claim-C@Example.invalid' }),
          without(account(7, { email: ADDRESS }), 'phoneNumber'),
        ];
        await storeAccounts(rows);
        const found = await h
          .port()
          .findAccountsByEmail([ADDRESS, 'claim-c@example.invalid'], 21);
        expectPlainRow(found);
        expect(found).toStrictEqual([
          { email: ADDRESS, id: accountHex(2) },
          { email: 'claim-c@example.invalid', id: accountHex(4) },
          { email: ADDRESS, id: accountHex(7) },
        ]);
      });

      it('answers at most `limit` accounts', async () => {
        const rows = [1, 2, 3].map((n) => account(n, { email: ADDRESS }));
        await storeAccounts(rows);
        expect(await h.port().findAccountsByEmail([ADDRESS], 2)).toStrictEqual([
          { email: ADDRESS, id: accountHex(1) },
          { email: ADDRESS, id: accountHex(2) },
        ]);
      });

      it('answers an empty list when no account holds the addresses', async () => {
        await storeAccounts([account(1)]);
        expect(await h.port().findAccountsByEmail([ADDRESS], 21)).toStrictEqual(
          [],
        );
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().findAccountsByEmail([ADDRESS], 21),
        );
      });
    });

    describe('findLinkHolder', () => {
      it('answers the member that holds the account, and null for an account no member holds', async () => {
        await storeMembers([
          member(1, { mycashback_linked_ids: [accountHex(3)] }),
          member(2, { mycashback_linked_ids: [accountHex(1), accountHex(2)] }),
          member(3),
        ]);
        expect(await h.port().findLinkHolder(accountHex(2))).toBe(memberHex(2));
        expect(await h.port().findLinkHolder(accountHex(9))).toBeNull();
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().findLinkHolder(accountHex(1)),
        );
      });
    });

    describe('linkToMember', () => {
      it('adds the account to the member, keeps what the member holds and stamps the update time, on that member only', async () => {
        const rows = [
          member(1, { mycashback_linked_ids: [accountHex(9)] }),
          member(2, { mycashback_linked_ids: [accountHex(1)] }),
          member(3),
        ];
        await storeMembers(rows);
        expect(await h.port().linkToMember(memberHex(2), accountHex(2))).toBe(
          'linked',
        );
        expect(await h.port().linkToMember(memberHex(3), accountHex(3))).toBe(
          'linked',
        );
        const expected = rows.map(asStored);
        expected[1] = {
          ...expected[1],
          mycashback_linked_ids: [h.idOf(accountHex(1)), h.idOf(accountHex(2))],
          updatedAt: CONTRACT_NOW,
        };
        expected[2] = {
          ...expected[2],
          mycashback_linked_ids: [h.idOf(accountHex(3))],
          updatedAt: CONTRACT_NOW,
        };
        expect(await h.storedMembers()).toStrictEqual(expected);
      });

      it('adds an account the member already holds only once', async () => {
        await storeMembers([
          member(1, { mycashback_linked_ids: [accountHex(1)] }),
        ]);
        expect(await h.port().linkToMember(memberHex(1), accountHex(1))).toBe(
          'linked',
        );
        expect(
          (await h.storedMembers())[0].mycashback_linked_ids,
        ).toStrictEqual([h.idOf(accountHex(1))]);
      });

      it('answers linked and writes nothing when no member is stored under the id', async () => {
        const rows = [member(1)];
        await storeMembers(rows);
        expect(await h.port().linkToMember(memberHex(9), accountHex(1))).toBe(
          'linked',
        );
        expect(await h.storedMembers()).toStrictEqual(rows.map(asStored));
      });

      it('answers held and writes nothing when another member already holds the account', async () => {
        const rows = [
          member(1, { mycashback_linked_ids: [accountHex(1)] }),
          member(2, { mycashback_linked_ids: [accountHex(2)] }),
        ];
        await storeMembers(rows);
        expect(await h.port().linkToMember(memberHex(2), accountHex(1))).toBe(
          'held',
        );
        expect(await h.storedMembers()).toStrictEqual(rows.map(asStored));
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().linkToMember(memberHex(1), accountHex(1)),
        );
      });
    });

    describe('two links racing for one account', () => {
      it('links the account once: one member gets it, the other is answered held', async () => {
        await storeMembers([member(1), member(2)]);
        const outcomes = await Promise.all([
          h.port().linkToMember(memberHex(1), accountHex(1)),
          h.port().linkToMember(memberHex(2), accountHex(1)),
        ]);
        expect([...outcomes].sort()).toStrictEqual(['held', 'linked']);
        const winner = outcomes.indexOf('linked');
        const holders = (await h.storedMembers()).map(
          (row) => row.mycashback_linked_ids,
        );
        expect(holders[winner]).toStrictEqual([h.idOf(accountHex(1))]);
        expect(holders[1 - winner]).toBeUndefined();
      });
    });

    describe('storeEmailCode', () => {
      const fresh = {
        otpHash: 'synthetic-hash-new',
        expiresAt: minutesFromNow(10),
      };

      it("stores a new code with the store's defaults for a member with none, after the rows stored before it", async () => {
        const rows = [
          code(1, { userId: memberHex(2), otpHash: 'consumed' }),
          code(2, { target: OTHER_ADDRESS }),
          code(3, { channel: 'phone' }),
        ];
        await storeCodes(rows);
        await h.port().storeEmailCode(memberHex(1), ADDRESS, fresh);
        const stored = await h.storedCodes();
        expect(stored).toHaveLength(4);
        expect(stored.slice(0, 3)).toStrictEqual(
          rows.map(asStored).map(maybeWithoutVersion),
        );
        expect(stored[3]).toStrictEqual(
          withVersion(
            {
              _id: stored[3]._id,
              userId: h.idOf(memberHex(1)),
              channel: 'email',
              target: ADDRESS,
              ...fresh,
              attempts: 0,
              verified: false,
              linkedMyCashbackIds: [],
              conflictedMyCashbackIds: [],
              verifiedAt: null,
              createdAt: CONTRACT_NOW,
              updatedAt: CONTRACT_NOW,
            },
            0,
          ),
        );
      });

      it("replaces the member's email code for the address: hash, expiry, attempts back to 0, not verified, every other field kept", async () => {
        const rows = [
          code(1, { target: OTHER_ADDRESS }),
          code(2, { channel: 'phone', attempts: 2 }),
          code(3, {
            attempts: 3,
            verified: true,
            otpHash: 'consumed',
            verifiedAt: minutesFromNow(-30),
            linkedMyCashbackIds: [accountHex(1)],
            conflictedMyCashbackIds: [accountHex(2)],
            expiresAt: minutesFromNow(-20),
          }),
          code(4, { userId: memberHex(2), otpHash: 'consumed' }),
        ];
        await storeCodes(rows);
        await h.port().storeEmailCode(memberHex(1), ADDRESS, fresh);
        const expected = rows.map(asStored).map(maybeWithoutVersion);
        expected[2] = {
          ...expected[2],
          ...fresh,
          attempts: 0,
          verified: false,
          updatedAt: CONTRACT_NOW,
        };
        expect(await h.storedCodes()).toStrictEqual(expected);
      });

      it("rejects with the store's duplicate-key error, unchanged, and stores nothing when a unique key refuses the code", async () => {
        const rows = [
          code(1, {
            userId: memberHex(2),
            target: OTHER_ADDRESS,
            otpHash: fresh.otpHash,
          }),
          code(2, { otpHash: 'synthetic-hash-older' }),
        ];
        await storeCodes(rows);
        await h.fenceCodeHashes();
        const error = await failureOf(() =>
          h.port().storeEmailCode(memberHex(1), ADDRESS, fresh),
        );
        expect(error).not.toBe(ANSWERED);
        expect(error).toMatchObject(
          h.duplicateKeyErrorMatch ?? { code: 11000 },
        );
        expect(await h.storedCodes()).toStrictEqual(
          rows.map(asStored).map(maybeWithoutVersion),
        );
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().storeEmailCode(memberHex(1), ADDRESS, fresh),
        );
      });
    });

    describe('giveUpEmailCode', () => {
      it("deletes the member's email code for the address while it holds the hash, and nothing else", async () => {
        const rows = [
          code(1, { target: OTHER_ADDRESS, otpHash: 'synthetic-hash-given' }),
          code(2, { channel: 'phone', otpHash: 'synthetic-hash-given' }),
          code(3, {
            userId: memberHex(2),
            otpHash: 'synthetic-hash-given',
            verified: true,
          }),
          code(4, { otpHash: 'synthetic-hash-given' }),
        ];
        await storeCodes(rows);
        await h
          .port()
          .giveUpEmailCode(memberHex(1), ADDRESS, 'synthetic-hash-given');
        const expected = rows.map(asStored).map(maybeWithoutVersion);
        expected.splice(3, 1);
        expect(await h.storedCodes()).toStrictEqual(expected);
      });

      it('keeps the code when a newer code replaced its hash', async () => {
        const rows = [code(1, { otpHash: 'synthetic-hash-newer' })];
        await storeCodes(rows);
        await h
          .port()
          .giveUpEmailCode(memberHex(1), ADDRESS, 'synthetic-hash-given');
        expect(await h.storedCodes()).toStrictEqual(
          rows.map(asStored).map(maybeWithoutVersion),
        );
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h
            .brokenPort()
            .giveUpEmailCode(memberHex(1), ADDRESS, 'synthetic-hash-1'),
        );
      });
    });

    describe('findEmailCode', () => {
      it("answers the member's email code for the address, whatever its state, with its state fields only", async () => {
        await storeCodes([
          code(1, { target: OTHER_ADDRESS }),
          code(2, { userId: memberHex(2), otpHash: 'consumed' }),
          code(3, { channel: 'phone' }),
          code(4, {
            verified: true,
            otpHash: 'consumed',
            attempts: 4,
            expiresAt: minutesFromNow(-3),
          }),
        ]);
        const found = await h.port().findEmailCode(memberHex(1), ADDRESS);
        expectPlainRow(found);
        expect(found).toStrictEqual({
          verified: true,
          otpHash: 'consumed',
          expiresAt: minutesFromNow(-3),
          attempts: 4,
        });
      });

      it("answers the store's defaults for the state a stored code lacks", async () => {
        if (!(h.supportsMissingAttemptsVerified ?? true)) return;
        await storeCodes([without(code(1), 'attempts', 'verified')]);
        expect(
          await h.port().findEmailCode(memberHex(1), ADDRESS),
        ).toStrictEqual({
          verified: false,
          otpHash: 'synthetic-hash-1',
          expiresAt: minutesFromNow(5),
          attempts: 0,
        });
      });

      it('answers null when the member has no email code for the address', async () => {
        await storeCodes([
          code(1, { target: OTHER_ADDRESS }),
          code(2, { userId: memberHex(2) }),
          code(3, { channel: 'phone' }),
        ]);
        expect(await h.port().findEmailCode(memberHex(1), ADDRESS)).toBeNull();
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().findEmailCode(memberHex(1), ADDRESS),
        );
      });
    });

    describe('countWrongAttempt', () => {
      it('adds one to the attempts as read, stamps the update time and changes nothing else', async () => {
        const rows = [
          code(1, { target: OTHER_ADDRESS, attempts: 1 }),
          code(2, { attempts: 3 }),
        ];
        await storeCodes(rows);
        await h.port().countWrongAttempt(await readCode());
        const expected = rows.map(asStored).map(maybeWithoutVersion);
        expected[1] = { ...expected[1], attempts: 4, updatedAt: CONTRACT_NOW };
        expect(await h.storedCodes()).toStrictEqual(expected);
      });

      // #7943 review M1: the count is the attempts as read, plus one, even
      // when another write changed the stored attempts since the read. A
      // re-read or an atomic increment would store 6 here.
      it('counts on the attempts as read when the stored code changed since the read', async () => {
        const rows = [
          code(1, { target: OTHER_ADDRESS, attempts: 1 }),
          code(2, { attempts: 3 }),
        ];
        await storeCodes(rows);
        const found = await readCode();
        await h.removeCode(codeHex(2));
        await storeCodes([code(2, { attempts: 5 })]);
        await h.port().countWrongAttempt(found);
        const expected = rows.map(asStored).map(maybeWithoutVersion);
        expected[1] = { ...expected[1], attempts: 4, updatedAt: CONTRACT_NOW };
        expect(await h.storedCodes()).toStrictEqual(expected);
      });

      it('rejects and writes nothing when the code is no longer stored', async () => {
        const rows = [code(1, { target: OTHER_ADDRESS }), code(2)];
        await storeCodes(rows);
        const found = await readCode();
        await h.removeCode(codeHex(2));
        const error = await failureOf(() => h.port().countWrongAttempt(found));
        expect(error).not.toBe(ANSWERED);
        expect(await h.storedCodes()).toStrictEqual([
          maybeWithoutVersion(asStored(rows[0])),
        ]);
      });

      it("refuses a stored code the store's checks fail, and writes nothing", async () => {
        if (!(h.supportsNullExpiresAt ?? true)) return;
        const rows = [without(code(1), 'expiresAt')];
        await storeCodes(rows);
        const found = await readCode();
        const error = await failureOf(() => h.port().countWrongAttempt(found));
        expect(error).not.toBe(ANSWERED);
        expect(await h.storedCodes()).toStrictEqual(
          rows.map(asStored).map(maybeWithoutVersion),
        );
      });

      it('rejects a code it did not read, and writes nothing', async () => {
        const rows = [code(1)];
        await storeCodes(rows);
        const lookalike: MemberEmailClaimCode = { ...(await readCode()) };
        const error = await failureOf(() =>
          h.port().countWrongAttempt(lookalike),
        );
        expect(error).not.toBe(ANSWERED);
        expect(await h.storedCodes()).toStrictEqual(
          rows.map(asStored).map(maybeWithoutVersion),
        );
      });
    });

    describe('spendCode', () => {
      const spend = {
        verifiedAt: CONTRACT_NOW,
        linked: [accountHex(1), accountHex(2)],
        conflicted: [accountHex(3)],
      };

      it('spends the code as read: verified, the spent hash, the time and the accounts linked and found held', async () => {
        const rows = [
          code(1, { target: OTHER_ADDRESS }),
          code(2, { attempts: 2 }),
        ];
        await storeCodes(rows);
        const found = await readCode();
        await h.port().spendCode(found, spend);
        const expected = rows.map(asStored).map(maybeWithoutVersion);
        expected[1] = withVersion(
          {
            ...expected[1],
            verified: true,
            otpHash: 'consumed',
            verifiedAt: CONTRACT_NOW,
            linkedMyCashbackIds: spend.linked.map((hex) => h.idOf(hex)),
            conflictedMyCashbackIds: spend.conflicted.map((hex) => h.idOf(hex)),
            updatedAt: CONTRACT_NOW,
          },
          1,
        );
        expect(await h.storedCodes()).toStrictEqual(expected);
      });

      it('spends a code that linked nothing and found nothing held, with the lists and the version unchanged', async () => {
        const rows = [code(1, { attempts: 1 })];
        await storeCodes(rows);
        const found = await readCode();
        await h.port().spendCode(found, {
          verifiedAt: CONTRACT_NOW,
          linked: [],
          conflicted: [],
        });
        expect(await h.storedCodes()).toStrictEqual([
          {
            ...maybeWithoutVersion(asStored(rows[0])),
            verified: true,
            otpHash: 'consumed',
            verifiedAt: CONTRACT_NOW,
            updatedAt: CONTRACT_NOW,
          },
        ]);
      });

      // #7943 review M1: two verifies that read the same code. The first
      // spend changes the lists; the second, on its stale copy, is refused
      // and writes nothing (MongoDB: the save's version filter).
      it('refuses a spend of a stale copy once another spend changed the lists since the read, and writes nothing', async () => {
        const rows = [
          code(1, { target: OTHER_ADDRESS }),
          code(2, { attempts: 2 }),
        ];
        await storeCodes(rows);
        const first = await readCode();
        const second = await readCode();
        await h.port().spendCode(first, {
          verifiedAt: CONTRACT_NOW,
          linked: [accountHex(1)],
          conflicted: [],
        });
        const expected = rows.map(asStored).map(maybeWithoutVersion);
        expected[1] = withVersion(
          {
            ...expected[1],
            verified: true,
            otpHash: 'consumed',
            verifiedAt: CONTRACT_NOW,
            linkedMyCashbackIds: [h.idOf(accountHex(1))],
            updatedAt: CONTRACT_NOW,
          },
          1,
        );
        expect(await h.storedCodes()).toStrictEqual(expected);
        const error = await failureOf(() =>
          h.port().spendCode(second, {
            verifiedAt: minutesFromNow(1),
            linked: [accountHex(2)],
            conflicted: [accountHex(3)],
          }),
        );
        expect(error).not.toBe(ANSWERED);
        expect(await h.storedCodes()).toStrictEqual(expected);
      });

      // #7943 review M1: the same pair with no list change. That save sends
      // no version filter and adds nothing to the version, so the second
      // spend lands; no adapter may add a guard there.
      it('lets a spend of a stale copy land when neither spend changes the lists', async () => {
        const rows = [code(1, { attempts: 1 })];
        await storeCodes(rows);
        const first = await readCode();
        const second = await readCode();
        await h.port().spendCode(first, {
          verifiedAt: CONTRACT_NOW,
          linked: [],
          conflicted: [],
        });
        await h.port().spendCode(second, {
          verifiedAt: minutesFromNow(1),
          linked: [],
          conflicted: [],
        });
        expect(await h.storedCodes()).toStrictEqual([
          {
            ...maybeWithoutVersion(asStored(rows[0])),
            verified: true,
            otpHash: 'consumed',
            verifiedAt: minutesFromNow(1),
            updatedAt: CONTRACT_NOW,
          },
        ]);
      });

      it('rejects and writes nothing when the code is no longer stored', async () => {
        const rows = [code(1, { target: OTHER_ADDRESS }), code(2)];
        await storeCodes(rows);
        const found = await readCode();
        await h.removeCode(codeHex(2));
        const error = await failureOf(() => h.port().spendCode(found, spend));
        expect(error).not.toBe(ANSWERED);
        expect(await h.storedCodes()).toStrictEqual([
          maybeWithoutVersion(asStored(rows[0])),
        ]);
      });

      it("refuses a stored code the store's checks fail, and writes nothing", async () => {
        if (!(h.supportsNullExpiresAt ?? true)) return;
        const rows = [without(code(1), 'expiresAt')];
        await storeCodes(rows);
        const found = await readCode();
        const error = await failureOf(() => h.port().spendCode(found, spend));
        expect(error).not.toBe(ANSWERED);
        expect(await h.storedCodes()).toStrictEqual(
          rows.map(asStored).map(maybeWithoutVersion),
        );
      });

      it('rejects a code it did not read, and writes nothing', async () => {
        const rows = [code(1)];
        await storeCodes(rows);
        const lookalike: MemberEmailClaimCode = { ...(await readCode()) };
        const error = await failureOf(() =>
          h.port().spendCode(lookalike, spend),
        );
        expect(error).not.toBe(ANSWERED);
        expect(await h.storedCodes()).toStrictEqual(
          rows.map(asStored).map(maybeWithoutVersion),
        );
      });
    });
  });
}
