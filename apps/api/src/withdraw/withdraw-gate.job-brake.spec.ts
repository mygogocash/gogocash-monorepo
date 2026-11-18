import { ServiceUnavailableException } from '@nestjs/common';

import {
  WithdrawalsBrakeError,
  assertWithdrawalsEnabledForJob,
} from './withdraw-gate';

/**
 * #6758: the master brake as the scheduled jobs read it. The same rule as the
 * routes' `assertWithdrawalsEnabled` (only the literal `false` stops), but a
 * job error, not an HTTP 503, so a job's per-item catch can tell it from an
 * item that failed.
 */
describe('assertWithdrawalsEnabledForJob (#6758)', () => {
  const saved = process.env.WITHDRAWALS_ENABLED;

  afterEach(() => {
    if (saved === undefined) delete process.env.WITHDRAWALS_ENABLED;
    else process.env.WITHDRAWALS_ENABLED = saved;
  });

  it('given the literal false > then it throws WithdrawalsBrakeError, which names the brake', () => {
    let thrown: unknown;
    try {
      assertWithdrawalsEnabledForJob('false');
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(WithdrawalsBrakeError);
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(ServiceUnavailableException);
    expect((thrown as Error).name).toBe('WithdrawalsBrakeError');
    expect((thrown as Error).message).toBe('WITHDRAWALS_ENABLED=false');
  });

  it.each([
    undefined,
    '',
    'true',
    'FALSE',
    'False',
    ' false',
    'false ',
    '0',
    'no',
  ])('given %j > then it does not throw: the default is unchanged', (raw) => {
    expect(() => assertWithdrawalsEnabledForJob(raw)).not.toThrow();
  });

  it('given no argument > then it reads WITHDRAWALS_ENABLED from this process on every call', () => {
    delete process.env.WITHDRAWALS_ENABLED;
    expect(() => assertWithdrawalsEnabledForJob()).not.toThrow();

    process.env.WITHDRAWALS_ENABLED = 'false';
    expect(() => assertWithdrawalsEnabledForJob()).toThrow(
      WithdrawalsBrakeError,
    );

    process.env.WITHDRAWALS_ENABLED = 'true';
    expect(() => assertWithdrawalsEnabledForJob()).not.toThrow();
  });
});
