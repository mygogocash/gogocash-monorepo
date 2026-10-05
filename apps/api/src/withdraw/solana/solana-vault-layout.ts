import { encodeBase58 } from './solana-base58';

/** Contract §3.2: the Vault account is exactly 324 bytes. */
export const VAULT_ACCOUNT_SIZE = 324;
/** Offset of `claim_authority`, the `getProgramAccounts` memcmp offset (§7.7). */
export const VAULT_CLAIM_AUTHORITY_OFFSET = 172;
/** `account:Vault` discriminator, `d308e82b02987577`. */
const VAULT_DISCRIMINATOR = Buffer.from('d308e82b02987577', 'hex');

export interface VaultRoles {
  readonly mint: string;
  readonly admin: string;
  /** Null when the field is `Pubkey::default()`, which encodes "none". */
  readonly pendingAdmin: string | null;
  readonly guardian: string;
  readonly claimAuthority: string;
}

const pubkeyAt = (data: Uint8Array, offset: number) =>
  data.subarray(offset, offset + 32);

/**
 * The role keys of a Vault account at the §3.2 offsets, or null when the
 * bytes are not a Vault (wrong size or discriminator). Only the fields the
 * key-separation rule of §7.7 needs are decoded.
 */
export function decodeVaultRoles(data: Uint8Array): VaultRoles | null {
  if (data.length !== VAULT_ACCOUNT_SIZE) return null;
  if (!VAULT_DISCRIMINATOR.equals(data.subarray(0, 8))) return null;
  const pending = pubkeyAt(data, 108);
  return {
    mint: encodeBase58(pubkeyAt(data, 12)),
    admin: encodeBase58(pubkeyAt(data, 76)),
    pendingAdmin: pending.every((byte) => byte === 0)
      ? null
      : encodeBase58(pending),
    guardian: encodeBase58(pubkeyAt(data, 140)),
    claimAuthority: encodeBase58(pubkeyAt(data, VAULT_CLAIM_AUTHORITY_OFFSET)),
  };
}
