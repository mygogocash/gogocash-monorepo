import { BadRequestException } from '@nestjs/common';

import {
  ADMIN_POINT_GRANT_ACTION_PREFIX,
  MAX_ADMIN_POINT_GRANT,
  adminPointLedgerKey,
  adminPointRecipientLookup,
  normalizeAdminPointGrant,
  requireAdminPointRequestKey,
} from './admin-point-grant';

const VALID = {
  point_name: 'Loyalty top-up',
  point_amount: 500,
  user: 'a@b.co',
};

describe('normalizeAdminPointGrant', () => {
  it('trims the label and carries the recipient through untouched', () => {
    const command = normalizeAdminPointGrant({
      point_name: '  Loyalty top-up  ',
      point_amount: 500,
      user: '  a@b.co  ',
    });

    expect(command.pointName).toBe('Loyalty top-up');
    expect(command.recipient).toBe('a@b.co');
    expect(command.points).toBe(500);
  });

  it('NAMESPACES the ledger action so an operator cannot write a reserved one', () => {
    // getPoint sums every type:'add' row, so a grant credits the balance
    // whatever its action. But 'referral', 'purchase' and
    // 'reward_quest_social:*' are read by referral accounting and the quest
    // projection. An operator typing "referral" into a free-text label must
    // not be able to forge a row those consumers treat as their own.
    for (const reserved of ['referral', 'purchase', 'signup']) {
      const command = normalizeAdminPointGrant({
        ...VALID,
        point_name: reserved,
      });
      expect(command.action).toBe(
        `${ADMIN_POINT_GRANT_ACTION_PREFIX}${reserved}`,
      );
      expect(command.action).not.toBe(reserved);
    }
  });

  it('rejects a blank or oversized label', () => {
    for (const invalid of [
      '',
      '   ',
      '\t\n',
      'x'.repeat(121),
      42,
      null,
      undefined,
    ]) {
      expect(() =>
        normalizeAdminPointGrant({ ...VALID, point_name: invalid }),
      ).toThrow(BadRequestException);
    }
  });

  it('rejects a label carrying control characters', () => {
    // The label becomes the ledger `action` string that operators read back in
    // the activity log. An embedded NUL or newline would let one grant's
    // summary present itself as two log lines.
    for (const smuggled of ['top\u0000up', 'top\nup', 'top\rup']) {
      expect(() =>
        normalizeAdminPointGrant({ ...VALID, point_name: smuggled }),
      ).toThrow(BadRequestException);
    }
  });

  it('requires a WHOLE number of points — a point has no minor unit', () => {
    // Point.point is a Number and every existing writer stores integers. A
    // fractional grant would accumulate binary-float error across the
    // sum(add) - sum(remove) balance aggregation with nothing to round it.
    for (const fractional of [0.5, 100.01, 1e-7, '12.5']) {
      expect(() =>
        normalizeAdminPointGrant({ ...VALID, point_amount: fractional }),
      ).toThrow(BadRequestException);
    }
  });

  it('rejects zero, negative, non-finite and over-cap amounts', () => {
    for (const invalid of [
      0,
      -1,
      Number.NaN,
      Infinity,
      -Infinity,
      MAX_ADMIN_POINT_GRANT + 1,
      Number.MAX_SAFE_INTEGER,
      '',
      'abc',
      null,
      undefined,
    ]) {
      expect(() =>
        normalizeAdminPointGrant({ ...VALID, point_amount: invalid }),
      ).toThrow(BadRequestException);
    }
  });

  it('accepts an integer supplied as a numeric string', () => {
    expect(
      normalizeAdminPointGrant({ ...VALID, point_amount: '500' }).points,
    ).toBe(500);
  });

  it('accepts the cap exactly', () => {
    expect(
      normalizeAdminPointGrant({
        ...VALID,
        point_amount: MAX_ADMIN_POINT_GRANT,
      }).points,
    ).toBe(MAX_ADMIN_POINT_GRANT);
  });

  it('rejects a blank or oversized recipient', () => {
    for (const invalid of ['', '   ', 'x'.repeat(321), 7, null, undefined]) {
      expect(() =>
        normalizeAdminPointGrant({ ...VALID, user: invalid }),
      ).toThrow(BadRequestException);
    }
  });
});

describe('adminPointRecipientLookup', () => {
  it('reads a 24-hex member id as an exact identity', () => {
    const lookup = adminPointRecipientLookup('507f1f77bcf86cd799439011');
    expect(lookup).toEqual({ kind: 'id', id: '507f1f77bcf86cd799439011' });
  });

  it('does not accept a 12-character string as an id', () => {
    // Types.ObjectId.isValid() accepts any 12-byte string, which would turn a
    // 12-character typo into a lookup by a fabricated id.
    expect(() => adminPointRecipientLookup('abcdefghijkl')).toThrow(
      BadRequestException,
    );
  });

  it('lower-cases an email and offers both stored spellings to the query', () => {
    // users.email stores mixed case. A case-insensitive regex cannot use the
    // index, so the query asks for exact values and the caller re-compares.
    const lookup = adminPointRecipientLookup('Ops@Example.CO');
    expect(lookup.kind).toBe('email');
    if (lookup.kind !== 'email') throw new Error('unreachable');
    expect(lookup.normalized).toBe('ops@example.co');
    expect(lookup.storedCandidates).toEqual(
      expect.arrayContaining(['Ops@Example.CO', 'ops@example.co']),
    );
  });

  it('offers both Thai mobile shapes, because both are stored', () => {
    const lookup = adminPointRecipientLookup('081-234-5678');
    expect(lookup.kind).toBe('mobile');
    if (lookup.kind !== 'mobile') throw new Error('unreachable');
    expect(lookup.normalized).toBe('+66812345678');
    expect([...lookup.storedCandidates].sort()).toEqual([
      '+66812345678',
      '0812345678',
    ]);
  });

  it('treats the E.164 and national forms of one number identically', () => {
    const national = adminPointRecipientLookup('0812345678');
    const international = adminPointRecipientLookup('+66812345678');
    expect(national).toEqual(international);
  });

  it('REFUSES a recipient it cannot resolve exactly', () => {
    // A 9-digit value is a dropped leading zero or a landline. Guessing a
    // prefix would credit someone else's account.
    for (const unusable of ['081234567', 'not a contact', '+', '+66', 'a@b']) {
      expect(() => adminPointRecipientLookup(unusable)).toThrow(
        BadRequestException,
      );
    }
  });
});

describe('adminPointLedgerKey', () => {
  const EFFECT = {
    userId: '507f1f77bcf86cd799439011',
    action: 'admin_grant:Loyalty top-up',
    points: 500,
  };

  it('is deterministic for one effect, so a retry cannot double-credit', () => {
    expect(adminPointLedgerKey(EFFECT)).toBe(adminPointLedgerKey(EFFECT));
  });

  it('changes when the amount, the label or the recipient changes', () => {
    const base = adminPointLedgerKey(EFFECT);
    expect(adminPointLedgerKey({ ...EFFECT, points: 501 })).not.toBe(base);
    expect(
      adminPointLedgerKey({ ...EFFECT, action: 'admin_grant:Other' }),
    ).not.toBe(base);
    expect(
      adminPointLedgerKey({ ...EFFECT, userId: '507f1f77bcf86cd799439012' }),
    ).not.toBe(base);
  });

  it('lets a caller-supplied request key override the effect identity', () => {
    // Without a header, an identical second grant is refused as a duplicate.
    // With one, two deliberate identical grants get distinct keys and both
    // land — that is the escape hatch, and it is explicit.
    const first = adminPointLedgerKey({ ...EFFECT, requestKey: 'cmd-1' });
    const second = adminPointLedgerKey({ ...EFFECT, requestKey: 'cmd-2' });
    expect(first).not.toBe(second);
    expect(first).not.toBe(adminPointLedgerKey(EFFECT));
  });

  it('never exceeds the ledger key length the writer accepts', () => {
    const longest = adminPointLedgerKey({
      userId: '507f1f77bcf86cd799439011',
      action: `admin_grant:${'x'.repeat(120)}`,
      points: MAX_ADMIN_POINT_GRANT,
      requestKey: 'k'.repeat(128),
    });
    expect(longest.length).toBeLessThanOrEqual(512);
    expect(longest.length).toBeGreaterThan(0);
  });

  it('namespaces effect keys and request keys apart', () => {
    expect(adminPointLedgerKey(EFFECT)).toMatch(
      /^admin-point:effect:v1:[a-f0-9]{64}$/,
    );
    expect(adminPointLedgerKey({ ...EFFECT, requestKey: 'cmd-1' })).toMatch(
      /^admin-point:key:v1:[a-f0-9]{64}$/,
    );
  });
});

describe('requireAdminPointRequestKey', () => {
  it('treats an absent or blank header as no request key', () => {
    for (const absent of [undefined, null, '', '   ']) {
      expect(requireAdminPointRequestKey(absent)).toBeUndefined();
    }
  });

  it('accepts the same charset as the wallet adjust command key', () => {
    expect(requireAdminPointRequestKey(' grant.2026-08-10:1 ')).toBe(
      'grant.2026-08-10:1',
    );
  });

  it('rejects an over-long or unsafe key', () => {
    for (const invalid of [
      'k'.repeat(129),
      'has space',
      'semi;colon',
      '{}',
      5,
    ]) {
      expect(() => requireAdminPointRequestKey(invalid)).toThrow(
        BadRequestException,
      );
    }
  });
});
