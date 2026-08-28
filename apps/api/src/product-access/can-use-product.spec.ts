import {
  canUseProduct,
  resolveProductAccessSnapshot,
} from './can-use-product';

const USER = '507f1f77bcf86cd799439011';

describe('resolveProductAccessSnapshot', () => {
  it('treats a missing row as off with no grants', () => {
    expect(resolveProductAccessSnapshot(null)).toEqual({
      mode: 'off',
      grantIds: new Set(),
    });
  });

  it('treats junk mode as off', () => {
    expect(resolveProductAccessSnapshot({ mode: 'live' }).mode).toBe('off');
  });

  it('keeps only 24-hex grant ids, lowercased', () => {
    const snap = resolveProductAccessSnapshot({ mode: 'allowlist' }, [
      ' 507F1F77BCF86CD799439011 ',
      'not-an-id',
      '507f1f77bcf86cd799439012',
    ]);
    expect(snap.mode).toBe('allowlist');
    expect([...snap.grantIds]).toEqual([
      '507f1f77bcf86cd799439011',
      '507f1f77bcf86cd799439012',
    ]);
  });
});

describe('canUseProduct', () => {
  it('off admits nobody, including everyone-mode guests', () => {
    const snap = resolveProductAccessSnapshot({ mode: 'off' }, [USER]);
    expect(canUseProduct(snap, USER)).toBe(false);
    expect(
      canUseProduct(snap, null, { allowGuestWhenEveryone: true }),
    ).toBe(false);
  });

  it('allowlist with zero grants admits nobody', () => {
    const snap = resolveProductAccessSnapshot({ mode: 'allowlist' });
    expect(canUseProduct(snap, USER)).toBe(false);
    expect(canUseProduct(snap, null, { allowGuestWhenEveryone: true })).toBe(
      false,
    );
  });

  it('allowlist admits only granted ids', () => {
    const snap = resolveProductAccessSnapshot({ mode: 'allowlist' }, [USER]);
    expect(canUseProduct(snap, USER)).toBe(true);
    expect(canUseProduct(snap, USER.toUpperCase())).toBe(true);
    expect(canUseProduct(snap, '507f1f77bcf86cd799439012')).toBe(false);
    expect(canUseProduct(snap, null, { allowGuestWhenEveryone: true })).toBe(
      false,
    );
  });

  it('everyone admits signed-in users and optional Compare guests', () => {
    const snap = resolveProductAccessSnapshot({ mode: 'everyone' });
    expect(canUseProduct(snap, USER)).toBe(true);
    expect(canUseProduct(snap, null)).toBe(false);
    expect(
      canUseProduct(snap, null, { allowGuestWhenEveryone: true }),
    ).toBe(true);
  });
});
