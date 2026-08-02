import { ServiceUnavailableException } from '@nestjs/common';

import { assertMiniPayEnabled, isMiniPayEnabled } from './minipay-gate';

describe('MiniPay environment gate', () => {
  it.each([undefined, '', 'false', 'TRUE', '1'])(
    'fails closed for %p',
    (value) => {
      expect(isMiniPayEnabled(value)).toBe(false);
      expect(() => assertMiniPayEnabled(value)).toThrow(
        ServiceUnavailableException,
      );
    },
  );

  it('enables only the literal string true', () => {
    expect(isMiniPayEnabled('true')).toBe(true);
    expect(() => assertMiniPayEnabled('true')).not.toThrow();
  });
});
