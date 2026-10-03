import { getAddressFromPublicKey } from '@solana/kit';

import { encodeBase58 } from './solana-base58';
import {
  loadSolanaRailConfig,
  type SolanaRailConfig,
} from './solana-rail-config';
import { solanaSignerFromEnv } from './solana-signer';
import { testKey } from './testing/solana-rail-fakes';

const feePayer = testKey('fee payer');
const claimAuthority = testKey('claim authority');

/** solana-keygen JSON form of a test key (seed ‖ public key). */
function keygenJson(label: string): string {
  const key = testKey(label);
  const seed = key.privateKey
    .export({ format: 'der', type: 'pkcs8' })
    .subarray(-32);
  return JSON.stringify([...seed, ...key.publicKey]);
}

function config(overrides: Partial<SolanaRailConfig> = {}): SolanaRailConfig {
  return {
    ...loadSolanaRailConfig({}),
    cronOwner: true,
    signer: 'present',
    feePayer: feePayer.address,
    claimAuthority: claimAuthority.address,
    ...overrides,
  };
}

const ENV = {
  SOLANA_FEE_PAYER_KEYPAIR: keygenJson('fee payer'),
  SOLANA_CLAIM_AUTHORITY_KEYPAIR: keygenJson('claim authority'),
};

/** #2989 — keys only on the cron owner, only with signer=present (§9). */
describe('solanaSignerFromEnv', () => {
  it('loads both keys as non-extractable key pairs, fee payer first', async () => {
    const signer = await solanaSignerFromEnv(ENV)(config());

    expect(signer).not.toBeNull();
    const addresses = await Promise.all(
      signer!.keyPairs.map((pair) => getAddressFromPublicKey(pair.publicKey)),
    );
    expect(addresses).toEqual([feePayer.address, claimAuthority.address]);
    expect(signer!.keyPairs[0].privateKey.extractable).toBe(false);
  });

  it('uses one key pair when the fee payer is the claim authority', async () => {
    const signer = await solanaSignerFromEnv({
      SOLANA_FEE_PAYER_KEYPAIR: ENV.SOLANA_FEE_PAYER_KEYPAIR,
    })(config({ claimAuthority: feePayer.address }));

    expect(signer?.keyPairs).toHaveLength(1);
  });

  it.each<[string, Partial<SolanaRailConfig>]>([
    ['a process that does not own the crons', { cronOwner: false }],
    ['signer=absent', { signer: 'absent' }],
    ['signer=mismatch', { signer: 'mismatch' }],
  ])('loads nothing for %s', async (_label, overrides) => {
    await expect(
      solanaSignerFromEnv(ENV)(config(overrides)),
    ).resolves.toBeNull();
  });

  it('loads nothing when a keypair does not match its configured key', async () => {
    await expect(
      solanaSignerFromEnv(ENV)(
        config({ feePayer: encodeBase58(new Uint8Array(32).fill(7)) }),
      ),
    ).resolves.toBeNull();
  });
});
