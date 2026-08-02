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

  const matchesStatus = (status: string): boolean =>
    buildApprovedUserConversionsFilter(HEX24).conversion_status.$in.some(
      (pattern) => pattern.test(status),
    );

  it('buildApprovedUserConversionsFilter > given a user id > then scopes by user and approved status', () => {
    expect(buildApprovedUserConversionsFilter(HEX24)).toMatchObject({
      $or: [
        { user_id: new Types.ObjectId(HEX24) },
        { aff_sub1: affSub1ForUserId(HEX24) },
      ],
    });
    expect(matchesStatus('approved')).toBe(true);
  });

  /**
   * Regression: rows written before the `paid -> approved` ingest fold still
   * carry `paid`. Matching only `approved` silently withholds money the member
   * earned, so the withdrawable-balance predicate must accept both spellings.
   */
  it('buildApprovedUserConversionsFilter > given a legacy paid row > then it is not excluded from the balance', () => {
    expect(matchesStatus('paid')).toBe(true);
  });

  /**
   * Regression: `listCheckWithdrawNew` and the mobile wallet mapper lowercase
   * before comparing, so a row stored as 'Paid' is DISPLAYED as approved
   * cashback. A case-sensitive gate would exclude that same row from the
   * withdrawable balance — the wallet would show money the member cannot draw.
   * The backfill migration matches /^paid$/i, so the expand phase must accept
   * every variant the migration promises to fix.
   */
  /**
   * Tolerant HERE specifically. listCheckWithdrawNew and the wallet mapper
   * canonicalise in JS, so a 'Paid' row is displayed as settled cashback; an
   * exact gate would make that money visible but not withdrawable until the
   * backfill runs. Affordable because this predicate is always user-scoped —
   * `user_id` is the index prefix, so the regex only filters that member's rows.
   * Unscoped reads keep the exact, indexable matcher.
   */
  it('buildApprovedUserConversionsFilter > given mixed-case or padded rows > then they still count toward the balance', () => {
    for (const spelling of ['Paid', 'PAID', 'pAiD', '  paid  ', 'Approved']) {
      expect(matchesStatus(spelling)).toBe(true);
    }
  });

  it('buildApprovedUserConversionsFilter > then never matches a rejected or quarantined row', () => {
    for (const excluded of [
      'rejected',
      'pending',
      'quarantined',
      'declined',
      'cancelled',
      'reversed',
      '',
    ]) {
      expect(matchesStatus(excluded)).toBe(false);
    }
  });

  /** Anchored: never substring-match a longer status that merely contains one. */
  it('buildApprovedUserConversionsFilter > then does not substring-match a longer status', () => {
    for (const near of [
      'unapproved',
      'approved_pending',
      'prepaid',
      'paid_x',
    ]) {
      expect(matchesStatus(near)).toBe(false);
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
