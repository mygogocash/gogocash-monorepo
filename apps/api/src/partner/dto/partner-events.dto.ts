/**
 * DTO for `POST /partner/v1/events` (#1060 Phase 6).
 *
 * The class-validator layer here only asserts the payload SHAPE — the
 * per-event business rules (action known? action enabled? amount forbidden
 * for chain_receipt? replay window? identity resolves?) live in
 * `PartnerIngestService`, because rejecting one bad event must not tank the
 * whole batch. A DTO-level `@ValidateIf` on any of those rules would
 * emit a 400 for the entire request, which is the exact wrong behavior for
 * a batched ingest.
 *
 * A malformed event that fails DTO validation (missing required field,
 * wrong type) is caught later by the service and gets `outcome=rejected`
 * with `rejection_code=INVALID_PAYLOAD` — the batch still returns 200 with
 * per-event outcomes, matching the contract that "one malformed event does
 * not reject the whole batch".
 */
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * A single event in the batch. Deliberately loose — see the file-level
 * comment above. The service does the real work.
 */
export class PartnerEventInputDto {
  /**
   * Partner-issued idempotency key. A repeated `event_id` from the same
   * partner returns `outcome=duplicate` without re-processing.
   */
  @IsString()
  @MaxLength(200)
  event_id!: string;

  /**
   * Which action the partner is claiming this event fulfils. Must map to an
   * entry in the partner's registered `actions[]`; unknown/disabled keys
   * are rejected per-event.
   */
  @IsString()
  @MaxLength(120)
  action_key!: string;

  /**
   * Partner-side event timestamp. ISO-8601 string; the service parses it
   * against the partner's `replay_window_hours`.
   */
  @IsString()
  @MaxLength(64)
  occurred_at!: string;

  /**
   * Provider-specific identity string (e.g. wallet address for MiniPay,
   * partner-issued user id, or phone hash — whichever the partner's
   * `identity.primary` is). Optional at the DTO level so a partner using
   * `wallet_address` identity can send `wallet` instead; the service picks
   * the right one based on the partner config.
   */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  external_user_id?: string;

  /**
   * Convenience alias for `external_user_id` when the partner's identity
   * model is `wallet_address`. Exactly one of `external_user_id` or `wallet`
   * MUST be present; the service rejects the event if neither is.
   */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  wallet?: string;

  /**
   * Amount in minor units for `amount_minor` actions. FORBIDDEN for
   * `chain_receipt` actions: the on-chain receipt is the source of truth
   * and the DTO cannot let a partner-attested amount override it. The
   * service enforces the "amount + chain_receipt → rejected" rule per-event
   * (returning `AMOUNT_FORBIDDEN_FOR_CHAIN_RECEIPT`).
   */
  @IsOptional()
  @IsNumber()
  @Min(0)
  amount?: number;

  /**
   * On-chain provenance for `chain_receipt` actions. Ignored for other
   * verification modes (stored on the receipt for audit, but the ingest
   * decision does not read them).
   */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  tx_hash?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  log_index?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  chain_id?: number;
}

/**
 * Batch body. `events` cap here is a hard DTO-level ceiling — the
 * per-partner `ingest_limits.max_batch` (looked up by the service) can
 * only be tighter. This keeps a misconfigured partner from being able to
 * post a 100 000-item batch and force the API to process it just because
 * their per-partner cap is set high.
 */
export class PartnerEventsBatchDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => PartnerEventInputDto)
  events!: PartnerEventInputDto[];
}
