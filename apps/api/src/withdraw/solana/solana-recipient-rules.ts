import { decodeStrictBase58 } from './solana-base58';
import {
  solanaAllowlistMode,
  type SolanaAllowlistCluster,
} from './solana-allowlist-mode';

/**
 * #3123 — the offline half of the §7.1 challenge step 6 recipient rules
 * (contract v0): a member wallet is never one of the 8 small-order Ed25519
 * encodings (§4.7) and never a program or an account of the rail itself. The
 * online half (the account is absent or System-owned, the ATA state) needs an
 * RPC read and stays with the challenge.
 */

/** §4.7 step 2, as hex. Byte comparison only. */
const SMALL_ORDER_ENCODINGS_HEX: ReadonlySet<string> = new Set([
  '0100000000000000000000000000000000000000000000000000000000000000',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0000000000000000000000000000000000000000000000000000000000000080',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa',
]);

/** System, classic SPL Token and Associated Token programs (§2.2). */
const PROGRAMS_REFUSED_AS_RECIPIENT: ReadonlySet<string> = new Set([
  '11111111111111111111111111111111',
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
]);

/**
 * True when `recipient` is a strict-base58 32-byte key that §7.1 step 6 still
 * refuses offline: a small-order encoding, the System, Token or Associated
 * Token program, or one of `railAddresses` (the program id, vault, vault token
 * account, mint, claim authority and fee payer of the running rail). Exact,
 * case-sensitive comparison.
 */
export function isRefusedSolanaRecipient(
  recipient: string,
  railAddresses: readonly string[],
): boolean {
  const bytes = decodeStrictBase58(recipient, 32);
  if (!bytes) return true;
  if (SMALL_ORDER_ENCODINGS_HEX.has(Buffer.from(bytes).toString('hex'))) {
    return true;
  }
  return (
    PROGRAMS_REFUSED_AS_RECIPIENT.has(recipient) ||
    railAddresses.includes(recipient)
  );
}

/**
 * The §7.3 `POST allowlist` wallet rule for the cluster's mode: required and
 * valid on mainnet (pinned), absent on devnet (user-only). On devnet only an
 * omitted field counts as absent: an explicit `null` is a present value and
 * is refused, like any other.
 */
export function isAllowlistWalletAcceptable(
  cluster: SolanaAllowlistCluster,
  wallet: unknown,
  railAddresses: readonly string[],
): boolean {
  if (solanaAllowlistMode(cluster) === 'user_only') return wallet === undefined;
  return (
    typeof wallet === 'string' &&
    !isRefusedSolanaRecipient(wallet, railAddresses)
  );
}
