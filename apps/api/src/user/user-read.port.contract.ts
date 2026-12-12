import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import { describeUserReadIngestCases } from './user-read-ingest.contract-cases';
import { describeUserReadListCases } from './user-read-0c.contract-cases';

import type {
  UserActivityMemberRow,
  UserEmailVerifiedRow,
  UserGoGoPassMemberRow,
  UserMarketRow,
  UserMemberSummaryRow,
  UserMyCashbackClaimSubjectRow,
  UserReadPort,
  UserTermsAcceptanceRow,
} from './user-read.port';

/**
 * The contract every `UserReadPort` adapter keeps (#6399 Part 0). The
 * MongoDB adapter runs it now; a later Postgres adapter runs the same
 * suite, so the two cannot drift.
 */
export interface UserReadContractHarness {
  /** A port over the members the suite empties before each test. */
  port(): UserReadPort;
  /** Empties the members. */
  reset(): Promise<void>;
  /** Every stored row, read outside the port, without `_id` and `__v`. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** Inserts one row outside the port. `_id` is an ObjectId. */
  store(row: Record<string, unknown>): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): UserReadPort;
  /**
   * A port over a store whose rows each cost `msPerRow` to read, so a
   * market read with no time limit takes at least `slowReadMs`.
   */
  slowPort(): UserReadPort;
  msPerRow: number;
  slowReadMs: number;
  /**
   * Time the limit test allows for the network round trips of a limited
   * read, on top of the limit itself. Leave it out (0) for a local store.
   */
  roundTripAllowanceMs?: number;
  /** True for the error the database raises when a read passes its limit. */
  isTimeLimitError(error: unknown): boolean;
  /**
   * True only for the broken store's own failure. A swallowed read, or a
   * different error, is false.
   */
  isStoreDownError(error: unknown): boolean;
  /**
   * True when the backing schema distinguishes omitted keys from explicit BSON
   * `null`. Defaults to true; PostgreSQL `0005_core_users.sql` treats SQL NULL
   * as omitted (no null-marker columns on `users`).
   */
  supportsExplicitNullKeys?: boolean;
  /**
   * True when the backing schema permits non-ObjectId `merged_into_user_id`
   * values. Defaults to true; PostgreSQL `0005_core_users.sql` enforces
   * `CHECK (merged_into_user_id ~ '^[0-9a-f]{24}$')`.
   */
  supportsNonObjectIdMergePointers?: boolean;
  /**
   * True when `findMergeLinkById` answers a merge pointer that is not an id
   * raw. Defaults to {@link supportsNonObjectIdMergePointers}. PostgreSQL
   * holds such a pointer in `merged_into_user_id_raw`, as the move's encoder
   * writes it, and the merge-link read answers it from there (#9096).
   */
  supportsNonObjectIdMergeLinks?: boolean;
}

/** The market read's bound, documented on `findMarketById`. */
const USER_MARKET_READ_LIMIT_MS = 2_000;
const MARKET_LIMIT_MARGIN_MS = 150;
/** A limit applied this many times too large must still fail the test. */
const MARKET_LIMIT_TOO_LARGE = 3;

/**
 * The time the bounded market read must finish inside: the 2 second limit,
 * two rows, the margin and the harness's round trip allowance. The
 * allowance must never let a limit three times too large pass.
 */
function marketReadBound(msPerRow: number, allowanceMs = 0): number {
  return readBound('market', USER_MARKET_READ_LIMIT_MS, msPerRow, allowanceMs);
}

/** The GoGoPass member read's bound, documented on `findGoGoPassMemberById`. */
const GOGOPASS_MEMBER_READ_LIMIT_MS = 5_000;

function gogopassReadBound(msPerRow: number, allowanceMs = 0): number {
  return readBound(
    'GoGoPass member',
    GOGOPASS_MEMBER_READ_LIMIT_MS,
    msPerRow,
    allowanceMs,
  );
}

function readBound(
  name: string,
  limitMs: number,
  msPerRow: number,
  allowanceMs: number,
): number {
  const bound = limitMs + 2 * msPerRow + MARKET_LIMIT_MARGIN_MS + allowanceMs;
  const tooLarge = MARKET_LIMIT_TOO_LARGE * limitMs;
  if (bound >= tooLarge) {
    throw new Error(
      `the server is too far away to test the ${name} limit: a round trip allowance of ${allowanceMs} ms makes the bound ${bound} ms, which is not below ${tooLarge} ms`,
    );
  }
  return bound;
}

async function storeDown(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => undefined,
    (caught: unknown) => caught,
  );
}

const PRESENT = '639900000000000000000001';
const OTHER = '639900000000000000000002';
const ABSENT = '639900000000000000000099';
const NOT_AN_ID = 'not-an-object-id';

function member(
  id: string,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  return {
    _id: new Types.ObjectId(id),
    id_firebase: id,
    email: `${id}@example.com`,
    username: `user-${id}`,
    name: 'Secret Name',
    ...fields,
  };
}

function keysOf(row: object): string[] {
  return Object.keys(row).sort();
}

export function describeUserReadPortContract(
  name: string,
  harness: () => UserReadContractHarness,
): void {
  describe(`UserReadPort contract: ${name}`, () => {
    let h: UserReadContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('a member who is not stored does not exist', async () => {
      await expect(h.port().existsById(ABSENT)).resolves.toBe(false);
    });

    it('a stored member exists, and a different id does not', async () => {
      await h.store(member(PRESENT, { market: 'TH', email_verified: true }));
      await h.store(member(OTHER, { market: 'VN', email_verified: false }));

      await expect(h.port().existsById(PRESENT)).resolves.toBe(true);
      await expect(h.port().existsById(OTHER)).resolves.toBe(true);
      await expect(h.port().existsById(ABSENT)).resolves.toBe(false);
    });

    it('an id that is not an ObjectId throws, it is not a miss', async () => {
      await h.store(member(PRESENT, { market: 'TH', email_verified: true }));
      const port = h.port();

      await expect(port.existsById(NOT_AN_ID)).rejects.toThrow();
      await expect(port.findMarketById(NOT_AN_ID)).rejects.toThrow();
      await expect(port.findEmailVerifiedById(NOT_AN_ID)).rejects.toThrow();
      await expect(port.findTermsAcceptanceById(NOT_AN_ID)).rejects.toThrow();
      await expect(port.findGoGoPassMemberById(NOT_AN_ID)).rejects.toThrow();
      await expect(
        port.findMyCashbackClaimSubjectById(NOT_AN_ID),
      ).rejects.toThrow();
      await expect(port.findMemberSummaryById(NOT_AN_ID)).rejects.toThrow();
      await expect(port.findActivityMemberById(NOT_AN_ID)).rejects.toThrow();
      await expect(
        port.findActivityMemberByMyCashbackId(NOT_AN_ID),
      ).resolves.toBeNull();
      await expect(port.existsById(PRESENT)).resolves.toBe(true);
    });

    it('the market read returns only that member market and no other field', async () => {
      await h.store(
        member(PRESENT, { market: 'TH', email_verified: true, mobile: '080' }),
      );
      await h.store(member(OTHER, { market: 'VN', email_verified: false }));

      const row = await h.port().findMarketById(PRESENT);

      expectPlainRow(row);
      expect(keysOf(row as UserMarketRow)).toEqual(['_id', 'market']);
      expect(String((row as UserMarketRow)._id)).toBe(PRESENT);
      expect((row as UserMarketRow).market).toBe('TH');
      expect(row).not.toHaveProperty('email');
      expect(row).not.toHaveProperty('username');
      expect(row).not.toHaveProperty('name');
      expect(row).not.toHaveProperty('email_verified');
      expect(row).not.toHaveProperty('mobile');

      const other = await h.port().findMarketById(OTHER);
      expect((other as UserMarketRow).market).toBe('VN');
    });

    it('a stored member with no market field comes back as _id only', async () => {
      await h.store(member(PRESENT, { email_verified: false }));

      const row = await h.port().findMarketById(PRESENT);

      expectPlainRow(row);
      expect(keysOf(row as UserMarketRow)).toEqual(['_id']);
      expect(row).not.toHaveProperty('market');
      expect(row).not.toHaveProperty('email');
    });

    it('a stored null market stays null', async () => {
      if (h.supportsExplicitNullKeys === false) return;
      await h.store(member(PRESENT, { market: null }));

      const row = await h.port().findMarketById(PRESENT);

      expectPlainRow(row);
      expect(keysOf(row as UserMarketRow)).toEqual(['_id', 'market']);
      expect((row as UserMarketRow).market).toBeNull();
    });

    it('a market read of a missing member is null', async () => {
      await h.store(member(PRESENT, { market: 'TH' }));

      await expect(h.port().findMarketById(ABSENT)).resolves.toBeNull();
    });

    it('the email-verified read returns that flag and no other field', async () => {
      await h.store(
        member(PRESENT, { market: 'TH', email_verified: true, mobile: '080' }),
      );
      await h.store(member(OTHER, { market: 'VN', email_verified: false }));

      const row = await h.port().findEmailVerifiedById(PRESENT);

      expectPlainRow(row);
      expect(keysOf(row as UserEmailVerifiedRow)).toEqual([
        '_id',
        'email_verified',
      ]);
      expect(String((row as UserEmailVerifiedRow)._id)).toBe(PRESENT);
      expect((row as UserEmailVerifiedRow).email_verified).toBe(true);
      expect(row).not.toHaveProperty('email');
      expect(row).not.toHaveProperty('market');
      expect(row).not.toHaveProperty('name');
      expect(row).not.toHaveProperty('username');
      expect(row).not.toHaveProperty('mobile');

      const other = await h.port().findEmailVerifiedById(OTHER);
      expect((other as UserEmailVerifiedRow).email_verified).toBe(false);
    });

    it('a member with no email_verified field comes back as _id only', async () => {
      await h.store(member(PRESENT, { market: 'TH' }));

      const row = await h.port().findEmailVerifiedById(PRESENT);

      expectPlainRow(row);
      expect(keysOf(row as UserEmailVerifiedRow)).toEqual(['_id']);
      expect(row).not.toHaveProperty('email_verified');
      expect(row).not.toHaveProperty('email');
    });

    it('an email-verified read of a missing member is null', async () => {
      await h.store(member(PRESENT, { email_verified: true }));

      await expect(h.port().findEmailVerifiedById(ABSENT)).resolves.toBeNull();
    });

    it('a read does not write', async () => {
      await h.store(member(PRESENT, { market: 'TH', email_verified: true }));
      const before = await h.stored();

      await h.port().existsById(PRESENT);
      await h.port().findMarketById(PRESENT);
      await h.port().findEmailVerifiedById(PRESENT);
      await h.port().findTermsAcceptanceById(PRESENT);
      await h.port().findGoGoPassMemberById(PRESENT);
      await h.port().findMyCashbackClaimSubjectById(PRESENT);
      await h.port().findMemberSummaryById(PRESENT);
      await h.port().findActivityMemberById(PRESENT);
      await h.port().findActivityMemberByMyCashbackId(PRESENT);
      await h.port().findAdminLookupMembers({ kind: 'id', id: PRESENT }, 'all');
      await h.port().findMemberMarketsByIdsInScope([PRESENT], 'all');
      await h
        .port()
        .findMembersForExactLookup({ kind: 'id', id: PRESENT }, 'all');
      await h
        .port()
        .listMembersForUniversalSearch([{ kind: 'id', id: PRESENT }], 5, 'all');
      await h.port().findUniversalSearchMembersByIds([PRESENT], 5, 'all');
      await h.port().listMemberIdsBySearchAndMarket({ kind: 'none' }, 'all');
      await h.port().filterMemberIdsInScope([PRESENT], { kind: 'none' }, 'all');
      await h.port().listMemberIdsByEmailSearch('member', 500);
      await h.port().listMemberIdsInMarketScope(['TH']);
      await h.port().findMembersByLinkedMyCashbackIds([PRESENT]);

      expect(await h.stored()).toEqual(before);
    });

    it('the market read stops at 2 seconds and throws, it does not answer', async () => {
      const bound = marketReadBound(h.msPerRow, h.roundTripAllowanceMs);
      expect(h.slowReadMs).toBeGreaterThan(bound);
      const started = Date.now();
      const error = await storeDown(() => h.slowPort().findMarketById(PRESENT));
      const elapsed = Date.now() - started;
      expect(h.isTimeLimitError(error)).toBe(true);
      expect(elapsed).toBeLessThan(bound);
    });

    it('the GoGoPass member read stops at 5 seconds and throws, it does not answer', async () => {
      const bound = gogopassReadBound(h.msPerRow, h.roundTripAllowanceMs);
      expect(h.slowReadMs).toBeGreaterThan(bound);
      const started = Date.now();
      const error = await storeDown(() =>
        h.slowPort().findGoGoPassMemberById(PRESENT),
      );
      const elapsed = Date.now() - started;
      expect(h.isTimeLimitError(error)).toBe(true);
      expect(elapsed).toBeLessThan(bound);
    });

    it('the terms read returns only those fields', async () => {
      const acceptedAt = new Date('2026-08-02T00:00:00.000Z');
      const attestedAt = new Date('2026-07-01T00:00:00.000Z');
      await h.store(
        member(PRESENT, {
          terms_version_accepted: '2.3',
          terms_content_sha256_accepted: 'a'.repeat(64),
          terms_accepted_at: acceptedAt,
          age_attested_at: attestedAt,
          market: 'TH',
        }),
      );

      const row = await h.port().findTermsAcceptanceById(PRESENT);

      expectPlainRow(row);
      expect(keysOf(row as UserTermsAcceptanceRow)).toEqual([
        '_id',
        'age_attested_at',
        'terms_accepted_at',
        'terms_content_sha256_accepted',
        'terms_version_accepted',
      ]);
      expect((row as UserTermsAcceptanceRow).terms_version_accepted).toBe(
        '2.3',
      );
      expect(row).not.toHaveProperty('email');
      expect(row).not.toHaveProperty('market');
      await expect(
        h.port().findTermsAcceptanceById(ABSENT),
      ).resolves.toBeNull();
    });

    it('the GoGoPass member read returns only username, market and erasure', async () => {
      await h.store(
        member(PRESENT, {
          username: 'member-one',
          market: 'TH',
          anonymized_at: null,
          email: 'secret@example.com',
        }),
      );

      const row = await h.port().findGoGoPassMemberById(PRESENT);

      expectPlainRow(row);
      const expectedKeys =
        h.supportsExplicitNullKeys === false
          ? ['_id', 'market', 'username']
          : ['_id', 'anonymized_at', 'market', 'username'];
      expect(keysOf(row as UserGoGoPassMemberRow)).toEqual(expectedKeys);
      expect((row as UserGoGoPassMemberRow).username).toBe('member-one');
      expect((row as UserGoGoPassMemberRow).market).toBe('TH');
      if (h.supportsExplicitNullKeys !== false) {
        expect((row as UserGoGoPassMemberRow).anonymized_at).toBeNull();
      } else {
        expect((row as UserGoGoPassMemberRow).anonymized_at).toBeUndefined();
      }
      expect(row).not.toHaveProperty('email');
      await expect(h.port().findGoGoPassMemberById(ABSENT)).resolves.toBeNull();
    });

    it('the claim subject is a plain row of only the link fields', async () => {
      const requested = new Date('2026-09-01T00:00:00.000Z');
      await h.store(
        member(PRESENT, {
          market: 'VN',
          country: 'VN',
          disabled: false,
          anonymized_at: null,
          deletion_requested_at: requested,
          email: 'secret@example.com',
        }),
      );

      const row = await h.port().findMyCashbackClaimSubjectById(PRESENT);

      expectPlainRow(row);
      const expectedKeys =
        h.supportsExplicitNullKeys === false
          ? ['_id', 'country', 'deletion_requested_at', 'disabled', 'market']
          : [
              '_id',
              'anonymized_at',
              'country',
              'deletion_requested_at',
              'disabled',
              'market',
            ];
      expect(keysOf(row as UserMyCashbackClaimSubjectRow)).toEqual(
        expectedKeys,
      );
      expect((row as UserMyCashbackClaimSubjectRow).market).toBe('VN');
      expect((row as UserMyCashbackClaimSubjectRow).disabled).toBe(false);
      expect(row).not.toHaveProperty('email');
      await expect(
        h.port().findMyCashbackClaimSubjectById(ABSENT),
      ).resolves.toBeNull();
    });

    it('the member summary returns only its columns', async () => {
      const joined = new Date('2026-07-18T16:30:00.000Z');
      await h.store(
        member(PRESENT, {
          market: 'TH',
          createdAt: joined,
          disabled: false,
          wallet_frozen: true,
          membership_tier: 'gogopass',
          email_verified: true,
          verified_phone_e164: '+66800000000',
          mycashback_linked_ids: [],
          email: 'secret@example.com',
          mobile: '0800000000',
        }),
      );

      const row = await h.port().findMemberSummaryById(PRESENT);

      expectPlainRow(row);
      expect(keysOf(row as UserMemberSummaryRow)).toEqual([
        '_id',
        'createdAt',
        'disabled',
        'email_verified',
        'market',
        'membership_tier',
        'mycashback_linked_ids',
        'verified_phone_e164',
        'wallet_frozen',
      ]);
      expect((row as UserMemberSummaryRow).market).toBe('TH');
      expect((row as UserMemberSummaryRow).wallet_frozen).toBe(true);
      expect(row).not.toHaveProperty('email');
      expect(row).not.toHaveProperty('mobile');
      expect(row).not.toHaveProperty('username');
      await expect(h.port().findMemberSummaryById(ABSENT)).resolves.toBeNull();
    });

    it('the activity id read returns only _id and market', async () => {
      await h.store(
        member(PRESENT, { market: 'TH', email: 'secret@example.com' }),
      );

      const row = await h.port().findActivityMemberById(PRESENT);

      expectPlainRow(row);
      expect(keysOf(row as UserActivityMemberRow)).toEqual(['_id', 'market']);
      expect((row as UserActivityMemberRow).market).toBe('TH');
      expect(row).not.toHaveProperty('email');
      await expect(h.port().findActivityMemberById(ABSENT)).resolves.toBeNull();
    });

    it('the activity link read returns the owner and nobody else', async () => {
      const mycashbackId = '6399000000000000000000a1';
      await h.store(
        member(PRESENT, {
          market: 'VN',
          mycashback_linked_ids: [new Types.ObjectId(mycashbackId)],
          email: 'secret@example.com',
        }),
      );
      await h.store(member(OTHER, { market: 'TH' }));

      const row = await h.port().findActivityMemberByMyCashbackId(mycashbackId);

      expectPlainRow(row);
      expect(keysOf(row as UserActivityMemberRow)).toEqual(['_id', 'market']);
      expect(String((row as UserActivityMemberRow)._id)).toBe(PRESENT);
      expect((row as UserActivityMemberRow).market).toBe('VN');
      expect(row).not.toHaveProperty('email');
      await expect(
        h.port().findActivityMemberByMyCashbackId(ABSENT),
      ).resolves.toBeNull();
    });

    it('a database failure on the existence check throws, it is not false', async () => {
      expect(
        h.isStoreDownError(
          await storeDown(() => h.brokenPort().existsById(PRESENT)),
        ),
      ).toBe(true);
    });

    it('a database failure on the market read throws, it is not null', async () => {
      expect(
        h.isStoreDownError(
          await storeDown(() => h.brokenPort().findMarketById(PRESENT)),
        ),
      ).toBe(true);
    });

    it('a database failure on the email-verified read throws, it is not null', async () => {
      expect(
        h.isStoreDownError(
          await storeDown(() => h.brokenPort().findEmailVerifiedById(PRESENT)),
        ),
      ).toBe(true);
    });

    it('a database failure on each added read throws, it is not a miss', async () => {
      const broken = h.brokenPort();
      expect(
        h.isStoreDownError(
          await storeDown(() => broken.findTermsAcceptanceById(PRESENT)),
        ),
      ).toBe(true);
      expect(
        h.isStoreDownError(
          await storeDown(() => broken.findGoGoPassMemberById(PRESENT)),
        ),
      ).toBe(true);
      expect(
        h.isStoreDownError(
          await storeDown(() => broken.findMyCashbackClaimSubjectById(PRESENT)),
        ),
      ).toBe(true);
      expect(
        h.isStoreDownError(
          await storeDown(() => broken.findMemberSummaryById(PRESENT)),
        ),
      ).toBe(true);
      expect(
        h.isStoreDownError(
          await storeDown(() => broken.findActivityMemberById(PRESENT)),
        ),
      ).toBe(true);
      expect(
        h.isStoreDownError(
          await storeDown(() =>
            broken.findActivityMemberByMyCashbackId(PRESENT),
          ),
        ),
      ).toBe(true);
    });

    describeUserReadListCases(() => h);
    describeUserReadIngestCases(() => h);
  });
}
