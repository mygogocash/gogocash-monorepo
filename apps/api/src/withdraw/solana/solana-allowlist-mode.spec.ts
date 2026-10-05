import {
  evaluateSolanaAllowlist,
  solanaAllowlistMode,
  type SolanaAllowlistCheck,
  type SolanaAllowlistCluster,
  type SolanaAllowlistResult,
  type SolanaAllowlistStage,
} from './solana-allowlist-mode';

/**
 * #3123 — the allowlist truth table of contract v0 §7.6 (review GRAPH-3):
 * cluster {devnet, mainnet} x five member states x four stages, with the exact
 * result of every cell. The cell values come from §7.1 (config, challenge step
 * 1 and 6, submit steps 8, 9.2 and 9.3), §7.6 and §9.1 (send, T6).
 */

// Public contract vector (§5.4 test key 1) and two derived test keys; none is
// a real wallet.
const W1 = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';
const W2 = 'AK6h7Yc3BxRKzWRz1gMoBs8XWjjceUgon2eY1CRn3grf';
const ME = '64f000000000000000000001';
const OTHER = '64f000000000000000000002';

const OK: SolanaAllowlistResult = { ok: true, bind: null };
const BIND_CONSENT: SolanaAllowlistResult = { ok: true, bind: 'consent' };
const BIND_PINNED: SolanaAllowlistResult = { ok: true, bind: 'pinned' };
const CONFIG_DISABLED: SolanaAllowlistResult = {
  ok: false,
  unavailable_reason: 'disabled',
};
const RAIL_DISABLED: SolanaAllowlistResult = {
  ok: false,
  status: 503,
  code: 'SOLANA_RAIL_UNAVAILABLE',
  unavailable_reason: 'disabled',
};
const IN_USE: SolanaAllowlistResult = {
  ok: false,
  status: 409,
  code: 'SOLANA_RECIPIENT_IN_USE',
};
const NOT_ALLOWED: SolanaAllowlistResult = {
  ok: false,
  status: 409,
  code: 'SOLANA_RECIPIENT_NOT_ALLOWED',
};
const T6: SolanaAllowlistResult = {
  ok: false,
  review_reason: 'allowlist_removed',
};

type MemberState =
  | 'not listed'
  | 'listed and unbound'
  | 'listed and bound to this wallet'
  | 'listed and bound to another wallet'
  | 'wallet bound to another user';

const STAGES: readonly SolanaAllowlistStage[] = [
  'config',
  'challenge',
  'submit',
  'send',
];

/** The entry each cluster's mode stores: `{user_id}` or `{user_id, wallet}`. */
const listedEntry = (cluster: SolanaAllowlistCluster) =>
  cluster === 'mainnet' ? { wallet: W1 } : {};

function checkFor(
  cluster: SolanaAllowlistCluster,
  state: MemberState,
  stage: SolanaAllowlistStage,
): SolanaAllowlistCheck {
  const base = {
    cluster,
    stage,
    userId: ME,
    recipient: stage === 'config' ? null : W1,
  };
  switch (state) {
    case 'not listed':
      return {
        ...base,
        entry: null,
        memberBinding: null,
        recipientBinding: null,
      };
    case 'listed and unbound':
      return {
        ...base,
        entry: listedEntry(cluster),
        memberBinding: null,
        recipientBinding: null,
      };
    case 'listed and bound to this wallet':
      return {
        ...base,
        entry: listedEntry(cluster),
        memberBinding: { user_id: ME, recipient: W1 },
        recipientBinding: { user_id: ME, recipient: W1 },
      };
    case 'listed and bound to another wallet':
      return {
        ...base,
        entry: listedEntry(cluster),
        memberBinding: { user_id: ME, recipient: W2 },
        recipientBinding: null,
      };
    case 'wallet bound to another user':
      return {
        ...base,
        entry: listedEntry(cluster),
        memberBinding: null,
        recipientBinding: { user_id: OTHER, recipient: W1 },
      };
  }
}

/** Expected result per stage, in STAGES order: config, challenge, submit, send. */
const TABLE: Record<
  SolanaAllowlistCluster,
  Record<MemberState, readonly SolanaAllowlistResult[]>
> = {
  devnet: {
    'not listed': [CONFIG_DISABLED, RAIL_DISABLED, RAIL_DISABLED, T6],
    // Any wallet the first time; the first verified submit binds it.
    'listed and unbound': [OK, OK, BIND_CONSENT, T6],
    'listed and bound to this wallet': [OK, OK, OK, OK],
    'listed and bound to another wallet': [OK, NOT_ALLOWED, NOT_ALLOWED, T6],
    'wallet bound to another user': [OK, IN_USE, IN_USE, T6],
  },
  mainnet: {
    'not listed': [CONFIG_DISABLED, RAIL_DISABLED, RAIL_DISABLED, T6],
    // The pin equals the requested wallet; the submit writes a `pinned` binding.
    'listed and unbound': [OK, OK, BIND_PINNED, T6],
    'listed and bound to this wallet': [OK, OK, OK, OK],
    'listed and bound to another wallet': [OK, NOT_ALLOWED, NOT_ALLOWED, T6],
    'wallet bound to another user': [OK, IN_USE, IN_USE, T6],
  },
};

const CELLS = (Object.keys(TABLE) as SolanaAllowlistCluster[]).flatMap(
  (cluster) =>
    (Object.keys(TABLE[cluster]) as MemberState[]).flatMap((state) =>
      STAGES.map(
        (stage, index) =>
          [cluster, state, stage, TABLE[cluster][state][index]] as const,
      ),
    ),
);

describe('Solana allowlist mode (contract v0 §7.6)', () => {
  it('derives the mode from the cluster alone', () => {
    expect(solanaAllowlistMode('devnet')).toBe('user_only');
    expect(solanaAllowlistMode('mainnet')).toBe('pinned');
  });

  it('covers every cell of the truth table: 2 clusters x 5 states x 4 stages', () => {
    expect(CELLS).toHaveLength(40);
  });

  it.each(CELLS)('%s, %s, at %s', (cluster, state, stage, expected) => {
    expect(evaluateSolanaAllowlist(checkFor(cluster, state, stage))).toEqual(
      expected,
    );
  });
});

describe('Solana allowlist mode: the mainnet pin', () => {
  const pinnedTo = (
    stage: SolanaAllowlistStage,
    over: Partial<SolanaAllowlistCheck> = {},
  ): SolanaAllowlistCheck => ({
    cluster: 'mainnet',
    stage,
    userId: ME,
    entry: { wallet: W2 },
    memberBinding: null,
    recipientBinding: null,
    recipient: stage === 'config' ? null : W1,
    ...over,
  });

  it.each([
    ['config', OK],
    ['challenge', NOT_ALLOWED],
    ['submit', NOT_ALLOWED],
    ['send', T6],
  ] as const)(
    'given a recipient other than the pinned wallet > at %s',
    (stage, expected) => {
      expect(evaluateSolanaAllowlist(pinnedTo(stage))).toEqual(expected);
    },
  );

  it('given another wallet that another member holds > then the challenge reports IN_USE first, as §7.1 step 6 orders it', () => {
    expect(
      evaluateSolanaAllowlist(
        pinnedTo('challenge', {
          recipientBinding: { user_id: OTHER, recipient: W1 },
        }),
      ),
    ).toEqual(IN_USE);
  });

  it('given the same > then the submit reports NOT_ALLOWED first, because §7.1 step 9.2 checks the pin before 9.3 touches the binding', () => {
    expect(
      evaluateSolanaAllowlist(
        pinnedTo('submit', {
          recipientBinding: { user_id: OTHER, recipient: W1 },
        }),
      ),
    ).toEqual(NOT_ALLOWED);
  });

  it('given a binding that equals the recipient but not the pin > then submit and send refuse', () => {
    const bound = {
      memberBinding: { user_id: ME, recipient: W1 },
      recipientBinding: { user_id: ME, recipient: W1 },
    };
    expect(evaluateSolanaAllowlist(pinnedTo('submit', bound))).toEqual(
      NOT_ALLOWED,
    );
    expect(evaluateSolanaAllowlist(pinnedTo('send', bound))).toEqual(T6);
  });
});

describe('Solana allowlist mode: case-sensitive base58', () => {
  const swapCase = (value: string) =>
    [...value]
      .map((char) =>
        char === char.toUpperCase() ? char.toLowerCase() : char.toUpperCase(),
      )
      .join('');

  it('given a recipient that differs from the pin only in case > then it is another wallet', () => {
    expect(
      evaluateSolanaAllowlist({
        cluster: 'mainnet',
        stage: 'challenge',
        userId: ME,
        entry: { wallet: W1 },
        memberBinding: null,
        recipientBinding: null,
        recipient: swapCase(W1),
      }),
    ).toEqual(NOT_ALLOWED);
  });

  it('given a recipient that differs from the devnet binding only in case > then it is another wallet', () => {
    expect(
      evaluateSolanaAllowlist({
        cluster: 'devnet',
        stage: 'submit',
        userId: ME,
        entry: {},
        memberBinding: { user_id: ME, recipient: W1 },
        recipientBinding: null,
        recipient: swapCase(W1),
      }),
    ).toEqual(NOT_ALLOWED);
  });

  it('given a pin with a trailing space > then the entry admits nobody (never trimmed)', () => {
    expect(
      evaluateSolanaAllowlist({
        cluster: 'mainnet',
        stage: 'config',
        userId: ME,
        entry: { wallet: `${W1} ` },
        memberBinding: null,
        recipientBinding: null,
        recipient: null,
      }),
    ).toEqual(CONFIG_DISABLED);
  });
});

describe('Solana allowlist mode: an entry in the wrong shape fails closed', () => {
  it.each([
    ['a devnet entry that carries a wallet', 'devnet', { wallet: W1 }],
    ['a mainnet entry without a wallet', 'mainnet', {}],
    ['a mainnet entry with a null wallet', 'mainnet', { wallet: null }],
    [
      'a mainnet entry with a lower-cased pin',
      'mainnet',
      { wallet: W1.toLowerCase() },
    ],
  ] as const)(
    'given %s > then every stage treats the member as not listed',
    (_label, cluster, entry) => {
      const results = STAGES.map((stage) =>
        evaluateSolanaAllowlist({
          cluster,
          stage,
          userId: ME,
          entry,
          memberBinding: { user_id: ME, recipient: W1 },
          recipientBinding: { user_id: ME, recipient: W1 },
          recipient: stage === 'config' ? null : W1,
        }),
      );
      expect(results).toEqual([
        CONFIG_DISABLED,
        RAIL_DISABLED,
        RAIL_DISABLED,
        T6,
      ]);
    },
  );
});

describe('Solana allowlist mode: misuse', () => {
  it.each(['challenge', 'submit', 'send'] as const)(
    'given no recipient at %s > then it throws rather than guessing',
    (stage) => {
      expect(() =>
        evaluateSolanaAllowlist({
          cluster: 'devnet',
          stage,
          userId: ME,
          entry: {},
          memberBinding: null,
          recipientBinding: null,
          recipient: null,
        }),
      ).toThrow(TypeError);
    },
  );
});
