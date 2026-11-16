import type { PartnerChainClaim } from './schemas/partner-chain-claim.schema';

/**
 * The chain-claim pin's port of the data-access layer (Neon move, S1.5,
 * #6395). `EvmChainReceiptVerifier` writes `partner_chain_claims` only through
 * it; `MongoPartnerChainClaimAdapter` is the MongoDB side, and every adapter
 * runs the shared contract in `partner-chain-claim.port.contract.ts`.
 *
 * The store keeps one claim per `(chain_id, tx_hash, log_index)`: the first
 * writer wins, whichever partner it is.
 */
export type PartnerChainClaimRow = Pick<
  PartnerChainClaim,
  | 'partner_key'
  | 'chain_id'
  | 'tx_hash'
  | 'log_index'
  | 'event_id'
  | 'token_address'
  | 'recipient'
  | 'amount_minor'
  | 'confirmations'
>;

export abstract class PartnerChainClaimPort {
  /**
   * Adds one claim. A claim for the same chain, transaction and log already
   * stored is `'duplicate'` and changes nothing; any other failure throws.
   */
  abstract insert(row: PartnerChainClaimRow): Promise<'inserted' | 'duplicate'>;
}
