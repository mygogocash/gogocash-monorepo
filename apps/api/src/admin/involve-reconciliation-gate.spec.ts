import { ForbiddenException } from '@nestjs/common';

import { assertInvolveReconciliationEnabled } from './involve-reconciliation-gate';

/**
 * #5211 (founder, 2 Nov 2026): one switch stops every partner re-read. The
 * admin re-reads share this gate, so they all refuse the same way: 403, in
 * the words the month Apply already used.
 */
describe('assertInvolveReconciliationEnabled (#5211)', () => {
  const BEFORE = process.env.INVOLVE_RECONCILIATION_ENABLED;
  afterEach(() => {
    if (BEFORE === undefined) delete process.env.INVOLVE_RECONCILIATION_ENABLED;
    else process.env.INVOLVE_RECONCILIATION_ENABLED = BEFORE;
  });

  it('given the switch is exactly false > then it refuses with 403 and the month Apply words', () => {
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
    let refusal: unknown = 'not refused';
    try {
      assertInvolveReconciliationEnabled();
    } catch (error) {
      refusal = error;
    }

    expect(refusal).toBeInstanceOf(ForbiddenException);
    expect((refusal as ForbiddenException).getStatus()).toBe(403);
    expect((refusal as ForbiddenException).getResponse()).toEqual({
      statusCode: 403,
      message:
        'Involve reconciliation is switched off on this server (INVOLVE_RECONCILIATION_ENABLED=false).',
      error: 'Forbidden',
    });
  });

  it.each([undefined, 'true', '1', '0', '', 'False', 'FALSE', ' false'])(
    'given the switch is %p > then the re-read may run',
    (value) => {
      if (value === undefined)
        delete process.env.INVOLVE_RECONCILIATION_ENABLED;
      else process.env.INVOLVE_RECONCILIATION_ENABLED = value;

      expect(() => assertInvolveReconciliationEnabled()).not.toThrow();
    },
  );
});
