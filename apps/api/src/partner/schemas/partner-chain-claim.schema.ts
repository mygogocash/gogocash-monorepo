import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type PartnerChainClaimDocument = HydratedDocument<PartnerChainClaim>;

export const PARTNER_CHAIN_CLAIM_COLLECTION = 'partner_chain_claims';

/**
 * `partner_chain_claims` (#1060 Phase 7) — the per-log dedupe pin for
 * chain-verified partner events.
 *
 * The uniqueness contract is `(chain_id, tx_hash, log_index)`. Two
 * different partners submitting receipts against the same on-chain log
 * MUST NOT both mint rewards from it — the first receipt to land wins,
 * and the DB unique index refuses the second. This is the load-bearing
 * anti-sybil pin for the chain-receipt verification mode.
 *
 * Phase 7 (this collection) is READ-ONLY from the reward pipeline's
 * perspective: the ingest service writes a claim row alongside a
 * chain-verified receipt, but nothing downstream reads from it until
 * Phase 8's outbox writer confirms "this claim is what we intend to
 * credit" before enqueuing.
 *
 * `autoIndex: false` matches the other partner collections; the unique
 * index below is created by `npm run migrate:partner-indexes`.
 */
@Schema({
  timestamps: true,
  collection: PARTNER_CHAIN_CLAIM_COLLECTION,
  autoIndex: false,
})
export class PartnerChainClaim {
  /**
   * Which partner claimed this log. Stored so ops can audit "which of my
   * partners is using this contract" without joining through the receipt
   * collection.
   */
  @Prop({ type: String, required: true, trim: true, lowercase: true })
  partner_key: string;

  /**
   * Numeric EVM chain id (42220 mainnet Celo, 44787 Alfajores). Stored
   * numeric so range/eq queries work; the ingest service casts from the
   * verified receipt, not from the untrusted DTO field.
   */
  @Prop({ type: Number, required: true, min: 0 })
  chain_id: number;

  /**
   * 0x-prefixed lowercase transaction hash. Lowercased on write so a
   * checksummed re-submission cannot bypass the unique index.
   */
  @Prop({ type: String, required: true, lowercase: true, trim: true })
  tx_hash: string;

  /**
   * Zero-based index of the ERC-20 Transfer log within the receipt. Two
   * transfers in one tx (e.g. a swap) yield two distinct log_index values;
   * each is claimable independently by the recipient(s).
   */
  @Prop({ type: Number, required: true, min: 0 })
  log_index: number;

  /**
   * The event_id from the partner's original ingest. Kept for audit only
   * — the (chain_id, tx_hash, log_index) triple is the invariant, and a
   * partner re-submitting the same log under a new event_id will hit the
   * chain-claim unique index long before the receipt unique index fires.
   */
  @Prop({ type: String, required: true, trim: true })
  event_id: string;

  /**
   * Lowercased contract address of the ERC-20 that moved. Recorded so
   * downstream tooling can filter "claims against this token" without
   * re-reading the chain.
   */
  @Prop({ type: String, required: true, lowercase: true, trim: true })
  token_address: string;

  /**
   * Lowercased recipient address as decoded from the Transfer log's
   * `to` field. This is what the ingest service matched against the
   * claimed identity — persisted here so a wash-transfer regression
   * would be visible as `token_address === recipient`.
   */
  @Prop({ type: String, required: true, lowercase: true, trim: true })
  recipient: string;

  /**
   * Amount decoded from the Transfer log in the token's smallest unit
   * (uint256 -> string when the value is large enough to overflow JS
   * safe-integer; we store number if safe, else string). Kept as
   * `String` schema-side so a large-decimal token cannot cause silent
   * precision loss.
   */
  @Prop({ type: String, required: true })
  amount_minor: string;

  /**
   * Number of block confirmations at verification time. Recorded for
   * audit — the ingest service refuses to write a claim until the
   * partner's configured confirmation threshold is met.
   */
  @Prop({ type: Number, required: true, min: 0 })
  confirmations: number;
}

export const PartnerChainClaimSchema =
  SchemaFactory.createForClass(PartnerChainClaim);

// One claim per on-chain log — the money-path anti-sybil pin.
PartnerChainClaimSchema.index(
  { chain_id: 1, tx_hash: 1, log_index: 1 },
  { unique: true, name: 'uniq_partner_chain_claim' },
);

// Ops view: "give me all claims for this partner recently".
PartnerChainClaimSchema.index(
  { partner_key: 1, createdAt: -1 },
  { name: 'partner_chain_claim_partner_recent' },
);
