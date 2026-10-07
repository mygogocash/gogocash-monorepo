import {
  anomalousApprovedConversionStatusMongoMatch,
  approvedConversionStatusMongoMatch,
  canonicalConversionStatus,
  foldPaidToApproved,
  isReleasableOriginalConversionStatus,
  RELEASABLE_QUARANTINE_ORIGINAL_STATUSES,
} from './conversion-status';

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
  it('given paid > then preserves paid (#3107 Confirmed)', () => {
    expect(canonicalConversionStatus('paid')).toBe('paid');
  });

  it('given mixed case and padding > then returns paid (not folded)', () => {
    expect(canonicalConversionStatus('  PAID  ')).toBe('paid');
    expect(canonicalConversionStatus('Paid')).toBe('paid');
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
 * #3107 — `paid` stays `paid` on the JS canonicaliser. Quest/analytics Mongo
 * matchers still recognise both spellings as "partner settled the sale".
 * Withdrawable balance uses member-conversion-status Confirmed matchers.
 */
describe('canonicalConversionStatus <-> approvedConversionStatusMongoMatch', () => {
  const mongoMatches = (status: string): boolean =>
    anomalousApprovedConversionStatusMongoMatch().$in.some((p) =>
      p.test(status),
    );

  it.each(['approved', 'Approved', 'APPROVED', '  approved  '])(
    'given %p > then JS → approved and Mongo matches',
    (variant) => {
      expect(canonicalConversionStatus(variant)).toBe('approved');
      expect(mongoMatches(variant)).toBe(true);
    },
  );

  it.each(['paid', 'Paid', 'PAID', '  paid  '])(
    'given %p > then JS preserves paid and Mongo still matches (quest stats)',
    (variant) => {
      expect(canonicalConversionStatus(variant)).toBe('paid');
      expect(mongoMatches(variant)).toBe(true);
    },
  );

  it.each(['pending', 'rejected', 'quarantined', ''])(
    'given %p > then neither treats it as approved/paid',
    (variant) => {
      const canonical = canonicalConversionStatus(variant);
      expect(canonical).not.toBe('approved');
      expect(canonical).not.toBe('paid');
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
  it('allows pending, approved, and paid (#3107)', () => {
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
