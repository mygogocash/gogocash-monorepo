import { ServiceUnavailableException } from '@nestjs/common';

import {
  assertPartnerEnabled,
  isPartnerEnabled,
  partnerKillSwitchEnvName,
} from './partner-kill-switch';

describe('partnerKillSwitchEnvName', () => {
  it('given a canonical lowercase key > then upcases and prefixes with PARTNER_', () => {
    expect(partnerKillSwitchEnvName('minipay')).toBe('PARTNER_MINIPAY_ENABLED');
  });

  it('given a key with non-alphanumeric chars > then replaces them with underscore', () => {
    // Mirrors the pattern used across the partner surface: `partner_key`
    // may contain `-`, `_`, and digits (see PARTNER_KEY_PATTERN in
    // partner-program.contract.ts). The env-var mangling must not
    // silently collapse two distinct keys onto the same var, which is why
    // this test covers the ambiguous case.
    expect(partnerKillSwitchEnvName('some-partner.v2')).toBe(
      'PARTNER_SOME_PARTNER_V2_ENABLED',
    );
    expect(partnerKillSwitchEnvName('a_b-c')).toBe('PARTNER_A_B_C_ENABLED');
  });

  it('given whitespace-only key > then throws (never silently gates on "PARTNER__ENABLED")', () => {
    expect(() => partnerKillSwitchEnvName('   ')).toThrow(/non-empty/);
    expect(() => partnerKillSwitchEnvName('')).toThrow(/non-empty/);
  });
});

describe('isPartnerEnabled', () => {
  it('given the literal string false > then the partner is disabled', () => {
    expect(
      isPartnerEnabled('minipay', { PARTNER_MINIPAY_ENABLED: 'false' }),
    ).toBe(false);
  });

  it('given undefined (var not set) > then the partner stays enabled (fail-open on typos)', () => {
    // The core kill-switch property: an operator who deletes the env var
    // by accident must NOT quietly disable the partner. The safety story
    // here is "loud log line on ingest", not "silent 503".
    expect(isPartnerEnabled('minipay', {})).toBe(true);
  });

  it('given non-literal variants > then the partner stays enabled (exact-match idiom)', () => {
    // A common landmine: env vars stringify oddly, and case/whitespace
    // rules differ by shell. Only the exact byte sequence `false`
    // disables — matches withdraw-gate exactly so an operator's muscle
    // memory carries between money-path and partner-path.
    for (const value of [
      'FALSE',
      '0',
      ' false',
      'false ',
      'true',
      'disabled',
    ]) {
      expect(
        isPartnerEnabled('minipay', { PARTNER_MINIPAY_ENABLED: value }),
      ).toBe(true);
    }
  });

  it('given a typo in the env var name > then the partner stays enabled (cannot silently disable)', () => {
    // The whole reason the mangling has a test: a run of the env is only
    // valid if it matches EXACTLY. `PARTNER_MINIPAY_ENABLE` (missing the
    // trailing D) or `PARTNER_MINIPAY__ENABLED` (double underscore) must
    // not kill MiniPay. If someone changes the mangling rule this test
    // is the tripwire.
    expect(
      isPartnerEnabled('minipay', {
        PARTNER_MINIPAY_ENABLE: 'false',
        PARTNER_MINIPAY__ENABLED: 'false',
      }),
    ).toBe(true);
  });

  it('given the wrong partner disabled > then the target partner stays enabled', () => {
    // Kill-switching one partner must never take another down. The pair
    // of assertions confirms both the negative and the positive path in
    // one shot so a future refactor that reads the wrong var name is
    // caught before it merges.
    const env = { PARTNER_OTHER_ENABLED: 'false' };
    expect(isPartnerEnabled('other', env)).toBe(false);
    expect(isPartnerEnabled('minipay', env)).toBe(true);
  });
});

describe('assertPartnerEnabled', () => {
  it('given the partner is disabled > then throws ServiceUnavailableException with the partner key in the message', () => {
    // Message shape matters: it goes into the customer-facing retry
    // screen. If a future refactor strips the partner key, the customer
    // sees an anonymous 503 and support has to guess which partner is
    // paused.
    expect(() =>
      assertPartnerEnabled('minipay', { PARTNER_MINIPAY_ENABLED: 'false' }),
    ).toThrow(ServiceUnavailableException);
    expect(() =>
      assertPartnerEnabled('minipay', { PARTNER_MINIPAY_ENABLED: 'false' }),
    ).toThrow(/minipay/);
  });

  it('given the partner is enabled > then does not throw', () => {
    expect(() => assertPartnerEnabled('minipay', {})).not.toThrow();
    expect(() =>
      assertPartnerEnabled('minipay', { PARTNER_MINIPAY_ENABLED: 'true' }),
    ).not.toThrow();
  });
});
