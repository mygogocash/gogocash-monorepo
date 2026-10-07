import {
  TRACKING_TAP_CONFIRMED_RETENTION_MS,
  TRACKING_TAP_NO_ORDER_RETENTION_MS,
  TRACKING_TAP_REJECTED_RETENTION_MS,
  tapExpiresAtForOrderStatus,
  tapRetentionStatusFromConversionStatus,
} from './tap-retention';

describe('tap-retention (#3109 B2)', () => {
  const at = new Date('2026-10-01T00:00:00.000Z');

  it('maps partner statuses onto the owner ladder', () => {
    expect(tapRetentionStatusFromConversionStatus('pending')).toBe('pending');
    expect(tapRetentionStatusFromConversionStatus('approved')).toBe('pending');
    expect(tapRetentionStatusFromConversionStatus('paid')).toBe('confirmed');
    expect(tapRetentionStatusFromConversionStatus('rejected')).toBe('rejected');
  });

  it('keeps Pending forever and times the rest from the status change', () => {
    expect(tapExpiresAtForOrderStatus('pending', at)).toBeNull();
    expect(tapExpiresAtForOrderStatus('confirmed', at)?.getTime()).toBe(
      at.getTime() + TRACKING_TAP_CONFIRMED_RETENTION_MS,
    );
    expect(tapExpiresAtForOrderStatus('rejected', at)?.getTime()).toBe(
      at.getTime() + TRACKING_TAP_REJECTED_RETENTION_MS,
    );
    expect(tapExpiresAtForOrderStatus('none', at)?.getTime()).toBe(
      at.getTime() + TRACKING_TAP_NO_ORDER_RETENTION_MS,
    );
  });
});
