import { encodeBase58 } from './solana-base58';
import { ed25519PublicKeyFromSeed } from './solana-keys';
import {
  isSolanaWithdrawEnabled,
  isSolanaWithdrawReconcilerEnabled,
  isSolanaWithdrawRequestsEnabled,
  isSolanaWithdrawSenderEnabled,
  loadSolanaRailConfig,
  SOLANA_RAIL_CONFIG_NAMES,
} from './solana-rail-config';

const RPC_URL = 'https://rpc.example.invalid/key-abc123';

/** A deterministic keypair (seed ‖ public key) and its base58 public key. */
function keypair(fill: number) {
  const seed = Buffer.alloc(32, fill);
  const publicKey = Buffer.from(ed25519PublicKeyFromSeed(seed));
  return {
    pubkey: encodeBase58(publicKey),
    json: JSON.stringify([...seed, ...publicKey]),
    base58: encodeBase58(Buffer.concat([seed, publicKey])),
    bytes: Buffer.concat([seed, publicKey]),
  };
}

const CLAIM = keypair(1);
const FEE_PAYER = keypair(2);
const UPGRADE = keypair(3);

/** A complete devnet configuration for a preview web service. */
function completeEnv(
  overrides: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  return {
    RAILWAY_ENVIRONMENT_NAME: 'preview',
    CRON_ENABLED: 'false',
    SOLANA_WITHDRAW_ENABLED: 'true',
    SOLANA_CLUSTER: 'devnet',
    SOLANA_PROGRAM_ID: 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje',
    SOLANA_USDC_MINT: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
    SOLANA_CLAIM_AUTHORITY_PUBKEY: CLAIM.pubkey,
    SOLANA_FEE_PAYER_PUBKEY: FEE_PAYER.pubkey,
    SOLANA_SIWS_DOMAIN: 'app-staging.gogocash.co',
    SOLANA_SIWS_URI: 'https://app-staging.gogocash.co',
    SOLANA_PROGRAM_UPGRADE_AUTHORITY: UPGRADE.pubkey,
    SOLANA_PROGRAM_DEPLOY_SLOT: '412345678',
    SOLANA_RPC_URL: RPC_URL,
    SOLANA_RPC_PROVIDER_LABEL: 'helius-devnet',
    SOLANA_WITHDRAW_FEE_FLOOR_MINOR: '500',
    SOLANA_WITHDRAW_ATA_FEE_MINOR: '700',
    SOLANA_WITHDRAW_VAULT_LOW_ATOMIC: '10000000',
    SOLANA_WITHDRAW_FEE_PAYER_MIN_LAMPORTS: '50000000',
    ...overrides,
  };
}

describe('Solana brakes (contract §7.5 idioms)', () => {
  it('SOLANA_WITHDRAW_ENABLED is opt-in: only the literal true enables', () => {
    expect(isSolanaWithdrawEnabled({ SOLANA_WITHDRAW_ENABLED: 'true' })).toBe(
      true,
    );
    for (const raw of [undefined, '', 'TRUE', 'True', ' true', '1', 'yes']) {
      expect(isSolanaWithdrawEnabled({ SOLANA_WITHDRAW_ENABLED: raw })).toBe(
        false,
      );
    }
  });

  it.each([
    ['SOLANA_WITHDRAW_REQUESTS_ENABLED', isSolanaWithdrawRequestsEnabled],
    ['SOLANA_WITHDRAW_SENDER_ENABLED', isSolanaWithdrawSenderEnabled],
  ] as const)(
    '%s is opt-out under the master: only false disables, and the master wins',
    (name, gate) => {
      const on = { SOLANA_WITHDRAW_ENABLED: 'true' };
      expect(gate({ ...on, [name]: 'false' })).toBe(false);
      for (const raw of [undefined, '', 'FALSE', '0', ' false', 'off']) {
        expect(gate({ ...on, [name]: raw })).toBe(true);
      }
      expect(gate({ [name]: 'true' })).toBe(false);
    },
  );

  it('SOLANA_WITHDRAW_RECONCILER_ENABLED is opt-out and independent of the master (observation keeps running)', () => {
    expect(isSolanaWithdrawReconcilerEnabled({})).toBe(true);
    expect(
      isSolanaWithdrawReconcilerEnabled({ SOLANA_WITHDRAW_ENABLED: 'false' }),
    ).toBe(true);
    expect(
      isSolanaWithdrawReconcilerEnabled({
        SOLANA_WITHDRAW_RECONCILER_ENABLED: 'false',
      }),
    ).toBe(false);
    expect(
      isSolanaWithdrawReconcilerEnabled({
        SOLANA_WITHDRAW_RECONCILER_ENABLED: 'FALSE',
      }),
    ).toBe(true);
  });
});

describe('loadSolanaRailConfig', () => {
  it('given no SOLANA_* env > then the rail is off, nothing throws, and every required name is listed', () => {
    const config = loadSolanaRailConfig({});

    expect(config.brakes).toEqual({
      enabled: false,
      requests: true,
      sender: true,
      reconciler: true,
    });
    expect(config.cluster).toBeNull();
    expect(config.signer).toBe('absent');
    expect(config.incomplete).toEqual([
      'SOLANA_CLUSTER',
      'SOLANA_PROGRAM_ID',
      'SOLANA_USDC_MINT',
      'SOLANA_CLAIM_AUTHORITY_PUBKEY',
      'SOLANA_FEE_PAYER_PUBKEY',
      'SOLANA_SIWS_DOMAIN',
      'SOLANA_SIWS_URI',
      'SOLANA_PROGRAM_UPGRADE_AUTHORITY',
      'SOLANA_PROGRAM_DEPLOY_SLOT',
      'SOLANA_RPC_URL',
      'SOLANA_RPC_PROVIDER_LABEL',
      'SOLANA_WITHDRAW_FEE_FLOOR_MINOR',
      'SOLANA_WITHDRAW_ATA_FEE_MINOR',
      'SOLANA_WITHDRAW_VAULT_LOW_ATOMIC',
      'SOLANA_WITHDRAW_FEE_PAYER_MIN_LAMPORTS',
    ]);
  });

  it('given a complete devnet config > then it is complete, typed, with defaults and a derived vault', () => {
    const config = loadSolanaRailConfig(completeEnv());

    expect(config.incomplete).toEqual([]);
    expect(config.cluster).toBe('devnet');
    expect(config.vault).toBe('4CyfLznBBXqSvKhsLTXgRiqHX5NoxeAe7eaMjfKVsWNG');
    expect(config.deploySlot).toBe(412345678n);
    expect(config.minPayoutAtomic).toBe(1000000n);
    expect(config.maxPayoutAtomic).toBe(5000000n);
    expect(config.maxClaimsPerDay).toBe(3);
    expect(config.maxAtomicPerDay).toBe(20000000n);
    expect(config.feeFloorMinor).toBe(500n);
    expect(config.ataFeeMinor).toBe(700n);
    expect(config.fxSpreadBps).toBe(0);
    expect(config.fxMaxAgeSeconds).toBe(93600);
    expect(config.fxMinE8).toBe(2500000000n);
    expect(config.fxMaxE8).toBe(4500000000n);
    expect(config.priorityFeeCapMicrolamports).toBe(100000n);
    expect(config.vaultLowAtomic).toBe(10000000n);
    expect(config.feePayerMinLamports).toBe(50000000n);
  });

  it('never keeps the RPC URL, and holds money as bigint so the object cannot be JSON-logged by accident', () => {
    const config = loadSolanaRailConfig(completeEnv());
    expect(Object.values(config)).not.toContain(RPC_URL);
    expect(() => JSON.stringify(config)).toThrow(TypeError);
  });

  it('treats a blank value as unset: the default applies, a required name is missing', () => {
    const config = loadSolanaRailConfig(
      completeEnv({
        SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC: '',
        SOLANA_RPC_PROVIDER_LABEL: '',
      }),
    );
    expect(config.maxPayoutAtomic).toBe(5000000n);
    expect(config.incomplete).toEqual(['SOLANA_RPC_PROVIDER_LABEL']);
  });

  it.each([
    ['SOLANA_CLUSTER', 'Devnet'],
    ['SOLANA_CLUSTER', 'testnet'],
    ['SOLANA_CLUSTER', ' devnet'],
    // Base58 is case-sensitive and never trimmed.
    ['SOLANA_CLAIM_AUTHORITY_PUBKEY', CLAIM.pubkey.toLowerCase()],
    ['SOLANA_CLAIM_AUTHORITY_PUBKEY', ` ${CLAIM.pubkey}`],
    ['SOLANA_FEE_PAYER_PUBKEY', `1${FEE_PAYER.pubkey}`],
    ['SOLANA_PROGRAM_UPGRADE_AUTHORITY', '1'.repeat(31)],
    ['SOLANA_USDC_MINT', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'],
    ['SOLANA_PROGRAM_ID', UPGRADE.pubkey],
    ['SOLANA_PROGRAM_DEPLOY_SLOT', '-1'],
    ['SOLANA_PROGRAM_DEPLOY_SLOT', '1e9'],
    ['SOLANA_PROGRAM_DEPLOY_SLOT', '18446744073709551616'],
    ['SOLANA_SIWS_DOMAIN', 'app.gogocash.co'],
    ['SOLANA_SIWS_URI', 'https://app-staging.gogocash.co/'],
    ['SOLANA_RPC_URL', 'http://rpc.example.invalid'],
    ['SOLANA_RPC_URL', 'not a url'],
    ['SOLANA_RPC_PROVIDER_LABEL', 'has space'],
    ['SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC', '0'],
    ['SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC', '01000000'],
    ['SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC', '5000000.0'],
    ['SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC', '+5000000'],
    ['SOLANA_WITHDRAW_MAX_CLAIMS_PER_DAY', '0'],
    ['SOLANA_WITHDRAW_MAX_CLAIMS_PER_DAY', '2.5'],
    ['SOLANA_WITHDRAW_MAX_ATOMIC_PER_DAY', '0'],
    ['SOLANA_WITHDRAW_FEE_FLOOR_MINOR', '5.00'],
    ['SOLANA_WITHDRAW_ATA_FEE_MINOR', '-700'],
    ['SOLANA_WITHDRAW_FX_SPREAD_BPS', '10001'],
    ['SOLANA_WITHDRAW_FX_MAX_AGE_SECONDS', '0'],
    ['SOLANA_WITHDRAW_FX_MAX_E8', 'abc'],
    ['SOLANA_WITHDRAW_PRIORITY_FEE_CAP_MICROLAMPORTS', '1_000'],
    ['SOLANA_WITHDRAW_VAULT_LOW_ATOMIC', ' 10'],
    ['SOLANA_WITHDRAW_FEE_PAYER_MIN_LAMPORTS', '0x10'],
  ])('given %s = %j > then it is named as incomplete', (name, value) => {
    const { incomplete } = loadSolanaRailConfig(completeEnv({ [name]: value }));
    expect(incomplete).toEqual([name]);
  });

  it.each([
    [
      { SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC: '999999' },
      [
        'SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC',
        'SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC',
      ],
    ],
    [
      { SOLANA_WITHDRAW_FX_MIN_E8: '4600000000' },
      ['SOLANA_WITHDRAW_FX_MIN_E8', 'SOLANA_WITHDRAW_FX_MAX_E8'],
    ],
  ])(
    'given a lower bound above its upper bound (%j) > then both names are incomplete',
    (overrides, expected) => {
      expect(loadSolanaRailConfig(completeEnv(overrides)).incomplete).toEqual(
        expected,
      );
    },
  );

  it('given a mainnet cluster > then SOLANA_PROGRAM_ID is incomplete, because v0 assigns no mainnet id', () => {
    const config = loadSolanaRailConfig(
      completeEnv({
        RAILWAY_ENVIRONMENT_NAME: 'production',
        SOLANA_CLUSTER: 'mainnet',
        SOLANA_USDC_MINT: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        SOLANA_SIWS_DOMAIN: 'app.gogocash.co',
        SOLANA_SIWS_URI: 'https://app.gogocash.co',
      }),
    );
    expect(config.incomplete).toEqual(['SOLANA_PROGRAM_ID']);
  });

  /**
   * P1 step 3: the SIWS row follows the environment platform-identity
   * resolves, so a non-Railway production host pins the production row, and a
   * DEPLOY_ENV that disagrees with Railway's never selects the production row.
   */
  describe('SIWS pins through platform-identity', () => {
    const MAINNET_PRODUCTION_ROW = {
      SOLANA_CLUSTER: 'mainnet',
      SOLANA_USDC_MINT: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      SOLANA_SIWS_DOMAIN: 'app.gogocash.co',
      SOLANA_SIWS_URI: 'https://app.gogocash.co',
    };

    it('given DEPLOY_ENV=production and no Railway name > then the production SIWS row is the expected one', () => {
      const config = loadSolanaRailConfig(
        completeEnv({
          ...MAINNET_PRODUCTION_ROW,
          RAILWAY_ENVIRONMENT_NAME: undefined,
          DEPLOY_ENV: 'production',
        }),
      );
      expect(config.incomplete).toEqual(['SOLANA_PROGRAM_ID']);
    });

    it('given DEPLOY_ENV disagreeing with a production Railway name > then the production row is not selected', () => {
      const config = loadSolanaRailConfig(
        completeEnv({
          ...MAINNET_PRODUCTION_ROW,
          RAILWAY_ENVIRONMENT_NAME: 'production',
          DEPLOY_ENV: 'preview',
        }),
      );
      expect(config.incomplete).toEqual(
        expect.arrayContaining(['SOLANA_SIWS_DOMAIN', 'SOLANA_SIWS_URI']),
      );
    });
  });

  it('names reasons only, never a configured value', () => {
    const env = completeEnv({
      SOLANA_CLAIM_AUTHORITY_PUBKEY: CLAIM.pubkey.toLowerCase(),
      SOLANA_RPC_URL: 'http://secret-host.invalid/token',
    });
    const text = loadSolanaRailConfig(env).incomplete.join(' ');
    for (const value of Object.values(env)) {
      if (value && !value.startsWith('SOLANA_') && value.length > 5) {
        expect(text).not.toContain(value);
      }
    }
  });

  it('exports every §7.10 name, so the env templates can be checked against it', () => {
    expect(SOLANA_RAIL_CONFIG_NAMES).toHaveLength(32);
    expect(new Set(SOLANA_RAIL_CONFIG_NAMES).size).toBe(32);
  });
});

describe('loadSolanaRailConfig > signer', () => {
  const ownerEnv = (overrides: Record<string, string | undefined> = {}) =>
    completeEnv({
      CRON_ENABLED: 'true',
      SOLANA_CLAIM_AUTHORITY_KEYPAIR: CLAIM.json,
      SOLANA_FEE_PAYER_KEYPAIR: FEE_PAYER.json,
      ...overrides,
    });

  it('given the web service (CRON_ENABLED=false) > then keypairs are never read and the signer is absent', () => {
    const env = completeEnv({ CRON_ENABLED: 'false' });
    const reads: string[] = [];
    for (const name of [
      'SOLANA_CLAIM_AUTHORITY_KEYPAIR',
      'SOLANA_FEE_PAYER_KEYPAIR',
    ]) {
      Object.defineProperty(env, name, {
        enumerable: true,
        get: () => {
          reads.push(name);
          return CLAIM.json;
        },
      });
    }

    const config = loadSolanaRailConfig(env);

    expect(reads).toEqual([]);
    expect(config.cronOwner).toBe(false);
    expect(config.signer).toBe('absent');
    expect(config.incomplete).toEqual([]);
  });

  it('given the cron owner with both keypairs matching > then the signer is present', () => {
    const config = loadSolanaRailConfig(ownerEnv());
    expect(config.cronOwner).toBe(true);
    expect(config.signer).toBe('present');
    expect(config.incomplete).toEqual([]);
  });

  it('given CRON_ENABLED unset > then this process owns the crons, as legacy-cron-gate decides', () => {
    expect(
      loadSolanaRailConfig(ownerEnv({ CRON_ENABLED: undefined })).signer,
    ).toBe('present');
  });

  it('accepts the base58 64-byte form as well as the solana-keygen JSON array', () => {
    expect(
      loadSolanaRailConfig(
        ownerEnv({ SOLANA_CLAIM_AUTHORITY_KEYPAIR: CLAIM.base58 }),
      ).signer,
    ).toBe('present');
  });

  it('given the fee payer is the claim authority > then one key may serve both (§3.3.2)', () => {
    const config = loadSolanaRailConfig(
      ownerEnv({
        SOLANA_FEE_PAYER_PUBKEY: CLAIM.pubkey,
        SOLANA_FEE_PAYER_KEYPAIR: CLAIM.json,
      }),
    );
    expect(config.signer).toBe('present');
  });

  it('given no keypair on the cron owner > then the signer is absent', () => {
    const config = loadSolanaRailConfig(
      ownerEnv({
        SOLANA_CLAIM_AUTHORITY_KEYPAIR: undefined,
        SOLANA_FEE_PAYER_KEYPAIR: '',
      }),
    );
    expect(config.signer).toBe('absent');
    expect(config.incomplete).toEqual([]);
  });

  it('given only one keypair > then the signer is absent, not present', () => {
    expect(
      loadSolanaRailConfig(ownerEnv({ SOLANA_FEE_PAYER_KEYPAIR: undefined }))
        .signer,
    ).toBe('absent');
  });

  it('given a keypair for a different key than the configured pubkey > then mismatch, named', () => {
    const config = loadSolanaRailConfig(
      ownerEnv({ SOLANA_CLAIM_AUTHORITY_KEYPAIR: UPGRADE.json }),
    );
    expect(config.signer).toBe('mismatch');
    expect(config.incomplete).toEqual(['SOLANA_CLAIM_AUTHORITY_KEYPAIR']);
  });

  it('given a keypair whose last 32 bytes are not its own public key > then mismatch', () => {
    const tampered = Buffer.concat([
      CLAIM.bytes.subarray(0, 32),
      FEE_PAYER.bytes.subarray(32),
    ]);
    const config = loadSolanaRailConfig(
      ownerEnv({
        SOLANA_FEE_PAYER_KEYPAIR: JSON.stringify([...tampered]),
      }),
    );
    expect(config.signer).toBe('mismatch');
    expect(config.incomplete).toEqual(['SOLANA_FEE_PAYER_KEYPAIR']);
  });

  it.each([
    ['63 bytes', JSON.stringify([...CLAIM.bytes.subarray(0, 63)])],
    ['a byte above 255', JSON.stringify([...CLAIM.bytes.subarray(0, 63), 256])],
    ['not JSON', '[1,2,'],
    ['a 32-byte base58 key', CLAIM.pubkey],
    ['padding', ` ${CLAIM.json}`],
  ])('given a malformed keypair (%s) > then mismatch, named', (_label, raw) => {
    const config = loadSolanaRailConfig(
      ownerEnv({ SOLANA_CLAIM_AUTHORITY_KEYPAIR: raw }),
    );
    expect(config.signer).toBe('mismatch');
    expect(config.incomplete).toEqual(['SOLANA_CLAIM_AUTHORITY_KEYPAIR']);
  });

  it('given a keypair but no configured pubkey > then mismatch, and both names are listed', () => {
    const config = loadSolanaRailConfig(
      ownerEnv({ SOLANA_CLAIM_AUTHORITY_PUBKEY: undefined }),
    );
    expect(config.signer).toBe('mismatch');
    expect(config.incomplete).toEqual([
      'SOLANA_CLAIM_AUTHORITY_PUBKEY',
      'SOLANA_CLAIM_AUTHORITY_KEYPAIR',
    ]);
  });
});
