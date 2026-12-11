import { BadRequestException } from '@nestjs/common';

import { assertSafeHttpRedirectUrl } from './sponsor-redirect-url';

describe('assertSafeHttpRedirectUrl', () => {
  it('accepts http and https URLs', () => {
    expect(
      assertSafeHttpRedirectUrl('https://saas.example/open?x=1').href,
    ).toBe('https://saas.example/open?x=1');
    expect(
      assertSafeHttpRedirectUrl('http://localhost:3000/callback').href,
    ).toBe('http://localhost:3000/callback');
  });

  it.each([
    '',
    '   ',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'https://saas.example/open\r\nSet-Cookie: a=1',
    'https://saas.example/open\u0000',
    'not-a-url',
  ])('rejects unsafe redirect URL %j', (bad) => {
    expect(() => assertSafeHttpRedirectUrl(bad)).toThrow(BadRequestException);
  });
});
