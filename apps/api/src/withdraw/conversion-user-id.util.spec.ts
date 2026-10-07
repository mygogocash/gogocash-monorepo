import { Types } from 'mongoose';

import {
  affSub1ForUserId,
  buildApprovedUserConversionsFilter,
  buildUserConversionScopeFilter,
  enrichConversionWithUserId,
  parseUserIdFromAffSub1,
  resolveBackfillUserObjectId,
} from './conversion-user-id.util';

describe('parseUserIdFromAffSub1 (P1-COLLSCAN)', () => {
  const HEX24 = '68bf99fed9667685c1637607';

  it('given "user_id:<hex24>" > then returns the hex id', () => {
    expect(parseUserIdFromAffSub1(`user_id:${HEX24}`)).toBe(HEX24);
  });

  it('trims surrounding whitespace before matching', () => {
    expect(parseUserIdFromAffSub1(`  user_id:${HEX24}  `)).toBe(HEX24);
  });

  it('given null/undefined/empty > then returns null', () => {
    expect(parseUserIdFromAffSub1(undefined)).toBeNull();
    expect(parseUserIdFromAffSub1(null)).toBeNull();
    expect(parseUserIdFromAffSub1('')).toBeNull();
  });

  it('given a non-user_id aff_sub1 (e.g. a Shopee sub) > then returns null', () => {
    expect(parseUserIdFromAffSub1('shopee-campaign-42')).toBeNull();
  });

  it('given a malformed id (wrong length / non-hex) > then returns null', () => {
    expect(parseUserIdFromAffSub1('user_id:not-hex')).toBeNull();
    expect(parseUserIdFromAffSub1('user_id:abc')).toBeNull();
    expect(parseUserIdFromAffSub1(`user_id:${HEX24}extra`)).toBeNull();
  });
});

describe('buildUserConversionScopeFilter (P1-COLLSCAN)', () => {
  const HEX24 = '68bf99fed9667685c1637607';

  it('given a user id > then scopes by indexed user_id and exact aff_sub1 (no $regex)', () => {
    const filter = buildUserConversionScopeFilter(HEX24);

    expect(filter).toEqual({
      $or: [
        { user_id: new Types.ObjectId(HEX24) },
        { aff_sub1: affSub1ForUserId(HEX24) },
      ],
    });
    expect(JSON.stringify(filter)).not.toContain('$regex');
  });

  const branches = () =>
    buildApprovedUserConversionsFilter(HEX24).$or as Array<
      Record<string, unknown>
    >;

  const userBranch = () =>
    branches().find((b) => b.user_id !== undefined) as {
      user_id: Types.ObjectId;
      $or: Array<Record<string, unknown>>;
    };
  const affSubBranch = () =>
    branches().find((b) => b.aff_sub1 !== undefined) as {
      aff_sub1: string;
      $or: Array<Record<string, unknown>>;
    };

  /** User-scoped branch: status regexes that do not require raw.status. */
  const userPaidOnlyPatterns = (): RegExp[] =>
    userBranch()
      .$or.filter(
        (clause) =>
          clause.conversion_status instanceof RegExp &&
          !('raw.status' in clause) &&
          !('raw.conversion_status' in clause),
      )
      .map((clause) => clause.conversion_status as RegExp);

  const matchesUserPaidStatus = (status: string): boolean =>
    userPaidOnlyPatterns().some((pattern) => pattern.test(status));

  it('buildApprovedUserConversionsFilter > given a user id > then scopes each branch on its own', () => {
    expect(branches()).toHaveLength(2);
    expect(userBranch()).toMatchObject({ user_id: new Types.ObjectId(HEX24) });
    expect(affSubBranch()).toMatchObject({
      aff_sub1: affSub1ForUserId(HEX24),
    });
    expect(userBranch().$or.length).toBeGreaterThan(0);
  });

  /**
   * Status lives INSIDE each branch. With it beside the `$or`, Mongo needed
   * every branch indexed to build an index-union plan — and aff_sub1 has none —
   * so the balance check degraded to a collection scan.
   */
  it('buildApprovedUserConversionsFilter > then no branch carries a bare top-level status', () => {
    const filter = buildApprovedUserConversionsFilter(HEX24) as Record<
      string,
      unknown
    >;
    expect(filter.conversion_status).toBeUndefined();
    for (const branch of branches()) {
      expect(branch.$or).toBeDefined();
    }
  });

  /**
   * #3107 D3 — withdrawable = Confirmed = partner paid only. Bare `approved`
   * (partner-approved-not-paid) must NOT match; literal `paid` must.
   */
  it('buildApprovedUserConversionsFilter > given paid > then it is withdrawable', () => {
    expect(matchesUserPaidStatus('paid')).toBe(true);
    expect(matchesUserPaidStatus('PAID')).toBe(true);
  });

  it('buildApprovedUserConversionsFilter > given bare approved > then it is NOT withdrawable', () => {
    expect(matchesUserPaidStatus('approved')).toBe(false);
    expect(matchesUserPaidStatus('Approved')).toBe(false);
  });

  it('buildApprovedUserConversionsFilter > then the aff_sub1 branch keeps exact paid (+ legacy raw)', () => {
    expect(affSubBranch().$or).toEqual(
      expect.arrayContaining([{ conversion_status: 'paid' }]),
    );
  });

  it('buildApprovedUserConversionsFilter > then never matches a rejected or pending row', () => {
    for (const excluded of [
      'rejected',
      'pending',
      'quarantined',
      'declined',
      'cancelled',
      'reversed',
      '',
    ]) {
      expect(matchesUserPaidStatus(excluded)).toBe(false);
    }
  });

  /** Anchored: never substring-match a longer status that merely contains one. */
  it('buildApprovedUserConversionsFilter > then does not substring-match a longer status', () => {
    for (const near of ['prepaid', 'paid_x', 'unpaid']) {
      expect(matchesUserPaidStatus(near)).toBe(false);
    }
  });
});

describe('enrichConversionWithUserId (P1-COLLSCAN)', () => {
  const HEX24 = '68bf99fed9667685c1637607';

  it('given aff_sub1 only > then sets user_id on ingest', () => {
    const enriched = enrichConversionWithUserId({
      aff_sub1: `user_id:${HEX24}`,
      conversion_id: 1,
      user_id: undefined,
    });

    expect(enriched.user_id?.toString()).toBe(HEX24);
  });

  it('given an existing user_id > then leaves the document unchanged', () => {
    const existing = new Types.ObjectId(HEX24);
    const doc = { aff_sub1: `user_id:${HEX24}`, user_id: existing };

    expect(enrichConversionWithUserId(doc)).toBe(doc);
  });
});

describe('resolveBackfillUserObjectId (P1-COLLSCAN)', () => {
  const HEX24 = '68bf99fed9667685c1637607';

  it('given parseable aff_sub1 > then returns ObjectId for backfill', () => {
    expect(resolveBackfillUserObjectId(`user_id:${HEX24}`)?.toString()).toBe(
      HEX24,
    );
  });

  it('given unparseable aff_sub1 > then returns null', () => {
    expect(resolveBackfillUserObjectId('campaign-42')).toBeNull();
  });
});
