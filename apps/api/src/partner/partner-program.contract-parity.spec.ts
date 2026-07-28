// Guards the deliberate duplication between the API's runtime partner-program
// contract and the canonical @gogocash/contracts one that admin (and later
// the customer app) compile directly. The API SWC runtime cannot load the
// source-consumed contracts package, so the canonicalization logic lives
// twice — this spec turns silent drift into a red build.
//
// Drift here is invisible at runtime: the admin form would validate a
// partner action with one rule while the API accepts webhooks under a
// different rule. A rank-bearing coercion drift is a money-path bug that
// would silently mint leaderboard points from a partner-attested source, so
// the parity of `canonicalizePartnerAction` and `assertRankBearingAllowed`
// is load-bearing, not cosmetic.
import * as contracts from '../../../../packages/contracts/src/index';
import * as apiContract from './partner-program.contract';

describe('partner-program contract parity', () => {
  it('re-exports the partner-program contract from the contracts package barrel', () => {
    expect(typeof contracts.canonicalizePartnerAction).toBe('function');
    expect(typeof contracts.canonicalizePartnerApp).toBe('function');
    expect(typeof contracts.assertRankBearingAllowed).toBe('function');
    expect(typeof contracts.rankBearingLedgerPrefix).toBe('function');
    expect(typeof contracts.displayOnlyLedgerPrefix).toBe('function');
  });

  it('agrees on constant enum vocabularies', () => {
    expect([...contracts.PARTNER_STATUSES]).toEqual([
      ...apiContract.PARTNER_STATUSES,
    ]);
    expect([...contracts.VERIFICATION_MODES]).toEqual([
      ...apiContract.VERIFICATION_MODES,
    ]);
    expect([...contracts.VALUE_KINDS]).toEqual([...apiContract.VALUE_KINDS]);
    expect([...contracts.PARTNER_EVENT_OUTCOMES]).toEqual([
      ...apiContract.PARTNER_EVENT_OUTCOMES,
    ]);
    expect(contracts.PARTNER_ACTION_SOURCE_TYPE).toBe(
      apiContract.PARTNER_ACTION_SOURCE_TYPE,
    );
    expect(contracts.MINIPAY_PARTNER_KEY).toBe(apiContract.MINIPAY_PARTNER_KEY);
  });

  it('agrees on the MiniPay draft action seed', () => {
    // Object.freeze results in a readonly array — clone before deep-equal so
    // Jest does not diff the two frozen references.
    const canonicalSeed = contracts.MINIPAY_DRAFT_ACTIONS.map((action) => ({
      ...action,
    }));
    const apiSeed = apiContract.MINIPAY_DRAFT_ACTIONS.map((action) => ({
      ...action,
    }));
    expect(canonicalSeed).toEqual(apiSeed);
  });

  it('agrees on ledger namespace prefixes', () => {
    const questId = '68801122334455667788aabb';
    expect(contracts.rankBearingLedgerPrefix(questId)).toBe(
      apiContract.rankBearingLedgerPrefix(questId),
    );
    expect(contracts.displayOnlyLedgerPrefix('minipay')).toBe(
      apiContract.displayOnlyLedgerPrefix('minipay'),
    );
  });

  it('agrees on canonicalizePartnerAction for the happy paths', () => {
    const cases: unknown[] = [
      {
        action_key: 'topup',
        verification_mode: 'chain_receipt',
        rank_bearing: true,
        value_kind: 'amount_minor',
        settlement_hold_hours: 0,
        per_user_cap: null,
        enabled: true,
      },
      {
        action_key: 'verify',
        verification_mode: 'partner_attested',
        rank_bearing: false,
        value_kind: 'count',
        settlement_hold_hours: 24,
        per_user_cap: 1,
        enabled: true,
      },
      {
        action_key: 'app_open',
        verification_mode: 'first_party',
        // FORCE-to-false rule: a caller that fills this with `true` should be
        // silently corrected, not thrown.
        rank_bearing: true,
        value_kind: 'count',
        settlement_hold_hours: 0,
        per_user_cap: 5,
        enabled: false,
      },
    ];
    for (const raw of cases) {
      expect(contracts.canonicalizePartnerAction(raw)).toEqual(
        apiContract.canonicalizePartnerAction(raw),
      );
    }
  });

  it('agrees on canonicalizePartnerAction rejection cases', () => {
    const rejections: unknown[] = [
      null,
      'not-an-object',
      {
        action_key: '',
        verification_mode: 'chain_receipt',
        value_kind: 'count',
        settlement_hold_hours: 0,
      },
      {
        action_key: 'x',
        verification_mode: 'nope',
        value_kind: 'count',
        settlement_hold_hours: 0,
      },
      {
        action_key: 'x',
        verification_mode: 'chain_receipt',
        value_kind: 'nope',
        settlement_hold_hours: 0,
      },
      {
        action_key: 'x',
        verification_mode: 'partner_attested',
        rank_bearing: true,
        value_kind: 'count',
        settlement_hold_hours: 0,
      },
      {
        action_key: 'x',
        verification_mode: 'chain_receipt',
        value_kind: 'count',
        settlement_hold_hours: -1,
      },
      {
        action_key: 'BadCase',
        verification_mode: 'chain_receipt',
        value_kind: 'count',
        settlement_hold_hours: 0,
      },
      {
        action_key: 'x',
        verification_mode: 'chain_receipt',
        value_kind: 'count',
        settlement_hold_hours: 0,
        per_user_cap: 0,
      },
    ];
    for (const raw of rejections) {
      let canonicalThrew = false;
      let apiThrew = false;
      try {
        contracts.canonicalizePartnerAction(raw);
      } catch {
        canonicalThrew = true;
      }
      try {
        apiContract.canonicalizePartnerAction(raw);
      } catch {
        apiThrew = true;
      }
      expect({ raw, canonicalThrew, apiThrew }).toEqual({
        raw,
        canonicalThrew: true,
        apiThrew: true,
      });
    }
  });

  it('agrees on canonicalizePartnerApp for the MiniPay draft app', () => {
    const raw = {
      partner_key: 'minipay',
      status: 'draft',
      actions: contracts.MINIPAY_DRAFT_ACTIONS.map((action) => ({ ...action })),
      auth_mode: 'hmac',
      identity: { primary: 'wallet_address' },
      deeplink_key: 'minipay',
      config_revision: 0,
      daily_point_cap: null,
    };
    expect(contracts.canonicalizePartnerApp(raw)).toEqual(
      apiContract.canonicalizePartnerApp(raw),
    );
  });

  it('agrees on canonicalizePartnerApp rejection cases', () => {
    const rejections: unknown[] = [
      null,
      {
        partner_key: '',
        status: 'draft',
        actions: [],
        auth_mode: 'hmac',
        identity: { primary: 'wallet_address' },
        deeplink_key: 'x',
        config_revision: 0,
      },
      {
        partner_key: 'minipay',
        status: 'nope',
        actions: [],
        auth_mode: 'hmac',
        identity: { primary: 'wallet_address' },
        deeplink_key: 'x',
        config_revision: 0,
      },
      {
        partner_key: 'minipay',
        status: 'draft',
        actions: [],
        auth_mode: '',
        identity: { primary: 'wallet_address' },
        deeplink_key: 'x',
        config_revision: 0,
      },
      {
        partner_key: 'minipay',
        status: 'draft',
        actions: [],
        auth_mode: 'hmac',
        identity: { primary: 'weird' },
        deeplink_key: 'x',
        config_revision: 0,
      },
      {
        partner_key: 'minipay',
        status: 'draft',
        // Duplicate action_key across the array.
        actions: [
          {
            action_key: 'topup',
            verification_mode: 'partner_attested',
            value_kind: 'count',
            settlement_hold_hours: 0,
            per_user_cap: 1,
            enabled: true,
          },
          {
            action_key: 'topup',
            verification_mode: 'partner_attested',
            value_kind: 'count',
            settlement_hold_hours: 0,
            per_user_cap: 1,
            enabled: true,
          },
        ],
        auth_mode: 'hmac',
        identity: { primary: 'wallet_address' },
        deeplink_key: 'x',
        config_revision: 0,
      },
    ];
    for (const raw of rejections) {
      let canonicalThrew = false;
      let apiThrew = false;
      try {
        contracts.canonicalizePartnerApp(raw);
      } catch {
        canonicalThrew = true;
      }
      try {
        apiContract.canonicalizePartnerApp(raw);
      } catch {
        apiThrew = true;
      }
      expect({ raw, canonicalThrew, apiThrew }).toEqual({
        raw,
        canonicalThrew: true,
        apiThrew: true,
      });
    }
  });

  it('agrees on assertRankBearingAllowed', () => {
    const allowed = {
      verification_mode: 'chain_receipt' as const,
      rank_bearing: true,
    };
    expect(() => contracts.assertRankBearingAllowed(allowed)).not.toThrow();
    expect(() => apiContract.assertRankBearingAllowed(allowed)).not.toThrow();

    for (const mode of ['partner_attested', 'first_party'] as const) {
      const rejected = { verification_mode: mode, rank_bearing: true };
      expect(() => contracts.assertRankBearingAllowed(rejected)).toThrow();
      expect(() => apiContract.assertRankBearingAllowed(rejected)).toThrow();
    }
  });
});
