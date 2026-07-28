import {
  assertRankBearingAllowed,
  canonicalizePartnerAction,
  canonicalizePartnerApp,
  displayOnlyLedgerPrefix,
  MINIPAY_DRAFT_ACTIONS,
  MINIPAY_PARTNER_KEY,
  PARTNER_ACTION_SOURCE_TYPE,
  PARTNER_EVENT_OUTCOMES,
  PARTNER_STATUSES,
  rankBearingLedgerPrefix,
  VALUE_KINDS,
  VERIFICATION_MODES,
  type PartnerAction,
} from './partner-program.contract';

function validAction(
  overrides: Partial<PartnerAction> = {},
): Record<string, unknown> {
  return {
    action_key: 'topup',
    verification_mode: 'chain_receipt',
    rank_bearing: false,
    value_kind: 'amount_minor',
    settlement_hold_hours: 0,
    per_user_cap: null,
    enabled: true,
    ...overrides,
  };
}

describe('partner-program constants', () => {
  it('pins the enum vocabularies so a rename cannot slip through', () => {
    expect([...PARTNER_STATUSES]).toEqual([
      'draft',
      'sandbox',
      'live',
      'suspended',
    ]);
    expect([...VERIFICATION_MODES]).toEqual([
      'chain_receipt',
      'partner_attested',
      'first_party',
    ]);
    expect([...VALUE_KINDS]).toEqual(['count', 'amount_minor']);
    expect([...PARTNER_EVENT_OUTCOMES]).toEqual([
      'accepted',
      'duplicate',
      'quarantined',
      'rejected',
    ]);
    expect(PARTNER_ACTION_SOURCE_TYPE).toBe('partner_action');
    expect(MINIPAY_PARTNER_KEY).toBe('minipay');
  });

  it('seeds MiniPay with two partner_attested draft actions', () => {
    // The seed is the whole point of Phase 2: MiniPay onboards display-only
    // and only earns chain_receipt promotion in a later phase. If a rank-
    // bearing action lands in this list, the money path can be minted before
    // the settlement side exists.
    expect(MINIPAY_DRAFT_ACTIONS).toHaveLength(2);
    for (const action of MINIPAY_DRAFT_ACTIONS) {
      expect(action.verification_mode).toBe('partner_attested');
      expect(action.rank_bearing).toBe(false);
    }
    expect(MINIPAY_DRAFT_ACTIONS.map((a) => a.action_key).sort()).toEqual([
      'topup',
      'verify',
    ]);
  });
});

describe('canonicalizePartnerAction > given a chain_receipt action > then', () => {
  it('accepts rank_bearing=true because settlement is chain-attested', () => {
    const action = canonicalizePartnerAction(
      validAction({ rank_bearing: true }),
    );
    expect(action.rank_bearing).toBe(true);
    expect(action.verification_mode).toBe('chain_receipt');
  });
});

describe('canonicalizePartnerAction > given a partner_attested action > then', () => {
  it('accepts rank_bearing=false as display-only', () => {
    const action = canonicalizePartnerAction(
      validAction({
        verification_mode: 'partner_attested',
        rank_bearing: false,
        value_kind: 'count',
      }),
    );
    expect(action.rank_bearing).toBe(false);
  });

  it('rejects rank_bearing=true rather than silently downgrading it', () => {
    // Silent downgrade would look correct in an admin review but would drop a
    // promise the operator thought they were making. Fail closed.
    expect(() =>
      canonicalizePartnerAction(
        validAction({
          verification_mode: 'partner_attested',
          rank_bearing: true,
          value_kind: 'count',
        }),
      ),
    ).toThrow(/rank_bearing=true requires verification_mode='chain_receipt'/);
  });
});

describe('canonicalizePartnerAction > given a first_party action > then', () => {
  it('FORCES rank_bearing to false even when the caller sets true', () => {
    // First-party telemetry can never carry rank weight. The rule is enforced
    // by coercion (not throw) so a client that dumps every action through the
    // same code path does not need to know the rule.
    const action = canonicalizePartnerAction(
      validAction({
        verification_mode: 'first_party',
        rank_bearing: true,
        value_kind: 'count',
      }),
    );
    expect(action.rank_bearing).toBe(false);
    expect(action.verification_mode).toBe('first_party');
  });
});

describe('canonicalizePartnerAction > given unknown enums > then throws', () => {
  it('throws on unknown verification_mode', () => {
    expect(() =>
      canonicalizePartnerAction(
        validAction({
          verification_mode: 'blockchain' as unknown as PartnerAction['verification_mode'],
        }),
      ),
    ).toThrow(/Unknown PartnerAction\.verification_mode/);
  });

  it('throws on unknown value_kind', () => {
    expect(() =>
      canonicalizePartnerAction(
        validAction({
          value_kind: 'weight' as unknown as PartnerAction['value_kind'],
        }),
      ),
    ).toThrow(/Unknown PartnerAction\.value_kind/);
  });

  it('throws on missing action_key', () => {
    expect(() =>
      canonicalizePartnerAction(validAction({ action_key: '' })),
    ).toThrow(/action_key required/);
  });

  it('throws on non-snake-case action_key', () => {
    expect(() =>
      canonicalizePartnerAction(validAction({ action_key: 'BadCase' })),
    ).toThrow(/action_key must match/);
  });

  it('throws on negative settlement hold', () => {
    expect(() =>
      canonicalizePartnerAction(validAction({ settlement_hold_hours: -1 })),
    ).toThrow(/settlement_hold_hours/);
  });

  it('throws on zero per_user_cap (use null for uncapped)', () => {
    expect(() =>
      canonicalizePartnerAction(validAction({ per_user_cap: 0 })),
    ).toThrow(/per_user_cap must be null or a positive integer/);
  });
});

describe('canonicalizePartnerApp > then', () => {
  const validApp = () => ({
    partner_key: 'minipay',
    status: 'draft',
    actions: MINIPAY_DRAFT_ACTIONS.map((a) => ({ ...a })),
    auth_mode: 'hmac',
    identity: { primary: 'wallet_address' as const },
    deeplink_key: 'minipay',
    config_revision: 0,
    daily_point_cap: null,
  });

  it('accepts the MiniPay draft shape', () => {
    const app = canonicalizePartnerApp(validApp());
    expect(app.partner_key).toBe('minipay');
    expect(app.status).toBe('draft');
    expect(app.actions).toHaveLength(2);
    expect(app.identity.primary).toBe('wallet_address');
  });

  it('throws on unknown status', () => {
    expect(() =>
      canonicalizePartnerApp({ ...validApp(), status: 'launched' }),
    ).toThrow(/Unknown PartnerAppConfig\.status/);
  });

  it('throws on unknown identity.primary', () => {
    expect(() =>
      canonicalizePartnerApp({
        ...validApp(),
        identity: { primary: 'email' as unknown as 'wallet_address' },
      }),
    ).toThrow(/identity\.primary/);
  });

  it('throws on duplicate action_key', () => {
    // Two actions sharing an action_key would collapse to one ledger
    // namespace, letting the same real-world event double-credit if it were
    // ever routed through both configs. Fail closed at load time.
    const app = validApp();
    app.actions = [
      { ...MINIPAY_DRAFT_ACTIONS[0]! },
      { ...MINIPAY_DRAFT_ACTIONS[0]! },
    ];
    expect(() => canonicalizePartnerApp(app)).toThrow(
      /Duplicate PartnerAction\.action_key/,
    );
  });

  it('throws on non-integer daily_point_cap', () => {
    expect(() =>
      canonicalizePartnerApp({ ...validApp(), daily_point_cap: 1.5 }),
    ).toThrow(/daily_point_cap must be null or a non-negative integer/);
  });
});

describe('assertRankBearingAllowed > then', () => {
  it('is a no-op when rank_bearing is false, whatever the mode', () => {
    for (const mode of VERIFICATION_MODES) {
      expect(() =>
        assertRankBearingAllowed({
          verification_mode: mode,
          rank_bearing: false,
        }),
      ).not.toThrow();
    }
  });

  it('allows rank_bearing=true only with chain_receipt', () => {
    expect(() =>
      assertRankBearingAllowed({
        verification_mode: 'chain_receipt',
        rank_bearing: true,
      }),
    ).not.toThrow();
    for (const mode of ['partner_attested', 'first_party'] as const) {
      expect(() =>
        assertRankBearingAllowed({
          verification_mode: mode,
          rank_bearing: true,
        }),
      ).toThrow(/Rank-bearing partner actions require/);
    }
  });
});

describe('ledger namespace prefixes > then', () => {
  it('rank-bearing folds into the existing quest task namespace', () => {
    // The leaderboard writer already scans quest:${id}:task: — partner-driven
    // rank points must share that ns so they show up on the same leaderboard.
    expect(rankBearingLedgerPrefix('68801122334455667788aabb')).toBe(
      'quest:68801122334455667788aabb:task:',
    );
  });

  it('display-only uses a partnersoft: namespace that cannot collide with money', () => {
    // If a partner_attested action is promoted to chain_receipt in Phase 8,
    // the prefix change invalidates any previously issued display-only
    // idempotency keys — that is the whole point of the separation.
    expect(displayOnlyLedgerPrefix('minipay')).toBe('partnersoft:minipay:');
    expect(displayOnlyLedgerPrefix('minipay')).not.toBe(
      rankBearingLedgerPrefix('minipay'),
    );
  });

  it('throws when the id argument is empty', () => {
    expect(() => rankBearingLedgerPrefix('')).toThrow();
    expect(() => rankBearingLedgerPrefix('   ')).toThrow();
    expect(() => displayOnlyLedgerPrefix('')).toThrow();
  });
});
