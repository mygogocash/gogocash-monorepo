import { Types } from 'mongoose';
import {
  SETTLED_WITHDRAW_STATUSES,
  buildSettledMyCashbackWithdrawPipeline,
  findMyCashbackHistoryConflict,
  formatMyCashbackHistoryConflict,
  indexSettledMyCashbackWithdraws,
  type SettledMyCashbackWithdrawRow,
} from './mycashback-withdraw-history';
import { WITHDRAW_RESERVED_STATUSES } from 'src/withdraw/withdraw-status';

const USER_A = 'user-a';
const USER_B = 'user-b';
const ACCOUNT_P = 'account-p';
const ACCOUNT_E = 'account-e';

function row(
  overrides: Partial<SettledMyCashbackWithdrawRow> = {},
): SettledMyCashbackWithdrawRow {
  return {
    userId: USER_A,
    mycashbackId: ACCOUNT_P,
    currency: 'THB',
    statuses: ['paid'],
    withdrawCount: 1,
    amountNet: 100,
    ...overrides,
  };
}

describe('SETTLED_WITHDRAW_STATUSES', () => {
  it('is exactly what getMyCashbackBalance deducts', () => {
    // Pinned deliberately. `withdraw.service.ts#getMyCashbackBalance` subtracts
    // rows with these statuses from the MyCashback balance. A status this list
    // omits is money the balance already treats as spent while the backfill
    // treats it as absent — the two must not drift apart.
    //
    // #1351: the list is no longer spelled out here. Both sides now read the
    // same `WITHDRAW_RESERVED_STATUSES`, which is what makes drift impossible
    // rather than merely tested for. `completed` joined the set because a
    // legacy row carrying it matched no deduction filter, so its already-paid
    // amount was offered back to the customer as withdrawable.
    expect([...SETTLED_WITHDRAW_STATUSES].sort()).toEqual([
      'approved',
      'awaiting_payout_details',
      'completed',
      'paid',
      'pending',
    ]);
    expect([...SETTLED_WITHDRAW_STATUSES].sort()).toEqual(
      [...WITHDRAW_RESERVED_STATUSES].sort(),
    );
    // #3113: a returned transfer is a full refund, read like a rejection.
    expect(SETTLED_WITHDRAW_STATUSES).not.toContain('returned');
    expect(SETTLED_WITHDRAW_STATUSES).not.toContain('rejected');
  });
});

describe('buildSettledMyCashbackWithdrawPipeline', () => {
  it('filters to settled MyCashback-stamped rows and groups server-side', () => {
    const pipeline = buildSettledMyCashbackWithdrawPipeline();
    expect(pipeline[0]).toEqual({
      $match: {
        status: { $in: [...SETTLED_WITHDRAW_STATUSES] },
        'mycashback_id.0': { $exists: true },
      },
    });
    // The $group is the reason ~750 users can be checked without loading the
    // collection: Mongo returns one row per (user, account, currency).
    const stages = pipeline.map((stage) => Object.keys(stage)[0]);
    expect(stages).toEqual([
      '$match',
      '$project',
      '$unwind',
      '$group',
      '$project',
      '$sort',
    ]);
    expect(stages.indexOf('$group')).toBeGreaterThan(stages.indexOf('$unwind'));
  });

  it('sorts deterministically so two dry runs print the same review list', () => {
    const pipeline = buildSettledMyCashbackWithdrawPipeline();
    expect(pipeline[pipeline.length - 1]).toEqual({
      $sort: { userId: 1, mycashbackId: 1, currency: 1 },
    });
  });
});

describe('indexSettledMyCashbackWithdraws', () => {
  it('indexes both directions from ObjectId values', () => {
    const userId = new Types.ObjectId();
    const mycashbackId = new Types.ObjectId();
    const index = indexSettledMyCashbackWithdraws([
      row({ userId, mycashbackId }),
    ]);
    expect([...(index.usersByAccount.get(String(mycashbackId)) ?? [])]).toEqual(
      [String(userId)],
    );
    expect([...(index.accountsByUser.get(String(userId)) ?? [])]).toEqual([
      String(mycashbackId),
    ]);
  });

  it('drops rows that name no user or no account', () => {
    // An unattributable row is not evidence about any pairing. Keeping it under
    // the empty string would invent a shared account every such row contests.
    const index = indexSettledMyCashbackWithdraws([
      row({ userId: null }),
      row({ mycashbackId: undefined }),
    ]);
    expect(index.groups).toEqual([]);
    expect(index.usersByAccount.size).toBe(0);
    expect(index.accountsByUser.size).toBe(0);
  });

  it('normalises missing evidence fields rather than throwing', () => {
    const index = indexSettledMyCashbackWithdraws([
      {
        userId: USER_A,
        mycashbackId: ACCOUNT_P,
        currency: undefined,
        statuses: undefined,
        withdrawCount: undefined,
        amountNet: undefined,
      },
    ]);
    expect(index.groups).toEqual([
      {
        userId: USER_A,
        mycashbackId: ACCOUNT_P,
        currency: '(unknown)',
        statuses: [],
        withdrawCount: 0,
        amountNet: 0,
      },
    ]);
  });

  it('sorts groups by user, account, then currency', () => {
    const index = indexSettledMyCashbackWithdraws([
      row({ userId: USER_B, mycashbackId: ACCOUNT_P, currency: 'USD' }),
      row({ userId: USER_A, mycashbackId: ACCOUNT_P, currency: 'USD' }),
      row({ userId: USER_A, mycashbackId: ACCOUNT_P, currency: 'THB' }),
      row({ userId: USER_A, mycashbackId: ACCOUNT_E, currency: 'THB' }),
    ]);
    expect(
      index.groups.map(
        (group) => `${group.userId}/${group.mycashbackId}/${group.currency}`,
      ),
    ).toEqual([
      `${USER_A}/${ACCOUNT_E}/THB`,
      `${USER_A}/${ACCOUNT_P}/THB`,
      `${USER_A}/${ACCOUNT_P}/USD`,
      `${USER_B}/${ACCOUNT_P}/USD`,
    ]);
  });
});

describe('findMyCashbackHistoryConflict (#810)', () => {
  it('is silent when the user has no settled history at all', () => {
    const index = indexSettledMyCashbackWithdraws([]);
    expect(
      findMyCashbackHistoryConflict(index, {
        userId: USER_A,
        mycashbackId: ACCOUNT_P,
      }),
    ).toBeNull();
  });

  it('agrees when the user already settled against the candidate', () => {
    // The reassuring case: history and the proposed link name the same account.
    const index = indexSettledMyCashbackWithdraws([
      row({ userId: USER_A, mycashbackId: ACCOUNT_P }),
    ]);
    expect(
      findMyCashbackHistoryConflict(index, {
        userId: USER_A,
        mycashbackId: ACCOUNT_P,
      }),
    ).toBeNull();
  });

  it('flags a candidate whose settled history sits under another user', () => {
    // Somebody has already been paid out of this balance. Linking a second
    // person to it pays the same real money twice.
    const index = indexSettledMyCashbackWithdraws([
      row({ userId: USER_B, mycashbackId: ACCOUNT_P, statuses: ['approved'] }),
    ]);
    const conflict = findMyCashbackHistoryConflict(index, {
      userId: USER_A,
      mycashbackId: ACCOUNT_P,
    });
    expect(conflict?.kinds).toEqual(['candidate-settled-under-other-user']);
    expect(conflict?.otherUserIds).toEqual([USER_B]);
    expect(conflict?.candidateGroups).toHaveLength(1);
    expect(conflict?.userGroups).toEqual([]);
  });

  it('flags a user whose settled history is disjoint from the candidate', () => {
    // The deduction query is scoped to the LINKED ids, so linking P while the
    // history is stamped [E] stops the [E] rows being subtracted at all —
    // already-withdrawn money becomes withdrawable a second time.
    const index = indexSettledMyCashbackWithdraws([
      row({ userId: USER_A, mycashbackId: ACCOUNT_E, amountNet: 250 }),
    ]);
    const conflict = findMyCashbackHistoryConflict(index, {
      userId: USER_A,
      mycashbackId: ACCOUNT_P,
    });
    expect(conflict?.kinds).toEqual(['user-settled-against-other-accounts']);
    expect(conflict?.userStampedAccountIds).toEqual([ACCOUNT_E]);
    expect(conflict?.otherUserIds).toEqual([]);
    expect(conflict?.userGroups).toHaveLength(1);
  });

  it('does NOT flag an overlapping stamp set', () => {
    // Legacy aggregated every match, so one person's migration duplicates were
    // routinely stamped 2-3 ids onto a single withdrawal (#831 reconciled 11 such
    // rows to single people). Containing the candidate is consistent with the
    // attribution; only a fully disjoint set is evidence against it.
    const index = indexSettledMyCashbackWithdraws([
      row({ userId: USER_A, mycashbackId: ACCOUNT_P }),
      row({ userId: USER_A, mycashbackId: ACCOUNT_E }),
    ]);
    expect(
      findMyCashbackHistoryConflict(index, {
        userId: USER_A,
        mycashbackId: ACCOUNT_P,
      }),
    ).toBeNull();
  });

  it('reports both shapes when both apply', () => {
    const index = indexSettledMyCashbackWithdraws([
      row({ userId: USER_B, mycashbackId: ACCOUNT_P }),
      row({ userId: USER_A, mycashbackId: ACCOUNT_E }),
    ]);
    const conflict = findMyCashbackHistoryConflict(index, {
      userId: USER_A,
      mycashbackId: ACCOUNT_P,
    });
    expect(conflict?.kinds).toEqual([
      'candidate-settled-under-other-user',
      'user-settled-against-other-accounts',
    ]);
  });

  it('does not treat the user themselves as a competing claimant', () => {
    const index = indexSettledMyCashbackWithdraws([
      row({ userId: USER_A, mycashbackId: ACCOUNT_P }),
      row({ userId: USER_A, mycashbackId: ACCOUNT_P, currency: 'USD' }),
    ]);
    expect(
      findMyCashbackHistoryConflict(index, {
        userId: USER_A,
        mycashbackId: ACCOUNT_P,
      }),
    ).toBeNull();
  });

  it('lists every competing user in a stable order', () => {
    const index = indexSettledMyCashbackWithdraws([
      row({ userId: 'user-z', mycashbackId: ACCOUNT_P }),
      row({ userId: 'user-b', mycashbackId: ACCOUNT_P }),
    ]);
    const conflict = findMyCashbackHistoryConflict(index, {
      userId: USER_A,
      mycashbackId: ACCOUNT_P,
    });
    expect(conflict?.otherUserIds).toEqual(['user-b', 'user-z']);
  });
});

describe('formatMyCashbackHistoryConflict', () => {
  const claim = {
    matchedBy: 'email' as const,
    maskedMobile: '***5678',
    maskedEmail: '***.com',
  };

  it('prints the conflicting withdraw evidence for both shapes', () => {
    const index = indexSettledMyCashbackWithdraws([
      row({
        userId: USER_B,
        mycashbackId: ACCOUNT_P,
        statuses: ['paid', 'approved'],
        withdrawCount: 2,
        amountNet: 300,
        currency: 'THB',
      }),
      row({
        userId: USER_A,
        mycashbackId: ACCOUNT_E,
        statuses: ['pending'],
        amountNet: 50,
        currency: 'USD',
      }),
    ]);
    const conflict = findMyCashbackHistoryConflict(index, {
      userId: USER_A,
      mycashbackId: ACCOUNT_P,
    });
    const lines = formatMyCashbackHistoryConflict(conflict!, claim);

    expect(lines[0]).toBe(
      `  - user=${USER_A} mobile=***5678 email=***.com matched_by=email would_link_mycashback_id=${ACCOUNT_P} conflict=candidate-settled-under-other-user,user-settled-against-other-accounts`,
    );
    // Status, amount, currency and the stamped account id — everything an
    // operator needs to decide an owner.
    expect(lines).toContain(
      `        user=${USER_B} mycashback_id=${ACCOUNT_P} status=[approved,paid] withdraws=2 amount_net=300 THB`,
    );
    expect(lines).toContain(
      `      this user's settled withdraws are stamped with mycashback_id(s) ${ACCOUNT_E} — disjoint from the candidate`,
    );
    expect(lines).toContain(
      `        mycashback_id=${ACCOUNT_E} status=[pending] withdraws=1 amount_net=50 USD`,
    );
  });

  it('cannot print a full phone or email — it only ever sees masked values', () => {
    const index = indexSettledMyCashbackWithdraws([
      row({ userId: USER_B, mycashbackId: ACCOUNT_P }),
    ]);
    const conflict = findMyCashbackHistoryConflict(index, {
      userId: USER_A,
      mycashbackId: ACCOUNT_P,
    });
    const output = formatMyCashbackHistoryConflict(conflict!, {
      matchedBy: 'phone',
      maskedMobile: '***5678',
      maskedEmail: '(none)',
    }).join('\n');
    expect(output).not.toContain('0812345678');
    expect(output).not.toContain('@');
    expect(output).toContain('***5678');
  });

  it('omits the disjoint-history section when only the candidate is contested', () => {
    const index = indexSettledMyCashbackWithdraws([
      row({ userId: USER_B, mycashbackId: ACCOUNT_P }),
    ]);
    const conflict = findMyCashbackHistoryConflict(index, {
      userId: USER_A,
      mycashbackId: ACCOUNT_P,
    });
    const output = formatMyCashbackHistoryConflict(conflict!, claim).join('\n');
    expect(output).not.toContain('disjoint from the candidate');
  });
});
