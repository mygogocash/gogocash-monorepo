import { BadRequestException } from '@nestjs/common';
import {
  assertSafeTrackingLink,
  safeTrackingUrlOrNull,
} from './safe-tracking-link';

/**
 * Soft-null twin of `assertSafeTrackingLink`. Affiliate commercial sync and
 * coupon destination filters call this so a bad partner URL is dropped from
 * the patch instead of failing the whole sync — but only when the same
 * protocol / credentials / private-host rules reject it.
 */
describe('safeTrackingUrlOrNull', () => {
  it('given a safe https url > returns the trimmed value', () => {
    expect(safeTrackingUrlOrNull('  https://invol.co/aff_m?offer_id=1  ')).toBe(
      'https://invol.co/aff_m?offer_id=1',
    );
  });

  it.each([
    ['non-string', 77],
    ['empty string', ''],
    ['whitespace', '   '],
    ['relative path', '/relative/path'],
    ['javascript scheme', 'javascript:alert(1)'],
    ['embedded credentials', 'https://user:pw@invol.co/aff_m'],
    ['private host', 'https://10.1.2.3/track'],
    ['loopback host', 'https://localhost/track'],
  ])('given %s > returns null instead of throwing', (_name, value) => {
    expect(safeTrackingUrlOrNull(value)).toBeNull();
  });
});

describe('assertSafeTrackingLink', () => {
  it('given an https url > returns the trimmed value', () => {
    expect(assertSafeTrackingLink('https://invol.co/aff_m?offer_id=1')).toBe(
      'https://invol.co/aff_m?offer_id=1',
    );
  });

  it('given an http url > returns the trimmed value', () => {
    expect(assertSafeTrackingLink('http://invol.co/aff_m?offer_id=1')).toBe(
      'http://invol.co/aff_m?offer_id=1',
    );
  });

  it('given surrounding whitespace > trims before validating', () => {
    expect(
      assertSafeTrackingLink('  https://invol.co/aff_m?offer_id=1  '),
    ).toBe('https://invol.co/aff_m?offer_id=1');
  });

  it('given a javascript: link > throws BadRequestException', () => {
    expect(() => assertSafeTrackingLink('javascript:alert(1)')).toThrow(
      BadRequestException,
    );
  });

  it('given a relative path > throws BadRequestException', () => {
    expect(() => assertSafeTrackingLink('/relative/path')).toThrow(
      BadRequestException,
    );
  });

  it('given an android intent url > throws BadRequestException', () => {
    expect(() =>
      assertSafeTrackingLink('intent://evil#Intent;scheme=http;end'),
    ).toThrow(BadRequestException);
  });

  it('given a url with embedded credentials > throws BadRequestException', () => {
    expect(() =>
      assertSafeTrackingLink('https://user:pw@invol.co/aff_m'),
    ).toThrow(BadRequestException);
  });

  it('given an empty or whitespace-only value > throws BadRequestException', () => {
    expect(() => assertSafeTrackingLink('')).toThrow(BadRequestException);
    expect(() => assertSafeTrackingLink('   ')).toThrow(BadRequestException);
  });

  it.each([
    'https://localhost/track',
    'https://partner.local/track',
    'https://127.0.0.1/track',
    'https://10.1.2.3/track',
    'https://169.254.1.2/track',
    'https://192.168.1.2/track',
    'https://[::1]/track',
  ])('given an internal or reserved destination (%s) > rejects it', (value) => {
    expect(() => assertSafeTrackingLink(value)).toThrow(
      /loopback, private, or reserved host/i,
    );
  });

  it('given a custom field label > names it in the error message', () => {
    expect(() =>
      assertSafeTrackingLink('javascript:alert(1)', 'affiliate_tracking_link'),
    ).toThrow(/affiliate_tracking_link/);
  });
});
