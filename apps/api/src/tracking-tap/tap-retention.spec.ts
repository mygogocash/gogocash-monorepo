import {
  TAP_RETENTION_CONFIRMED_MS,
  TAP_RETENTION_NO_ORDER_MS,
  TAP_RETENTION_REJECTED_MS,
  noOrderTapExpiresAt,
  retentionForOrderStatus,
} from './tap-retention';

describe('tap-retention (#3109 B2)', () => {
  const now = new Date('2026-10-07T00:00:00.000Z');

  it('Pending keeps forever (expires_at unset)', () => {
    expect(retentionForOrderStatus('pending', now)).toEqual({ kind: 'keep' });
    expect(retentionForOrderStatus('approved', now)).toEqual({ kind: 'keep' });
    expect(retentionForOrderStatus('pending_review', now)).toEqual({
      kind: 'keep',
    });
  });

  it('Confirmed (paid) expires 30 days after the status time', () => {
    expect(retentionForOrderStatus('paid', now)).toEqual({
      kind: 'expire_at',
      at: new Date(now.getTime() + TAP_RETENTION_CONFIRMED_MS),
    });
  });

  it('Rejected expires 90 days after the status time', () => {
    expect(retentionForOrderStatus('rejected', now)).toEqual({
      kind: 'expire_at',
      at: new Date(now.getTime() + TAP_RETENTION_REJECTED_MS),
    });
  });

  it('no-order default is 90 days from write time', () => {
    expect(noOrderTapExpiresAt(now)).toEqual(
      new Date(now.getTime() + TAP_RETENTION_NO_ORDER_MS),
    );
  });

  it('unknown status keeps (fail closed)', () => {
    expect(retentionForOrderStatus('mystery', now)).toEqual({ kind: 'keep' });
  });
});
