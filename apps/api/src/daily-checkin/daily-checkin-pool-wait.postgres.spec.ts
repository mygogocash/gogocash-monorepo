import { HttpException } from '@nestjs/common';

import { splitPoolWaitRefusals } from './daily-checkin-pool-wait.postgres';

/**
 * The helper the 200-member load case of the claim spec uses on a named
 * server, where a small pool can refuse a claim for waiting on a connection
 * (a capacity limit, not a defect). The named-server path of that case is not
 * run by this file: this checks only what counts as an acceptable refusal.
 */
describe('splitPoolWaitRefusals', () => {
  const poolWait = () =>
    Object.assign(
      new Error('Unable to start a transaction in the given time.'),
      {
        code: 'P2028',
      },
    );

  it('counts Prisma’s wait for a connection as a pool wait', () => {
    const error = poolWait();
    expect(splitPoolWaitRefusals([error])).toEqual({
      poolWait: [error],
      other: [],
    });
  });

  it('keeps every other failure as other, so a real defect still fails the case', () => {
    const expired = Object.assign(
      new Error('Transaction already closed: the transaction expired.'),
      { code: 'P2028' },
    );
    const others: unknown[] = [
      expired,
      Object.assign(new Error('duplicate'), { code: 'P2002' }),
      Object.assign(
        new Error('Unable to start a transaction in the given time.'),
        {
          code: 'P2034',
        },
      ),
      new Error('Unable to start a transaction in the given time.'),
      new HttpException('wrapped', 500),
      null,
      undefined,
      'P2028',
    ];
    expect(splitPoolWaitRefusals(others)).toEqual({
      poolWait: [],
      other: others,
    });
  });

  it('does not take an HttpException for a pool wait, even with the pool wait’s code and text', () => {
    const wrapped = Object.assign(
      new HttpException(
        'Unable to start a transaction in the given time.',
        503,
      ),
      { code: 'P2028' },
    );
    expect(splitPoolWaitRefusals([wrapped])).toEqual({
      poolWait: [],
      other: [wrapped],
    });
  });

  it('splits a mixed list and keeps the order', () => {
    const a = poolWait();
    const b = new Error('boom');
    const c = poolWait();
    expect(splitPoolWaitRefusals([a, b, c])).toEqual({
      poolWait: [a, c],
      other: [b],
    });
  });
});
