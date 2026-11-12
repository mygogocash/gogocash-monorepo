import {
  anomalousApprovedConversionStatusMongoMatch,
  approvedConversionStatusMongoMatch,
  CANONICAL_APPROVED_CONVERSION_STATUS,
  canonicalConversionStatus,
  foldPaidToApproved,
  isFinalConversionStatus,
  isRejectedConversionStatus,
  isReleasableOriginalConversionStatus,
  movesFinalConversionStatusBackwards,
  isReleasableQuarantineReason,
  RELEASABLE_QUARANTINE_ORIGINAL_STATUSES,
  RELEASABLE_QUARANTINE_REASONS,
} from './conversion-status';
import {
  FORGED_QUEST_REWARD_NAME_REASON,
  OUT_OF_RANGE_AMOUNT_QUARANTINE_REASON,
  PREDATES_MINT_REASON,
  UNCONFIRMED_FIRST_APPROVAL_REASON,
  UNMATCHED_ATTRIBUTION_REASON,
} from 'src/involve/postback-attribution';

describe('isRejectedConversionStatus (#3108)', () => {
  it.each(['rejected', 'reversed', 'cancelled', 'declined'])(
    'given %s > then it is rejected',
    (status) => {
      expect(isRejectedConversionStatus(status)).toBe(true);
    },
  );

  it('given a padded, mixed-case rejection > then it is rejected', () => {
    expect(isRejectedConversionStatus('Rejected ')).toBe(true);
  });

  it.each(['approved', 'paid', 'pending', 'quarantined', '', undefined])(
    'given %p > then it is not rejected',
    (status) => {
      expect(isRejectedConversionStatus(status)).toBe(false);
    },
  );
});

describe('foldPaidToApproved', () => {
  it('given paid > then returns approved', () => {
    expect(foldPaidToApproved('paid')).toBe('approved');
  });

  it('given approved > then returns approved unchanged', () => {
    expect(foldPaidToApproved('approved')).toBe('approved');
  });

  it('given rejected > then passes through untouched', () => {
    expect(foldPaidToApproved('rejected')).toBe('rejected');
  });

  it('given an unrecognised vendor status > then passes through untouched', () => {
    expect(foldPaidToApproved('some_new_vendor_status')).toBe(
      'some_new_vendor_status',
    );
  });
});

describe('canonicalConversionStatus', () => {
  it('given paid > then returns approved', () => {
    expect(canonicalConversionStatus('paid')).toBe(
      CANONICAL_APPROVED_CONVERSION_STATUS,
    );
  });

  it('given mixed case and padding > then returns approved', () => {
    expect(canonicalConversionStatus('  PAID  ')).toBe('approved');
    expect(canonicalConversionStatus('Paid')).toBe('approved');
  });

  it('given Approved with odd casing > then normalises to approved', () => {
    expect(canonicalConversionStatus('APPROVED')).toBe('approved');
  });

  /**
   * The load-bearing difference from the write-path normalizers, which default
   * to `pending`. A read must not invent a status — defaulting here would move
   * status-less legacy rows into the pending-cashback bucket.
   */
  it('given undefined > then returns empty string, NOT pending', () => {
    expect(canonicalConversionStatus(undefined)).toBe('');
  });

  it('given null > then returns empty string, NOT pending', () => {
    expect(canonicalConversionStatus(null)).toBe('');
  });

  it('given whitespace only > then returns empty string', () => {
    expect(canonicalConversionStatus('   ')).toBe('');
  });

  it('given quarantined > then preserves the app-owned sentinel', () => {
    expect(canonicalConversionStatus('quarantined')).toBe('quarantined');
  });
});

describe('approvedConversionStatusMongoMatch (read paths — exact + indexable)', () => {
  const matches = (status: string): boolean =>
    approvedConversionStatusMongoMatch().$in.includes(status);

  it('given exact stored spellings > then matches', () => {
    expect(matches('approved')).toBe(true);
    expect(matches('paid')).toBe(true);
  });

  /**
   * Deliberately exact. A case-insensitive or `\s*`-prefixed regex is not
   * indexable, and conversion_status is indexed — a tolerant pattern would turn
   * every global read into a scan. Anomalies are the backfill's job.
   */
  it('given padded or mixed case > then does NOT match (indexability over tolerance)', () => {
    for (const s of ['Paid', 'PAID', '  paid  ']) {
      expect(matches(s)).toBe(false);
    }
  });

  it('given a non-approved status > then never matches', () => {
    for (const s of ['pending', 'rejected', 'quarantined', '']) {
      expect(matches(s)).toBe(false);
    }
  });
});

describe('anomalousApprovedConversionStatusMongoMatch (migration only)', () => {
  const matches = (status: string): boolean =>
    anomalousApprovedConversionStatusMongoMatch().$in.some((p) =>
      p.test(status),
    );

  it('given either stored spelling > then matches', () => {
    expect(matches('approved')).toBe(true);
    expect(matches('paid')).toBe(true);
  });

  /**
   * The JS-side read paths lowercase before comparing, so a 'Paid' row is shown
   * as approved cashback. The Mongo gate must agree or the wallet displays money
   * the withdrawable balance excludes.
   */
  it('given mixed case > then still matches', () => {
    for (const s of ['Paid', 'PAID', 'pAiD', 'Approved', 'APPROVED']) {
      expect(matches(s)).toBe(true);
    }
  });

  it('given a non-approved status > then never matches', () => {
    for (const s of ['pending', 'rejected', 'quarantined', 'declined', '']) {
      expect(matches(s)).toBe(false);
    }
  });

  it('given a status that merely contains one > then does not substring-match', () => {
    for (const s of ['unapproved', 'prepaid', 'approved_pending']) {
      expect(matches(s)).toBe(false);
    }
  });

  it('given repeated calls > then returns a fresh object (mongoose mutates filters)', () => {
    const a = approvedConversionStatusMongoMatch();
    const b = approvedConversionStatusMongoMatch();
    expect(a).not.toBe(b);
    expect(a.$in).not.toBe(b.$in);
  });
});

/**
 * The invariant that actually matters, pinned directly.
 *
 * `canonicalConversionStatus` (JS, used by the wallet + display paths) and
 * `approvedConversionStatusMongoMatch` (Mongo, used by the balance gate and the
 * backfill) must recognise the SAME set of values. Every time these drifted,
 * the same bug appeared: the wallet showed money the withdrawable balance
 * excluded, and the migration reported a clean residual while stranding rows.
 *
 * Drift has been found three times — case, then mixed-case-approved, then
 * padding — so assert the correspondence itself rather than each variant.
 */
describe('canonicalConversionStatus <-> approvedConversionStatusMongoMatch parity', () => {
  // Parity is with the TOLERANT matcher: it is the one that must recognise
  // everything the JS canonicaliser folds, because it decides what the backfill
  // normalises. The exact read matcher is intentionally narrower.
  const mongoMatches = (status: string): boolean =>
    anomalousApprovedConversionStatusMongoMatch().$in.some((p) =>
      p.test(status),
    );

  const VARIANTS = [
    'approved',
    'Approved',
    'APPROVED',
    'aPPRoved',
    ' approved',
    'approved ',
    '  APPROVED  ',
    '\tapproved\n',
    'paid',
    'Paid',
    'PAID',
    'pAiD',
    ' paid',
    'paid ',
    '  PAID  ',
    '\tpaid\n',
  ];

  it.each(VARIANTS)(
    'given %p > then JS canonicalises to approved AND Mongo matches it',
    (variant) => {
      expect(canonicalConversionStatus(variant)).toBe('approved');
      expect(mongoMatches(variant)).toBe(true);
    },
  );

  const NON_APPROVED = [
    'pending',
    'rejected',
    'quarantined',
    'declined',
    'cancelled',
    'reversed',
    'unapproved',
    'prepaid',
    'approved_pending',
    'paid_x',
    '',
    '   ',
  ];

  it.each(NON_APPROVED)(
    'given %p > then JS does NOT canonicalise to approved AND Mongo does not match',
    (variant) => {
      expect(canonicalConversionStatus(variant)).not.toBe('approved');
      expect(mongoMatches(variant)).toBe(false);
    },
  );
});

/**
 * #1874 leftover honesty. The release path restores the status the network
 * already reported — never invents one. Only `approved` and `pending` may
 * leave quarantine; everything else (including `paid`, which ingest already
 * folded) stays put.
 */
describe('isReleasableOriginalConversionStatus (#1874 release allowlist)', () => {
  it('allows only the three statuses a release may restore, legacy paid included (#3095, 12 Nov 2026)', () => {
    expect([...RELEASABLE_QUARANTINE_ORIGINAL_STATUSES]).toEqual([
      'approved',
      'paid',
      'pending',
    ]);
    expect(isReleasableOriginalConversionStatus('approved')).toBe(true);
    expect(isReleasableOriginalConversionStatus('paid')).toBe(true);
    expect(isReleasableOriginalConversionStatus('pending')).toBe(true);
  });

  it.each([
    'rejected',
    'reversed',
    'cancelled',
    'declined',
    'Paid',
    'quarantined',
    'some_future_status',
    '',
    '   ',
    'Approved',
    'PENDING',
    null,
    undefined,
  ])('refuses %p rather than passing it through', (status) => {
    expect(isReleasableOriginalConversionStatus(status)).toBe(false);
  });
});

describe('RELEASABLE_QUARANTINE_REASONS (#1874, SEC-9)', () => {
  it('names exactly the reasons the ingest writes for reviewable holds', () => {
    // Literals here, constants there: this pins them together so a renamed
    // reason cannot silently drop out of the release path.
    expect([...RELEASABLE_QUARANTINE_REASONS]).toEqual([
      UNMATCHED_ATTRIBUTION_REASON,
      PREDATES_MINT_REASON,
      UNCONFIRMED_FIRST_APPROVAL_REASON,
    ]);
  });

  it.each([
    OUT_OF_RANGE_AMOUNT_QUARANTINE_REASON,
    FORGED_QUEST_REWARD_NAME_REASON,
    'activation_user_mismatch',
    '',
    null,
    undefined,
  ])('refuses %p — those holds guard a different threat', (reason) => {
    expect(isReleasableQuarantineReason(reason)).toBe(false);
  });
});

describe('#3107 statuses only move forward', () => {
  it.each([
    'approved',
    'paid',
    'rejected',
    'reversed',
    'cancelled',
    'declined',
  ])('treats stored %s as final', (stored) => {
    expect(isFinalConversionStatus(stored)).toBe(true);
    expect(isFinalConversionStatus(`  ${stored.toUpperCase()} `)).toBe(true);
  });

  it.each(['pending', 'processing', 'quarantined', '', null, undefined, 7])(
    'treats stored %p as open',
    (stored) => {
      expect(isFinalConversionStatus(stored)).toBe(false);
    },
  );

  it.each([
    ['approved', 'pending'],
    ['paid', 'pending'],
    ['approved', 'quarantined'],
    ['rejected', 'pending'],
    ['reversed', 'processing'],
    [' Approved ', 'pending'],
    // A notice with no status is written as pending by the normalizers.
    ['approved', undefined],
    ['approved', ''],
  ])('refuses %p -> %p', (stored, incoming) => {
    expect(movesFinalConversionStatusBackwards(stored, incoming)).toBe(true);
  });

  it.each([
    ['pending', 'approved'],
    ['pending', 'pending'],
    ['pending', 'rejected'],
    ['quarantined', 'pending'],
    [undefined, 'pending'],
    ['approved', 'approved'],
    ['approved', 'paid'],
    ['paid', 'approved'],
    // Final-to-final is not this rule's call (reversal rule still open, #3107).
    ['approved', 'rejected'],
    ['rejected', 'approved'],
  ])('allows %p -> %p', (stored, incoming) => {
    expect(movesFinalConversionStatusBackwards(stored, incoming)).toBe(false);
  });
});
