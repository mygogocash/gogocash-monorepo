import { HttpException } from '@nestjs/common';

import {
  assertGototrackEnabled,
  GOTOTRACK_DISABLED_CODE,
  isGototrackEnabled,
} from './gototrack-gate';

/**
 * Mirrors `withdraw-gate.spec.ts`. Only the literal string `'false'`
 * disables the feature — same exact-match idiom as WITHDRAWALS_ENABLED
 * and CRON_ENABLED. Both `GOGOTRACK_ENABLED` (canonical) and
 * `GOTOTRACK_ENABLED` (legacy typo alias) are honoured; primary wins.
 */
describe('isGototrackEnabled', () => {
  it('given GOGOTRACK_ENABLED=false > then GoGoTrack is disabled', () => {
    expect(isGototrackEnabled('false')).toBe(false);
  });

  it('given the alias GOTOTRACK_ENABLED=false and no canonical value > then disabled', () => {
    expect(isGototrackEnabled(undefined, 'false')).toBe(false);
  });

  it('given canonical=true and alias=false > canonical wins (enabled)', () => {
    expect(isGototrackEnabled('true', 'false')).toBe(true);
  });

  it('given both undefined > stays enabled (fail-open on unset)', () => {
    expect(isGototrackEnabled(undefined, undefined)).toBe(true);
  });

  it('given non-literal variants > stays enabled (exact-match idiom)', () => {
    expect(isGototrackEnabled('FALSE')).toBe(true);
    expect(isGototrackEnabled('0')).toBe(true);
    expect(isGototrackEnabled(' false')).toBe(true);
    expect(isGototrackEnabled('true')).toBe(true);
  });
});

describe('assertGototrackEnabled', () => {
  it('given canonical=false > throws HttpException 503 carrying GOTOTRACK_DISABLED code', () => {
    expect.assertions(3);
    try {
      assertGototrackEnabled('false');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(503);
      expect((error as HttpException).getResponse()).toEqual(
        expect.objectContaining({ code: GOTOTRACK_DISABLED_CODE }),
      );
    }
  });

  it('given alias=false and no canonical > throws 503 with GOTOTRACK_DISABLED', () => {
    expect.assertions(2);
    try {
      assertGototrackEnabled(undefined, 'false');
    } catch (error) {
      expect((error as HttpException).getStatus()).toBe(503);
      expect((error as HttpException).getResponse()).toEqual(
        expect.objectContaining({ code: GOTOTRACK_DISABLED_CODE }),
      );
    }
  });

  it('given enabled > does not throw', () => {
    expect(() => assertGototrackEnabled('true')).not.toThrow();
    expect(() => assertGototrackEnabled(undefined, undefined)).not.toThrow();
  });
});

describe('GOTOTRACK_DISABLED_CODE', () => {
  it('is the stable code string clients pin to for L2 self-disarm', () => {
    expect(GOTOTRACK_DISABLED_CODE).toBe('GOTOTRACK_DISABLED');
  });
});
