import { readSolanaAdminRailContext } from './solana-admin-rail-context';

// Public contract vectors (§2.3, §2.4, §5.4); not secrets.
const PROGRAM = 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje';
const MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const KEY = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';

describe('readSolanaAdminRailContext', () => {
  it('given nothing configured > then no cluster and no rail accounts', () => {
    expect(readSolanaAdminRailContext({})).toEqual({
      cluster: null,
      railAddresses: [],
    });
  });

  it.each(['devnet', 'mainnet'] as const)(
    'given SOLANA_CLUSTER=%s > then that cluster',
    (cluster) => {
      expect(
        readSolanaAdminRailContext({ SOLANA_CLUSTER: cluster }).cluster,
      ).toBe(cluster);
    },
  );

  it.each(['Devnet', ' devnet', 'devnet ', 'testnet', 'mainnet-beta', ''])(
    'given SOLANA_CLUSTER=%j > then no cluster (exact keys only, never trimmed)',
    (value) => {
      expect(
        readSolanaAdminRailContext({ SOLANA_CLUSTER: value }).cluster,
      ).toBeNull();
    },
  );

  it('collects the configured rail accounts that are strict base58, in contract order', () => {
    expect(
      readSolanaAdminRailContext({
        SOLANA_CLUSTER: 'devnet',
        SOLANA_PROGRAM_ID: PROGRAM,
        SOLANA_USDC_MINT: MINT,
        SOLANA_CLAIM_AUTHORITY_PUBKEY: KEY.toLowerCase(),
        SOLANA_FEE_PAYER_PUBKEY: KEY,
      }),
    ).toEqual({ cluster: 'devnet', railAddresses: [PROGRAM, MINT, KEY] });
  });
});
