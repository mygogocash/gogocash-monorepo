import { currentPhoneOf } from './current-phone';

describe('currentPhoneOf (#3665 legacy mobile)', () => {
  it('prefers verified_phone_e164 over mobile', () => {
    expect(
      currentPhoneOf({
        verified_phone_e164: '+66811111111',
        mobile: '0899999999',
      }),
    ).toBe('+66811111111');
  });

  it('normalises a Thai local mobile when verified_phone_e164 is missing', () => {
    expect(currentPhoneOf({ mobile: '0899999999' })).toBe('+66899999999');
    expect(currentPhoneOf({ mobile: ' 081-234-5678 ' })).toBe('+66812345678');
  });

  it('keeps a stored E.164 mobile when verified_phone_e164 is missing', () => {
    expect(currentPhoneOf({ mobile: '+66812345678' })).toBe('+66812345678');
  });

  it('returns empty for blank, ambiguous or unparseable mobile', () => {
    expect(currentPhoneOf({})).toBe('');
    expect(currentPhoneOf({ verified_phone_e164: '  ' })).toBe('');
    expect(currentPhoneOf({ mobile: '812345678' })).toBe('');
    expect(currentPhoneOf({ mobile: '+' })).toBe('');
    expect(currentPhoneOf({ mobile: '   ' })).toBe('');
  });
});
