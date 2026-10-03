import { createKeyPairFromBytes, getAddressFromPublicKey } from '@solana/kit';

import { decodeKeypair, type SolanaRailConfig } from './solana-rail-config';

/**
 * The sender's signing keys (contract v0 §9, §7.10): the fee payer and the
 * claim authority, loaded ONLY on the cron owner and only when the A1 config
 * already reports `signer=present` (both keypairs decode and match their
 * configured public keys).
 *
 * The raw 64 bytes are turned into non-extractable WebCrypto key pairs and
 * zeroed at once, so the process keeps no copy it could print. Nothing here
 * logs, and no error carries key material.
 */
export interface SolanaSigner {
  readonly feePayer: string;
  readonly claimAuthority: string;
  /** Fee payer first; a single entry when the two keys are the same. */
  readonly keyPairs: readonly CryptoKeyPair[];
}

/** Loads the signer, or null when this process may not or cannot sign. */
export type SolanaSignerSource = (
  config: SolanaRailConfig,
) => Promise<SolanaSigner | null>;

export const SOLANA_SIGNER_SOURCE = 'SOLANA_SIGNER_SOURCE';

async function keyPairFrom(
  raw: string | undefined,
  expected: string,
): Promise<CryptoKeyPair | null> {
  const bytes = raw ? decodeKeypair(raw) : null;
  if (!bytes) return null;
  try {
    const keyPair = await createKeyPairFromBytes(bytes, false);
    return (await getAddressFromPublicKey(keyPair.publicKey)) === expected
      ? keyPair
      : null;
  } catch {
    return null;
  } finally {
    bytes.fill(0);
  }
}

export function solanaSignerFromEnv(
  env: NodeJS.ProcessEnv,
): SolanaSignerSource {
  return async (config) => {
    if (
      !config.cronOwner ||
      config.signer !== 'present' ||
      !config.feePayer ||
      !config.claimAuthority
    ) {
      return null;
    }
    const feePayer = await keyPairFrom(
      env.SOLANA_FEE_PAYER_KEYPAIR,
      config.feePayer,
    );
    if (!feePayer) return null;
    if (config.claimAuthority === config.feePayer) {
      return {
        feePayer: config.feePayer,
        claimAuthority: config.claimAuthority,
        keyPairs: [feePayer],
      };
    }
    const claimAuthority = await keyPairFrom(
      env.SOLANA_CLAIM_AUTHORITY_KEYPAIR,
      config.claimAuthority,
    );
    if (!claimAuthority) return null;
    return {
      feePayer: config.feePayer,
      claimAuthority: config.claimAuthority,
      keyPairs: [feePayer, claimAuthority],
    };
  };
}
