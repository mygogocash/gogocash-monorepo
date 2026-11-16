/**
 * Abstract seam for verifying an on-chain `chain_receipt` partner action
 * against a Celo (or other EVM) receipt.
 *
 * Phase 6 (`PartnerIngestService`) injects this OPTIONALLY: if no verifier
 * is bound, `chain_receipt` events are accepted on presence of
 * `(tx_hash, log_index, chain_id)` alone — the receipt table records the
 * provenance but no on-chain check happens. Phase 7 provides the concrete
 * `EvmChainReceiptVerifier` implementation and wires it into the module,
 * at which point the presence check tightens into a real chain verification.
 *
 * The abstract split lets Phase 6 tests exercise the ingest path without
 * spinning up an RPC provider, and lets the concrete verifier be swapped
 * (e.g. for a mock in E2E) without touching the ingest service.
 *
 * Contract: `verify()` MUST NEVER throw for expected verification failures
 * (unknown token, wash trade, low confirmations, RPC unreachable). All of
 * those must round-trip as `{ ok: false, reason }` so the ingest service
 * can turn them into a per-event rejection outcome. A thrown 5xx would
 * collapse a batch of otherwise-valid events into a failure — the
 * partner-facing contract forbids that.
 */

/**
 * Reasons a chain-receipt event was rejected during verification. Kept as a
 * closed union so the ingest service can map them 1:1 to partner-facing
 * rejection codes without an escape hatch.
 */
export type CeloVerifierRejection =
  | 'CHAIN_ID_MISMATCH'
  | 'RECEIPT_NOT_FOUND'
  | 'RECEIPT_FAILED'
  | 'CONFIRMATIONS_INSUFFICIENT'
  | 'TRANSFER_LOG_MISSING'
  | 'TOKEN_NOT_ALLOWLISTED'
  | 'WASH_TRANSFER'
  | 'AMOUNT_BELOW_MINIMUM'
  | 'RPC_UNAVAILABLE';

export interface CeloActionVerifierInput {
  /** Partner key requesting verification (for logging + metrics). */
  partner_key: string;
  /**
   * The partner's own event id from the ingest call. The verifier writes it
   * on the claim row for audit. It is required because the claim schema
   * refuses an empty event id.
   */
  event_id: string;
  /** Action key that triggered verification — used to select min amounts etc. */
  action_key: string;
  /** Chain the partner claims the tx is on. Must match the receipt. */
  chain_id: number;
  tx_hash: string;
  log_index: number;
  /**
   * The recipient the partner claims — canonicalised (lowercased for wallet
   * addresses). This is what the verifier matches against the `to` field of
   * the ERC-20 Transfer log; a wash transfer (from === to) is rejected.
   */
  claimed_recipient: string;
  /**
   * Per-partner chain config from the registry. `null` allowlist is
   * fail-closed → treat as "no tokens allowed" and reject every event, so
   * a mis-provisioned partner never mints from an arbitrary token contract.
   */
  chain_config: {
    chain_id: number;
    confirmations: number;
    token_allowlist: string[];
  };
}

export interface CeloActionVerifierAcceptedResult {
  ok: true;
  /** Verified amount in minor units, taken from the ERC-20 Transfer log. */
  amount_minor: number;
  /** Lowercased contract address of the token that moved. */
  token_address: string;
  /** Lowercased recipient address from the ERC-20 Transfer log. */
  recipient: string;
  /** Number of block confirmations at check time. */
  confirmations: number;
}

export interface CeloActionVerifierRejectedResult {
  ok: false;
  reason: CeloVerifierRejection;
  detail?: string;
}

export type CeloActionVerifierResult =
  CeloActionVerifierAcceptedResult | CeloActionVerifierRejectedResult;

/**
 * DI token for the verifier. The service is optional in Phase 6 (nothing
 * concrete registered), so `@Optional() @Inject(CELO_ACTION_VERIFIER)` on
 * the ingest constructor stays valid whether Phase 7 has landed or not.
 */
export const CELO_ACTION_VERIFIER = Symbol.for('CELO_ACTION_VERIFIER');

export interface CeloActionVerifier {
  verify(input: CeloActionVerifierInput): Promise<CeloActionVerifierResult>;
}
