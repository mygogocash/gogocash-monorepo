import {
  decideClaimableAccounts,
  MAX_ACCOUNTS_PER_CLAIM,
  normalizeClaimEmail,
  normalizeThaiPhone,
  storedPhoneVariants,
  uniqueClaimDeliveryEmail,
} from './mycashback-claim';

describe('normalizeThaiPhone', () => {
  it('maps the two shapes production actually stores onto one value', () => {
    // 3,632 of a 4,000-row sample are national, 343 are E.164. They must be
    // the same number or 91% of the collection is unclaimable.
    expect(normalizeThaiPhone('0812345678')).toBe('+66812345678');
    expect(normalizeThaiPhone('+66812345678')).toBe('+66812345678');
    expect(normalizeThaiPhone('0812345678')).toBe(
      normalizeThaiPhone('+66812345678'),
    );
  });

  it('tolerates the separators and padding present in real rows', () => {
    expect(normalizeThaiPhone(' 0812345678')).toBe('+66812345678');
    expect(normalizeThaiPhone('+66812345678 ')).toBe('+66812345678');
    expect(normalizeThaiPhone('081-234-5678')).toBe('+66812345678');
    expect(normalizeThaiPhone('(081) 234 5678')).toBe('+66812345678');
  });

  it('refuses the dirty values rather than making them matchable', () => {
    // Each of these exists in production. A value that normalises to something
    // comparable could collide with a real customer's number.
    expect(normalizeThaiPhone('+')).toBeNull();
    expect(normalizeThaiPhone(' ')).toBeNull();
    expect(normalizeThaiPhone('')).toBeNull();
    expect(normalizeThaiPhone('+66')).toBeNull();
  });

  it('refuses 9-digit values instead of guessing a missing digit', () => {
    // 5 of 4,000. Could be a dropped leading zero or a landline; inventing a
    // prefix would point the claim at someone else's number.
    expect(normalizeThaiPhone('081234567')).toBeNull();
  });

  it('refuses non-strings and non-numeric junk', () => {
    expect(normalizeThaiPhone(null)).toBeNull();
    expect(normalizeThaiPhone(undefined)).toBeNull();
    expect(normalizeThaiPhone(12345 as unknown)).toBeNull();
    expect(normalizeThaiPhone('not-a-phone')).toBeNull();
    expect(normalizeThaiPhone('+0812345678')).toBeNull();
  });

  it('accepts non-Thai E.164 without rewriting it', () => {
    expect(normalizeThaiPhone('+14155550123')).toBe('+14155550123');
  });
});

describe('storedPhoneVariants', () => {
  it('queries both stored shapes for a verified Thai number', () => {
    expect(storedPhoneVariants('+66812345678').sort()).toEqual(
      ['+66812345678', '0812345678'].sort(),
    );
  });

  it('does not invent a national form for a non-Thai number', () => {
    expect(storedPhoneVariants('+14155550123')).toEqual(['+14155550123']);
  });

  it('yields nothing for an unusable input, so the query cannot widen', () => {
    expect(storedPhoneVariants('+')).toEqual([]);
    expect(storedPhoneVariants('')).toEqual([]);
  });
});

describe('normalizeClaimEmail', () => {
  it('compares case-insensitively, matching the mixed case in production', () => {
    expect(normalizeClaimEmail('W.User@Gmail.com')).toBe('w.user@gmail.com');
    expect(normalizeClaimEmail('  user@example.co.th ')).toBe(
      'user@example.co.th',
    );
  });

  it('rejects malformed addresses', () => {
    expect(normalizeClaimEmail('')).toBeNull();
    expect(normalizeClaimEmail('  ')).toBeNull();
    expect(normalizeClaimEmail('no-at-sign')).toBeNull();
    expect(normalizeClaimEmail('a@b')).toBeNull();
    expect(normalizeClaimEmail('a@@b.com')).toBeNull();
    expect(normalizeClaimEmail(null)).toBeNull();
  });
});

describe('decideClaimableAccounts', () => {
  it('links every account carrying the proven phone', () => {
    // 9,829 production numbers carry exactly 2 accounts — the "link my 2
    // accounts to 1 GoGoCash account" case, settled by one verification.
    const decision = decideClaimableAccounts('phone', '+66812345678', [
      { id: 'a', phoneNumber: '0812345678' },
      { id: 'b', phoneNumber: '+66812345678' },
    ]);
    expect(decision.claimable.sort()).toEqual(['a', 'b']);
    expect(decision.rejected).toEqual([]);
  });

  it('rejects a candidate whose contact is not the proven one', () => {
    // The independent re-check: if the query ever widens, the extra row is
    // rejected and logged rather than linked.
    const decision = decideClaimableAccounts('phone', '+66812345678', [
      { id: 'a', phoneNumber: '0812345678' },
      { id: 'intruder', phoneNumber: '0899999999' },
    ]);
    expect(decision.claimable).toEqual(['a']);
    expect(decision.rejected).toEqual(['intruder']);
  });

  it('never crosses channels — an email row is not claimed by a phone proof', () => {
    const decision = decideClaimableAccounts('phone', '+66812345678', [
      { id: 'email-only', phoneNumber: null, email: 'someone@example.com' },
    ]);
    expect(decision.claimable).toEqual([]);
    expect(decision.rejected).toEqual(['email-only']);
  });

  it('matches email candidates case-insensitively', () => {
    const decision = decideClaimableAccounts('email', 'User@Example.com', [
      { id: 'a', email: 'user@example.com' },
      { id: 'b', email: 'USER@EXAMPLE.COM' },
      { id: 'c', email: 'other@example.com' },
    ]);
    expect(decision.claimable.sort()).toEqual(['a', 'b']);
    expect(decision.rejected).toEqual(['c']);
  });

  it('rejects everything when the proven contact itself is unusable', () => {
    // Fail closed: a caller that somehow reaches here with junk links nothing.
    const decision = decideClaimableAccounts('phone', '+', [
      { id: 'a', phoneNumber: '0812345678' },
    ]);
    expect(decision.claimable).toEqual([]);
    expect(decision.rejected).toEqual(['a']);
  });

  it('rejects a candidate whose own stored contact is dirty', () => {
    // A row storing " " must not be claimable by anyone.
    const decision = decideClaimableAccounts('phone', '+66812345678', [
      { id: 'dirty', phoneNumber: ' ' },
      { id: 'plus', phoneNumber: '+' },
    ]);
    expect(decision.claimable).toEqual([]);
    expect(decision.rejected.sort()).toEqual(['dirty', 'plus']);
  });

  it('handles an empty candidate set', () => {
    expect(decideClaimableAccounts('phone', '+66812345678', [])).toEqual({
      claimable: [],
      rejected: [],
    });
  });
});

describe('MAX_ACCOUNTS_PER_CLAIM', () => {
  it('sits above the worst real contact but far below a bulk transfer', () => {
    // Production's worst shared number carries 13 accounts.
    expect(MAX_ACCOUNTS_PER_CLAIM).toBeGreaterThan(13);
    expect(MAX_ACCOUNTS_PER_CLAIM).toBeLessThan(100);
  });
});

describe('uniqueClaimDeliveryEmail', () => {
  it('returns the shared address when every row agrees', () => {
    expect(
      uniqueClaimDeliveryEmail([
        { id: 'a', email: 'Owner@gogocash.co' },
        { id: 'b', email: 'owner@gogocash.co' },
      ]),
    ).toBe('owner@gogocash.co');
  });

  it('returns null when emails disagree or are missing', () => {
    expect(
      uniqueClaimDeliveryEmail([
        { id: 'a', email: 'a@gogocash.co' },
        { id: 'b', email: 'b@gogocash.co' },
      ]),
    ).toBeNull();
    expect(
      uniqueClaimDeliveryEmail([{ id: 'a', phoneNumber: '0812345678' }]),
    ).toBeNull();
    expect(uniqueClaimDeliveryEmail([])).toBeNull();
  });

  it('returns null when one phone hit has email and a sibling has none', () => {
    expect(
      uniqueClaimDeliveryEmail([
        { id: 'a', email: 'owner@gogocash.co', phoneNumber: '0812345678' },
        { id: 'b', phoneNumber: '0812345678' },
      ]),
    ).toBeNull();
  });
});
