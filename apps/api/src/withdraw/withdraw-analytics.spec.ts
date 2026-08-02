import {
  ANALYTICS_SYSTEM_DISTINCT_ID,
  mapWithdrawBlockReason,
  WITHDRAW_FAILURE_REASON,
} from './withdraw-analytics';

describe('withdraw-analytics', () => {
  it('mapWithdrawBlockReason > given below_minimum > then min_amount', () => {
    expect(mapWithdrawBlockReason('below_minimum')).toBe('min_amount');
  });

  it('mapWithdrawBlockReason > given insufficient_balance > then risk', () => {
    expect(mapWithdrawBlockReason('insufficient_balance')).toBe('risk');
  });

  it('mapWithdrawBlockReason > given withdrawals_paused > then cooldown', () => {
    expect(mapWithdrawBlockReason('withdrawals_paused')).toBe('cooldown');
  });

  it('failure reasons are fixed enums (no free text)', () => {
    expect(Object.values(WITHDRAW_FAILURE_REASON)).toEqual(
      expect.arrayContaining([
        'admin_rejected',
        'on_chain_record_failed',
        'chain_record_failed_after_external_submission',
      ]),
    );
  });

  it('system distinct id is stable', () => {
    expect(ANALYTICS_SYSTEM_DISTINCT_ID).toBe('system');
  });
});
