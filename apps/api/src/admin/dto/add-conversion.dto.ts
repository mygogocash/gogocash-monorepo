import { Transform } from 'class-transformer';
import {
  IsInt,
  IsMongoId,
  IsOptional,
  IsPositive,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Manual admin conversion. Field names mirror the Next.js mock this replaces
 * (apps/admin mockApiCore admin/add-conversion), so the web form rewires with
 * no shape change.
 *
 * Deliberately NARROWER than the mock:
 *   - no conversion_status: a manual conversion is always created `pending`.
 *     An `approved` row is immediately withdrawable (checkWithdraw reads
 *     approved conversions as balance) with no second pair of eyes; approval
 *     goes through the existing /admin/update-conversion path afterwards.
 *   - no conversion_id: the server generates identity. A client-supplied id
 *     could collide with a real Involve conversion and overwrite it, because
 *     the conversion_id index is non-unique after the provider-identity
 *     migration.
 */
export class AddConversionAdminDto {
  @IsInt()
  @IsPositive()
  @Transform(({ value }) => (typeof value === 'string' ? Number(value) : value))
  offer_id!: number;

  /** The member's Mongo id — the recipient of the cashback. */
  @IsMongoId()
  user!: string;

  @Min(0)
  @Transform(({ value }) => (typeof value === 'string' ? Number(value) : value))
  sale_amount!: number;

  @Min(0)
  @Transform(({ value }) => (typeof value === 'string' ? Number(value) : value))
  payout!: number;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  currency?: string;

  /**
   * The merchant order id. REQUIRED, and load-bearing for safety: it is the
   * dedup key that stops a manual conversion double-paying a member when
   * Involve later postbacks the same order.
   */
  @IsString()
  @MaxLength(200)
  order_id!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  remark?: string;
}
