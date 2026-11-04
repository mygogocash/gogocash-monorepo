import { Types } from 'mongoose';

import { confirmedAfterCutoverMongoMatch } from 'src/common/confirmed-conversion';
import {
  approvedConversionStatusMongoMatch,
  approvedConversionStatusMongoMatchUserScoped,
} from 'src/common/conversion-status';

import {
  affSub1ForUserId,
  buildApprovedUserConversionsFilter,
  buildUserConversionScopeFilter,
  buildWithdrawableUserConversionsFilter,
  enrichConversionWithUserId,
  mergedConversionAttribution,
  parseUserIdFromAffSub1,
  referralFriendOf,
  resolveBackfillUserObjectId,
} from './conversion-user-id.util';
import { heldOrderMongoExclusion } from './held-order-withdrawable';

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
      conversion_status: { $in: RegExp[] };
    };
  const affSubBranch = () =>
    branches().find((b) => b.aff_sub1 !== undefined) as {
      conversion_status: { $in: string[] };
    };

  const matchesStatus = (status: string): boolean =>
    userBranch().conversion_status.$in.some((pattern) => pattern.test(status));

  it('buildApprovedUserConversionsFilter > given a user id > then scopes each branch on its own', () => {
    expect(branches()).toHaveLength(2);
    expect(userBranch()).toMatchObject({ user_id: new Types.ObjectId(HEX24) });
    expect(affSubBranch()).toMatchObject({
      aff_sub1: affSub1ForUserId(HEX24),
    });
    expect(matchesStatus('approved')).toBe(true);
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
      expect(branch.conversion_status).toBeDefined();
    }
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
   * Tolerant on the user_id branch only. listCheckWithdrawNew and the wallet
   * mapper canonicalise in JS, so a 'Paid' row is displayed as settled cashback;
   * an exact gate there would make that money visible but not withdrawable.
   * Affordable because the branch seeks on the indexed user_id prefix.
   */
  it('buildApprovedUserConversionsFilter > given mixed-case or padded rows > then the user branch still counts them', () => {
    for (const spelling of ['Paid', 'PAID', 'pAiD', '  paid  ', 'Approved']) {
      expect(matchesStatus(spelling)).toBe(true);
    }
  });

  /**
   * The aff_sub1 branch keeps EXACT statuses: that field is unindexed, so a
   * case-insensitive regex would be unseekable on both fields and take the plan
   * back to a scan.
   */
  it('buildApprovedUserConversionsFilter > then the unindexed aff_sub1 branch stays exact and indexable', () => {
    expect(affSubBranch().conversion_status.$in).toEqual(['approved', 'paid']);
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
      expect(affSubBranch().conversion_status.$in).not.toContain(excluded);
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

describe('buildWithdrawableUserConversionsFilter (#3107 D3)', () => {
  const HEX24 = '68bf99fed9667685c1637607';
  const FROM = new Date('2026-11-09T17:00:00.000Z'); // 2026-11-10 00:00 Asia/Bangkok

  it('with no cut-over is the approved filter exactly', () => {
    expect(buildWithdrawableUserConversionsFilter(HEX24, null)).toEqual(
      buildApprovedUserConversionsFilter(HEX24),
    );
  });

  it('with a cut-over keeps each branch and adds the Confirmed clauses to both', () => {
    const filter = buildWithdrawableUserConversionsFilter(HEX24, FROM) as {
      $or: Array<Record<string, any>>;
    };

    expect(filter.$or).toHaveLength(2);
    expect(filter.$or[0].user_id).toEqual(new Types.ObjectId(HEX24));
    expect(filter.$or[0].conversion_status).toEqual(
      approvedConversionStatusMongoMatchUserScoped(),
    );
    expect(filter.$or[1].aff_sub1).toBe(affSub1ForUserId(HEX24));
    expect(filter.$or[1].conversion_status).toEqual(
      approvedConversionStatusMongoMatch(),
    );
    expect(filter.$or[0].$or).toEqual(
      confirmedAfterCutoverMongoMatch(FROM).$or,
    );
    expect(filter.$or[1].$or).toEqual(
      confirmedAfterCutoverMongoMatch(FROM).$or,
    );
    expect(filter.$or[0].$or).not.toBe(filter.$or[1].$or);
  });

  it('#3108 item 4: with the exclusion on and no cut-over adds it to both branches and keeps each identity field first', () => {
    const filter = buildWithdrawableUserConversionsFilter(
      HEX24,
      null,
      true,
    ) as {
      $or: Array<Record<string, unknown>>;
    };

    expect(filter.$or).toEqual(
      buildApprovedUserConversionsFilter(HEX24).$or.map((branch) => ({
        ...branch,
        ...heldOrderMongoExclusion(),
      })),
    );
    expect(Object.keys(filter.$or[0])[0]).toBe('user_id');
    expect(Object.keys(filter.$or[1])[0]).toBe('aff_sub1');
    expect(filter.$or[0].$nor).not.toBe(filter.$or[1].$nor);
  });

  it('#3108 item 4: with the exclusion on and a cut-over keeps the Confirmed clauses and adds it to both branches', () => {
    const filter = buildWithdrawableUserConversionsFilter(
      HEX24,
      FROM,
      true,
    ) as {
      $or: Array<Record<string, unknown>>;
    };

    for (const branch of filter.$or) {
      expect(branch.$or).toEqual(confirmedAfterCutoverMongoMatch(FROM).$or);
      expect(branch.$nor).toEqual(heldOrderMongoExclusion().$nor);
    }
  });

  it('#3108 item 4: with the exclusion off the cut-over filter has no exclusion', () => {
    const filter = buildWithdrawableUserConversionsFilter(
      HEX24,
      FROM,
      false,
    ) as {
      $or: Array<Record<string, unknown>>;
    };

    for (const branch of filter.$or) {
      expect(branch).not.toHaveProperty('$nor');
      expect(branch.$or).toEqual(confirmedAfterCutoverMongoMatch(FROM).$or);
    }
  });

  it('#3108 item 4: with no third argument the switch decides, and only 1 or true adds the exclusion', () => {
    const previous = process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED;
    try {
      for (const value of ['1', 'true']) {
        process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED = value;
        const on = buildWithdrawableUserConversionsFilter(HEX24, null) as {
          $or: Array<Record<string, unknown>>;
        };
        expect(on.$or[0].$nor).toEqual(heldOrderMongoExclusion().$nor);
        expect(on.$or[1].$nor).toEqual(heldOrderMongoExclusion().$nor);
      }
      for (const value of [undefined, 'false', '0', 'TRUE']) {
        if (value === undefined) {
          delete process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED;
        } else {
          process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED = value;
        }
        expect(buildWithdrawableUserConversionsFilter(HEX24, null)).toEqual(
          buildApprovedUserConversionsFilter(HEX24),
        );
      }
    } finally {
      if (previous === undefined) {
        delete process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED;
      } else {
        process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED = previous;
      }
    }
  });
});

describe('mergedConversionAttribution (#4336)', () => {
  const from = new Types.ObjectId();
  const to = new Types.ObjectId();
  const other = new Types.ObjectId();

  it('given a row owned and tagged by the closed account > then both fields name the kept account', () => {
    expect(
      mergedConversionAttribution(
        { user_id: from, aff_sub1: affSub1ForUserId(from) },
        from,
        to,
      ),
    ).toEqual({
      user_id: to,
      aff_sub1: affSub1ForUserId(to),
      merged_from_user_id: from,
    });
  });

  it('given an aff_sub1-only row (no user_id) tagged by the closed account > then both fields name the kept account', () => {
    expect(
      mergedConversionAttribution(
        { aff_sub1: `user_id:${from.toHexString().toUpperCase()}` },
        from,
        to,
      ),
    ).toEqual({
      user_id: to,
      aff_sub1: affSub1ForUserId(to),
      merged_from_user_id: from,
    });
  });

  it('given a user_id stored as the hex string (#2867) and no tag > then only user_id moves', () => {
    expect(
      mergedConversionAttribution({ user_id: from.toHexString() }, from, to),
    ).toEqual({ user_id: to, merged_from_user_id: from });
  });

  it('given a row owned by the closed account but tagged for someone else > then only user_id moves', () => {
    expect(
      mergedConversionAttribution(
        { user_id: from, aff_sub1: affSub1ForUserId(other) },
        from,
        to,
      ),
    ).toEqual({ user_id: to, merged_from_user_id: from });
  });

  it('given a row of another member > then nothing moves', () => {
    expect(
      mergedConversionAttribution(
        { user_id: other, aff_sub1: affSub1ForUserId(other) },
        from,
        to,
      ),
    ).toEqual({});
  });

  // Review round 1 money L8: the owner wins over the tag. A row owned by
  // another member but tagged for the closed account must not hand that
  // member's order to the kept account; only the tag moves.
  it('given a row owned by another member but tagged by the closed account > then user_id stays, only the tag moves, and no pin', () => {
    expect(
      mergedConversionAttribution(
        { user_id: other, aff_sub1: affSub1ForUserId(from) },
        from,
        to,
      ),
    ).toEqual({ aff_sub1: affSub1ForUserId(to) });
  });

  // Review round 1 money M3: the first pin stays through a later merge.
  it('given a row already pinned by an earlier merge (A into B, then B into C) > then the pin still names A', () => {
    const a = new Types.ObjectId();
    expect(
      mergedConversionAttribution(
        {
          user_id: from,
          aff_sub1: affSub1ForUserId(from),
          merged_from_user_id: a,
        },
        from,
        to,
      ),
    ).toEqual({ user_id: to, aff_sub1: affSub1ForUserId(to) });
  });
});

describe('referralFriendOf (#4336 review round 1 money M3)', () => {
  const owner = new Types.ObjectId().toHexString();

  it('given a row never moved by a merge > then the friend is its owner', () => {
    expect(referralFriendOf({}, owner)).toBe(owner);
    expect(referralFriendOf({ merged_from_user_id: null }, owner)).toBe(owner);
  });

  it('given a row a merge moved > then the friend is the account whose tag or click made it', () => {
    const closed = new Types.ObjectId();
    expect(referralFriendOf({ merged_from_user_id: closed }, owner)).toBe(
      closed.toHexString(),
    );
    expect(
      referralFriendOf(
        { merged_from_user_id: closed.toHexString().toUpperCase() },
        owner,
      ),
    ).toBe(closed.toHexString());
  });

  it('given a pin that is not an account id > then it throws (the bonus stays owed)', () => {
    expect(() =>
      referralFriendOf({ merged_from_user_id: 'Somchai' }, owner),
    ).toThrow('merge pin');
  });
});
