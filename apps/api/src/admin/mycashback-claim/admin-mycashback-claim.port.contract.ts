import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  AdminMyCashbackClaimPort,
  MyCashbackClaimCode,
} from './admin-mycashback-claim.port';

/**
 * The contract every `AdminMyCashbackClaimPort` adapter keeps (#6405 Part
 * Q1b, PR B). The MongoDB adapter runs it on a real replica set and on an
 * in-memory stand-in for its models and connection (CI); a later store runs
 * the same suite.
 *
 * Every read and write meets decoys: a code of the same member for another
 * contact, of another member for the same contact, of the same contact on
 * the other channel, codes that are verified, spent, expired or expire at
 * the very moment asked about, accounts stored under another number or
 * address, and members that are disabled, erased or asked for deletion.
 * Writes in a run are undone when the run fails after them. Two runs that
 * claim one account for two members link it once. A store failure is a
 * rejection, never false, null or an empty list.
 */
export type Row = Record<string, unknown>;

export interface AdminMyCashbackClaimContractHarness {
  port(): AdminMyCashbackClaimPort;
  /** Runs work in a transaction of the same store. */
  transactions(): TransactionPort;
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
   * such a key; it stands in for the per-member key's refusal of two writes
   * that race, which no store raises on demand.
   */
  fenceCodeHashes(): Promise<void>;
  /** The store's id for 24 hex digits (an ObjectId on MongoDB). */
  idOf(hex: string): unknown;
  /** A port whose store fails every read and refuses every write. */
  brokenPort(): AdminMyCashbackClaimPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
  /**
   * Optional Postgres capability flags (`0045_user_identity_and_erasure_tables.sql`
   * declares `expires_at` NOT NULL and omits `__v`; `0005_core_users.sql` stores
   * `anonymized_at` as SQL NULL without an explicit-null marker).
   */
  supportsNullExpiresAt?: boolean;
  supportsVersionField?: boolean;
  supportsNullAnonymizedAt?: boolean;
  /** `0045` enforces `uniq_live_mycashback_claim_contact` (one live unspent code per channel+target). */
  supportsMultipleLiveCodesPerContact?: boolean;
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
const memberHex = (n: number) => hexOf('6405b1', n);
const accountHex = (n: number) => hexOf('6405ac', n);
const codeHex = (n: number) => hexOf('6405cc', n);

const SEEDED = new Date('2099-11-01T05:00:00.000Z');
/** The clock the contract runs at: what a write stamps. */
const CONTRACT_NOW = new Date('2099-11-18T05:00:00.000Z');
const minutesFromNow = (minutes: number) =>
  new Date(CONTRACT_NOW.getTime() + minutes * 60_000);

const ADDRESS = 'claim-a@example.invalid';
const OTHER_ADDRESS = 'claim-b@example.invalid';

/** A code as stored, `n` its id; member 1's live code for ADDRESS by default. */
function code(n: number, row: Row = {}): Row {
  return {
    _id: codeHex(n),
    userId: memberHex(1),
    channel: 'email',
    target: ADDRESS,
    deliveryEmail: ADDRESS,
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
    market: 'TH',
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...row,
  };
}

/** A MyCashback account as stored. */
function account(n: number, row: Row = {}): Row {
  return {
    _id: accountHex(n),
    buyerId: `synthetic-buyer-${n}`,
    buyerToken: `synthetic-token-${n}`,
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

export function describeAdminMyCashbackClaimPortContract(
  name: string,
  makeHarness: () => AdminMyCashbackClaimContractHarness,
): void {
  describe(`AdminMyCashbackClaimPort contract: ${name}`, () => {
    let h: AdminMyCashbackClaimContractHarness;
    const withVersion = (row: Row, version: number): Row =>
      (h.supportsVersionField ?? true) ? { ...row, __v: version } : row;
    const maybeWithoutVersion = (row: Row): Row => {
      if (h.supportsVersionField ?? true) return row;
      const out = { ...row };
      delete out.__v;
      return out;
    };
    const maybeWithoutNullAnonymizedAt = (row: Row): Row => {
      if ((h.supportsNullAnonymizedAt ?? true) || row.anonymized_at !== null) {
        return row;
      }
      const out = { ...row };
      delete out.anonymized_at;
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
    const run = <T>(work: (tx: TransactionToken) => Promise<T>) =>
      h.transactions().run(work);

    const expectStoreDown = async (call: () => unknown) => {
      const error = await failureOf(call);
      expect(error).not.toBe(ANSWERED);
      expect(h.isStoreDownError(error)).toBe(true);
    };

    /** Runs `work` in a run that fails after it; checks the run's failure. */
    const failAfter = async (
      work: (tx: TransactionToken) => Promise<unknown>,
    ) => {
      const failure = new Error('the next write of the run failed');
      const error = await failureOf(() =>
        run(async (tx) => {
          await work(tx);
          throw failure;
        }),
      );
      expect(error).toBe(failure);
    };

    /** The code `findCode` answers for member `n` and ADDRESS; must exist. */
    const readCode = async (n = 1, target = ADDRESS) => {
      const found = await h.port().findCode(memberHex(n), 'email', target);
      if (!found) throw new Error('the seeded code was not found');
      return found;
    };

    describe('deleteExpiredCodes', () => {
      it("deletes the contact's unverified codes that expired by now, an expiry at now included, of every member, and keeps the rest", async () => {
        const multipleLive = h.supportsMultipleLiveCodesPerContact ?? true;
        const rows = [
          // Expired, not verified (its hash spent): deleted.
          code(1, {
            expiresAt: minutesFromNow(-1),
            otpHash: 'consumed',
          }),
          // Expires at this very moment, no verified field: deleted.
          ...(multipleLive
            ? [
                without(
                  code(2, { userId: memberHex(2), expiresAt: CONTRACT_NOW }),
                  'verified',
                ),
              ]
            : []),
          // Expired but verified: kept.
          code(3, {
            userId: memberHex(3),
            expiresAt: minutesFromNow(-1),
            verified: true,
          }),
          // Live: kept.
          code(4, { userId: memberHex(4) }),
          // Expired, another address: kept.
          code(5, { target: OTHER_ADDRESS, expiresAt: minutesFromNow(-1) }),
          // Expired, the same text on the phone channel: kept.
          code(6, {
            userId: memberHex(5),
            channel: 'phone',
            expiresAt: minutesFromNow(-1),
          }),
        ];
        await storeCodes(rows);
        await h.port().deleteExpiredCodes('email', ADDRESS, CONTRACT_NOW);
        expect(await h.storedCodes()).toStrictEqual(
          rows
            .slice(multipleLive ? 2 : 1)
            .map(asStored)
            .map(maybeWithoutVersion),
        );
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().deleteExpiredCodes('email', ADDRESS, CONTRACT_NOW),
        );
      });
    });

    describe('hasLiveCodeOfAnotherMember', () => {
      it("answers true for another member's live code for the contact", async () => {
        await storeCodes([code(1, { userId: memberHex(2) })]);
        expect(
          await h
            .port()
            .hasLiveCodeOfAnotherMember(
              memberHex(1),
              'email',
              ADDRESS,
              CONTRACT_NOW,
            ),
        ).toBe(true);
      });

      it("answers false for the member's own code and for codes that are verified, spent, expired, expiring now, of another address or channel", async () => {
        const multipleLive = h.supportsMultipleLiveCodesPerContact ?? true;
        await storeCodes([
          code(1),
          code(2, { userId: memberHex(2), verified: true }),
          code(3, { userId: memberHex(3), otpHash: 'consumed' }),
          ...(multipleLive
            ? [
                without(
                  code(4, {
                    userId: memberHex(4),
                    expiresAt: minutesFromNow(-1),
                  }),
                  'verified',
                ),
                without(
                  code(5, {
                    userId: memberHex(5),
                    expiresAt: CONTRACT_NOW,
                  }),
                  'verified',
                ),
              ]
            : []),
          code(6, { userId: memberHex(6), target: OTHER_ADDRESS }),
          code(7, { userId: memberHex(7), channel: 'phone' }),
        ]);
        expect(
          await h
            .port()
            .hasLiveCodeOfAnotherMember(
              memberHex(1),
              'email',
              ADDRESS,
              CONTRACT_NOW,
            ),
        ).toBe(false);
      });

      it('answers false for no code at all', async () => {
        expect(
          await h
            .port()
            .hasLiveCodeOfAnotherMember(
              memberHex(1),
              'email',
              ADDRESS,
              CONTRACT_NOW,
            ),
        ).toBe(false);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h
            .brokenPort()
            .hasLiveCodeOfAnotherMember(
              memberHex(1),
              'email',
              ADDRESS,
              CONTRACT_NOW,
            ),
        );
      });
    });

    describe('storeCode', () => {
      const fresh = {
        otpHash: 'synthetic-hash-new',
        deliveryEmail: 'delivery@example.invalid',
        expiresAt: minutesFromNow(10),
      };

      it("stores a new code with the store's defaults for a member with none, after the rows stored before it", async () => {
        const rows = [
          code(1, { userId: memberHex(2), otpHash: 'consumed' }),
          code(2, { target: OTHER_ADDRESS }),
        ];
        await storeCodes(rows);
        expect(
          await h.port().storeCode(memberHex(1), 'email', ADDRESS, fresh),
        ).toBe('stored');
        const stored = await h.storedCodes();
        expect(stored).toHaveLength(3);
        expect(stored.slice(0, 2)).toStrictEqual(
          rows.map(asStored).map(maybeWithoutVersion),
        );
        expect(stored[2]).toStrictEqual(
          withVersion(
            {
              _id: stored[2]._id,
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

      it("replaces the member's code for the contact: hash, address, expiry, attempts back to 0, not verified, every other field kept", async () => {
        const rows = [
          code(1, { target: OTHER_ADDRESS }),
          code(2, {
            attempts: 3,
            verified: true,
            otpHash: 'consumed',
            verifiedAt: minutesFromNow(-30),
            linkedMyCashbackIds: [accountHex(1)],
            conflictedMyCashbackIds: [accountHex(2)],
            expiresAt: minutesFromNow(-20),
          }),
          code(3, { userId: memberHex(2), otpHash: 'consumed' }),
          code(4, { channel: 'phone' }),
        ];
        await storeCodes(rows);
        expect(
          await h.port().storeCode(memberHex(1), 'email', ADDRESS, fresh),
        ).toBe('stored');
        const expected = rows.map(asStored).map(maybeWithoutVersion);
        expected[1] = {
          ...expected[1],
          ...fresh,
          attempts: 0,
          verified: false,
          updatedAt: CONTRACT_NOW,
        };
        expect(await h.storedCodes()).toStrictEqual(expected);
      });

      it('stores a code beside live codes of other members for the contact', async () => {
        if (!(h.supportsMultipleLiveCodesPerContact ?? true)) return;
        const rows = [code(1, { userId: memberHex(2) })];
        await storeCodes(rows);
        expect(
          await h.port().storeCode(memberHex(1), 'email', ADDRESS, fresh),
        ).toBe('stored');
        const stored = await h.storedCodes();
        expect(stored[0]).toStrictEqual(maybeWithoutVersion(asStored(rows[0])));
        expect(stored[1]).toMatchObject({
          userId: h.idOf(memberHex(1)),
          target: ADDRESS,
          otpHash: fresh.otpHash,
        });
      });

      it('answers duplicate and stores nothing when a unique key refuses the code', async () => {
        if (!(h.supportsMultipleLiveCodesPerContact ?? true)) return;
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
        expect(
          await h.port().storeCode(memberHex(1), 'email', OTHER_ADDRESS, {
            ...fresh,
            otpHash: 'synthetic-hash-other',
          }),
        ).toBe('stored');
        const before = await h.storedCodes();
        expect(
          await h.port().storeCode(memberHex(1), 'email', ADDRESS, fresh),
        ).toBe('duplicate');
        expect(await h.storedCodes()).toStrictEqual(before);
        expect(
          await h.port().storeCode(memberHex(3), 'email', ADDRESS, fresh),
        ).toBe('duplicate');
        expect(await h.storedCodes()).toStrictEqual(before);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().storeCode(memberHex(1), 'email', ADDRESS, fresh),
        );
      });
    });

    describe('giveUpCode', () => {
      it("deletes the member's code for the contact while it holds the hash, and nothing else", async () => {
        const rows = [
          code(1, { target: OTHER_ADDRESS, otpHash: 'synthetic-hash-given' }),
          code(2, { otpHash: 'synthetic-hash-given' }),
          code(3, {
            userId: memberHex(2),
            otpHash: 'synthetic-hash-given',
            verified: true,
          }),
          code(4, { channel: 'phone', otpHash: 'synthetic-hash-given' }),
        ];
        await storeCodes(rows);
        await h
          .port()
          .giveUpCode(memberHex(1), 'email', ADDRESS, 'synthetic-hash-given');
        const expected = rows.map(asStored).map(maybeWithoutVersion);
        expected.splice(1, 1);
        expect(await h.storedCodes()).toStrictEqual(expected);
      });

      it('keeps the code when a newer code replaced its hash', async () => {
        const rows = [code(1, { otpHash: 'synthetic-hash-newer' })];
        await storeCodes(rows);
        await h
          .port()
          .giveUpCode(memberHex(1), 'email', ADDRESS, 'synthetic-hash-given');
        expect(await h.storedCodes()).toStrictEqual(
          rows.map(asStored).map(maybeWithoutVersion),
        );
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h
            .brokenPort()
            .giveUpCode(memberHex(1), 'email', ADDRESS, 'synthetic-hash-1'),
        );
      });
    });

    describe('findCode', () => {
      it("answers the member's code for the contact, whatever its state, with its state fields only", async () => {
        await storeCodes([
          code(1, { target: OTHER_ADDRESS }),
          code(2, { userId: memberHex(2), otpHash: 'consumed' }),
          code(3, { channel: 'phone' }),
          code(4, {
            verified: true,
            otpHash: 'consumed',
            attempts: 4,
            expiresAt: minutesFromNow(-3),
            deliveryEmail: 'mailed@example.invalid',
          }),
        ]);
        const found = await h.port().findCode(memberHex(1), 'email', ADDRESS);
        expectPlainRow(found);
        expect(found).toStrictEqual({
          verified: true,
          otpHash: 'consumed',
          expiresAt: minutesFromNow(-3),
          attempts: 4,
          deliveryEmail: 'mailed@example.invalid',
        });
      });

      it("answers the store's defaults for the state a stored code lacks", async () => {
        await storeCodes([
          without(code(1), 'attempts', 'verified', 'deliveryEmail'),
        ]);
        expect(
          await h.port().findCode(memberHex(1), 'email', ADDRESS),
        ).toStrictEqual({
          verified: false,
          otpHash: 'synthetic-hash-1',
          expiresAt: minutesFromNow(5),
          attempts: 0,
          deliveryEmail: undefined,
        });
      });

      it('answers null when the member has no code for the contact', async () => {
        await storeCodes([
          code(1, { target: OTHER_ADDRESS }),
          code(2, { userId: memberHex(2) }),
        ]);
        expect(
          await h.port().findCode(memberHex(1), 'email', ADDRESS),
        ).toBeNull();
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().findCode(memberHex(1), 'email', ADDRESS),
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
        const lookalike: MyCashbackClaimCode = { ...(await readCode()) };
        const error = await failureOf(() =>
          h.port().countWrongAttempt(lookalike),
        );
        expect(error).not.toBe(ANSWERED);
        expect(await h.storedCodes()).toStrictEqual(
          rows.map(asStored).map(maybeWithoutVersion),
        );
      });
    });

    /** An account as a read answers it. */
    const asCandidate = (row: Row) => ({
      id: row._id,
      phoneNumber: row.phoneNumber,
      email: row.email,
      banned: row.banned,
    });

    describe('findAccountsByPhone', () => {
      it('answers the accounts stored under any of the numbers, exactly, each with its id, phone, email and banned flag as stored, in stored order', async () => {
        const rows = [
          account(1, { phoneNumber: '+66800000201' }),
          account(2, { phoneNumber: '0800000999' }),
          account(3, { phoneNumber: '0800000201', banned: true }),
          without(
            account(4, { phoneNumber: '+66800000201' }),
            'banned',
            'email',
          ),
          account(5, { phoneNumber: '+668000002010' }),
        ];
        await storeAccounts(rows);
        const found = await h
          .port()
          .findAccountsByPhone(['+66800000201', '0800000201'], 21);
        expectPlainRow(found);
        expect(found).toStrictEqual(
          [rows[0], rows[2], rows[3]].map(asCandidate),
        );
      });

      it('answers at most `limit` accounts', async () => {
        const rows = [1, 2, 3].map((n) =>
          account(n, { phoneNumber: '+66800000201' }),
        );
        await storeAccounts(rows);
        expect(
          await h.port().findAccountsByPhone(['+66800000201'], 2),
        ).toStrictEqual(rows.slice(0, 2).map(asCandidate));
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
      it('answers the accounts stored under any of the addresses in any letter case, each as stored, in stored order', async () => {
        const rows = [
          account(1, { email: 'CLAIM-A@EXAMPLE.INVALID' }),
          account(2, { email: 'claim-z@example.invalid' }),
          account(3, { email: 'claim-c@example.invalid', banned: true }),
          account(4, { email: 'claim-a@example.invalid.other' }),
        ];
        await storeAccounts(rows);
        const found = await h
          .port()
          .findAccountsByEmail([ADDRESS, 'claim-c@example.invalid'], 21);
        expectPlainRow(found);
        expect(found).toStrictEqual([rows[0], rows[2]].map(asCandidate));
      });

      it('answers at most `limit` accounts', async () => {
        const rows = [1, 2, 3].map((n) => account(n, { email: ADDRESS }));
        await storeAccounts(rows);
        expect(await h.port().findAccountsByEmail([ADDRESS], 2)).toStrictEqual(
          rows.slice(0, 2).map(asCandidate),
        );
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

    const LINK = { linkedAt: CONTRACT_NOW, linkedBy: 'admin:synthetic-op' };

    describe('findLinkHolder', () => {
      it('answers the member that holds the account, and null for an account no member holds', async () => {
        await storeMembers([
          member(1, { mycashback_linked_ids: [accountHex(1), accountHex(2)] }),
          member(2, { mycashback_linked_ids: [accountHex(3)] }),
          member(3),
        ]);
        const [held, free] = await run(async (tx) => [
          await h.port().findLinkHolder(accountHex(2), tx),
          await h.port().findLinkHolder(accountHex(9), tx),
        ]);
        expect(held).toBe(memberHex(1));
        expect(free).toBeNull();
      });

      it('reads in the run: finds the member the same run linked', async () => {
        await storeMembers([member(1), member(2)]);
        const holder = await run(async (tx) => {
          await h.port().linkToMember(memberHex(2), accountHex(5), LINK, tx);
          return h.port().findLinkHolder(accountHex(5), tx);
        });
        expect(holder).toBe(memberHex(2));
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          run((tx) => h.brokenPort().findLinkHolder(accountHex(1), tx)),
        );
      });
    });

    describe('linkToMember', () => {
      it('links the account once, keeps what the member holds, stamps the link and clears the release stamp, on that member only', async () => {
        const rows = [
          member(1, {
            mycashback_linked_ids: [accountHex(1)],
            mycashback_linked_at: SEEDED,
            mycashback_linked_by: 'admin:earlier-op',
            mycashback_link_released_at: SEEDED,
          }),
          member(2, { mycashback_link_released_at: SEEDED }),
        ];
        await storeMembers(rows);
        expect(
          await run((tx) =>
            h.port().linkToMember(memberHex(1), accountHex(2), LINK, tx),
          ),
        ).toBe(true);
        const expected = rows.map(asStored);
        expected[0] = {
          ...without(expected[0], 'mycashback_link_released_at'),
          mycashback_linked_ids: [h.idOf(accountHex(1)), h.idOf(accountHex(2))],
          mycashback_linked_at: CONTRACT_NOW,
          mycashback_linked_by: 'admin:synthetic-op',
          updatedAt: CONTRACT_NOW,
        };
        expect(await h.storedMembers()).toStrictEqual(expected);
      });

      it('adds an account the member already holds only once', async () => {
        await storeMembers([
          member(1, { mycashback_linked_ids: [accountHex(1)] }),
        ]);
        expect(
          await run((tx) =>
            h.port().linkToMember(memberHex(1), accountHex(1), LINK, tx),
          ),
        ).toBe(true);
        expect(
          (await h.storedMembers())[0].mycashback_linked_ids,
        ).toStrictEqual([h.idOf(accountHex(1))]);
      });

      it('answers false and writes nothing for a member who is disabled, erased, asked for deletion or not stored', async () => {
        const rows = [
          member(1, { disabled: true }),
          member(2, { anonymized_at: SEEDED }),
          member(3, { deletion_requested_at: SEEDED }),
          member(4, { disabled: false, anonymized_at: null }),
        ];
        await storeMembers(rows);
        for (const n of [1, 2, 3, 9]) {
          expect(
            await run((tx) =>
              h.port().linkToMember(memberHex(n), accountHex(1), LINK, tx),
            ),
          ).toBe(false);
        }
        expect(await h.storedMembers()).toStrictEqual(
          rows.map(asStored).map(maybeWithoutNullAnonymizedAt),
        );
      });

      it('commits nothing when the run fails after the write', async () => {
        const rows = [member(1)];
        await storeMembers(rows);
        await failAfter((tx) =>
          h.port().linkToMember(memberHex(1), accountHex(1), LINK, tx),
        );
        expect(await h.storedMembers()).toStrictEqual(
          rows.map(asStored).map(maybeWithoutNullAnonymizedAt),
        );
      });

      it('ends the run with DuplicateKeyError when another member already holds the account, and commits nothing', async () => {
        const rows = [
          member(1, { mycashback_linked_ids: [accountHex(1)] }),
          member(2),
        ];
        await storeMembers(rows);
        const error = await failureOf(() =>
          run((tx) =>
            h.port().linkToMember(memberHex(2), accountHex(1), LINK, tx),
          ),
        );
        expect(error).toBeInstanceOf(DuplicateKeyError);
        expect(await h.storedMembers()).toStrictEqual(
          rows.map(asStored).map(maybeWithoutNullAnonymizedAt),
        );
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          run((tx) =>
            h.brokenPort().linkToMember(memberHex(1), accountHex(1), LINK, tx),
          ),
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
        await run((tx) => h.port().spendCode(found, spend, tx));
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

      it('commits neither the link nor the spent code when the run fails after both writes', async () => {
        const codes = [code(1)];
        const members = [member(1)];
        await storeCodes(codes);
        await storeMembers(members);
        const found = await readCode();
        await failAfter(async (tx) => {
          await h.port().linkToMember(memberHex(1), accountHex(1), LINK, tx);
          await h
            .port()
            .spendCode(
              found,
              { ...spend, linked: [accountHex(1)], conflicted: [] },
              tx,
            );
        });
        expect(await h.storedCodes()).toStrictEqual(
          codes.map(asStored).map(maybeWithoutVersion),
        );
        expect(await h.storedMembers()).toStrictEqual(members.map(asStored));
      });

      it('rolls the link back when the spend is refused because the code is gone', async () => {
        const members = [member(1)];
        await storeCodes([code(1)]);
        await storeMembers(members);
        const found = await readCode();
        await h.removeCode(codeHex(1));
        const error = await failureOf(() =>
          run(async (tx) => {
            await h.port().linkToMember(memberHex(1), accountHex(1), LINK, tx);
            await h.port().spendCode(found, spend, tx);
          }),
        );
        expect(error).not.toBe(ANSWERED);
        expect(await h.storedCodes()).toStrictEqual([]);
        expect(await h.storedMembers()).toStrictEqual(members.map(asStored));
      });

      it("refuses a stored code the store's checks fail, and writes nothing", async () => {
        if (!(h.supportsNullExpiresAt ?? true)) return;
        const rows = [without(code(1), 'expiresAt')];
        await storeCodes(rows);
        const found = await readCode();
        const error = await failureOf(() =>
          run((tx) => h.port().spendCode(found, spend, tx)),
        );
        expect(error).not.toBe(ANSWERED);
        expect(await h.storedCodes()).toStrictEqual(
          rows.map(asStored).map(maybeWithoutVersion),
        );
      });

      it('rejects a code it did not read, and writes nothing', async () => {
        const rows = [code(1)];
        await storeCodes(rows);
        const lookalike: MyCashbackClaimCode = { ...(await readCode()) };
        const error = await failureOf(() =>
          run((tx) => h.port().spendCode(lookalike, spend, tx)),
        );
        expect(error).not.toBe(ANSWERED);
        expect(await h.storedCodes()).toStrictEqual(
          rows.map(asStored).map(maybeWithoutVersion),
        );
      });
    });

    describe('two verifies racing for one account', () => {
      it('links the account once: one run links it, the other runs again and finds it held', async () => {
        await storeMembers([member(1), member(2)]);
        await storeCodes([
          code(1),
          code(2, { userId: memberHex(2), otpHash: 'consumed' }),
        ]);
        const codes = [await readCode(1), await readCode(2)];
        // Both runs read the account as free before either links it.
        let reads = 0;
        let bothRead!: () => void;
        const barrier = new Promise<void>((resolve) => {
          bothRead = resolve;
        });
        const attempts = [0, 0];
        const claim = (racer: 0 | 1) =>
          run(async (tx) => {
            attempts[racer] += 1;
            const memberId = memberHex(racer + 1);
            const holder = await h.port().findLinkHolder(accountHex(1), tx);
            if (attempts[racer] === 1) {
              reads += 1;
              if (reads === 2) bothRead();
              await barrier;
            }
            const linked = holder
              ? false
              : await h.port().linkToMember(memberId, accountHex(1), LINK, tx);
            await h.port().spendCode(
              codes[racer],
              {
                verifiedAt: CONTRACT_NOW,
                linked: linked ? [accountHex(1)] : [],
                conflicted: holder ? [accountHex(1)] : [],
              },
              tx,
            );
            return { holder, linked };
          });
        const outcomes = await Promise.all([claim(0), claim(1)]);
        const winner = outcomes.findIndex((outcome) => outcome.linked);
        expect(winner).toBeGreaterThanOrEqual(0);
        const loser = 1 - winner;
        expect(outcomes[winner]).toStrictEqual({ holder: null, linked: true });
        expect(outcomes[loser]).toStrictEqual({
          holder: memberHex(winner + 1),
          linked: false,
        });
        expect(attempts[loser]).toBeGreaterThan(1);
        const holders = (await h.storedMembers()).map(
          (row) => row.mycashback_linked_ids,
        );
        expect(holders[winner]).toStrictEqual([h.idOf(accountHex(1))]);
        expect(holders[loser]).toBeUndefined();
        const spent = await h.storedCodes();
        expect(spent[winner].linkedMyCashbackIds).toStrictEqual([
          h.idOf(accountHex(1)),
        ]);
        expect(spent[loser].conflictedMyCashbackIds).toStrictEqual([
          h.idOf(accountHex(1)),
        ]);
        expect(spent.map((row) => row.otpHash)).toStrictEqual([
          'consumed',
          'consumed',
        ]);
      });
    });
  });
}
