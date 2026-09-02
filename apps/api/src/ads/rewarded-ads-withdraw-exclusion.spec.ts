import { readFileSync } from 'node:fs';
import path from 'node:path';

import { AD_REWARD_ACTION } from './rewarded-ads-enabled';

describe('ad_reward withdraw exclusion', () => {
  const withdrawSrc = readFileSync(
    path.resolve(__dirname, '../withdraw/withdraw.service.ts'),
    'utf8',
  );

  it('keeps the dedicated ad_reward action name stable', () => {
    expect(AD_REWARD_ACTION).toBe('ad_reward');
  });

  it('checkWithdraw still sums conversions + walletAdjustments, never Point rows', () => {
    const start = withdrawSrc.indexOf('async checkWithdraw(');
    const next = withdrawSrc.indexOf('\n  async ', start + 1);
    const body = withdrawSrc.slice(start, next === -1 ? undefined : next);
    expect(body).toContain('allConversions');
    expect(body).toContain('walletAdjustments');
    expect(body).not.toMatch(/pointModel|this\.point\b|action:\s*'ad_reward'/);
  });
});
