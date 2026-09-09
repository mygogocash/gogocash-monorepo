import { emailFromAccessPayload } from './access-jwt';

describe('emailFromAccessPayload', () => {
  it('accepts a lowercase email claim', () => {
    expect(emailFromAccessPayload({ email: 'ops@gogocash.co' })).toBe(
      'ops@gogocash.co',
    );
  });

  it('trims and lowercases', () => {
    expect(emailFromAccessPayload({ email: '  Ops@GoGoCash.CO ' })).toBe(
      'ops@gogocash.co',
    );
  });

  it('rejects missing or malformed emails', () => {
    expect(emailFromAccessPayload(null)).toBeNull();
    expect(emailFromAccessPayload({})).toBeNull();
    expect(emailFromAccessPayload({ email: 'not-an-email' })).toBeNull();
    expect(emailFromAccessPayload({ email: 'a@b' })).toBeNull();
    expect(emailFromAccessPayload({ email: 1 })).toBeNull();
  });
});
