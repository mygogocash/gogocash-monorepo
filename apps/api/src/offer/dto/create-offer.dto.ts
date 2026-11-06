import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { MISSING_ORDER_CLAIM_TEXT_CAPS as CLAIM_CAPS } from '../missing-order-claim-fields';
import { MISSION_ORDER_STATUSES } from '../schemas/missing-order.schema';

/**
 * Legacy create-offer body stub. Admin offer writes use UpdateOfferAdminDto /
 * multipart routes instead. Empty class is intentional — under whitelist +
 * forbidNonWhitelisted only `{}` is accepted (#46).
 */
export class CreateOfferDto {}

/**
 * Page-size ceiling for the member's claim list body
 * (`POST /offer/missing-order`). Without it one request could read a member's
 * whole claim history, and `limit: 0` reaches Mongo as "no limit". The
 * customer app sends 10 (claim history) or 20 (support claim picker), so 100
 * is headroom. `POST /offer/my-offers` keeps its own, tighter cap of 50
 * (GetMyOfferDto).
 */
export const CUSTOMER_LIST_MAX_LIMIT = 100;

export class GetMyOfferDto {
  // Bounded: `limit: 0` reached MongoDB as "no limit".
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number;
}

export class SaveMissingOrderDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty({ message: 'Brand (offer) is required.' })
  offer_id: string;

  /**
   * #5497: orderId, purchaseDate, amount and note are read by
   * readMissingOrderClaimFields (missing-order-claim-fields.ts). Review H1:
   * each is capped here with the reader's own caps and words, so a 1 MiB
   * multipart field is refused before the service reads it.
   */
  @ApiProperty({ maxLength: CLAIM_CAPS.orderId.maxLength })
  @IsString()
  @IsNotEmpty({ message: 'Order ID is required.' })
  @MaxLength(CLAIM_CAPS.orderId.maxLength, {
    message: CLAIM_CAPS.orderId.message,
  })
  orderId: string;

  @ApiProperty({
    description:
      'The purchase day as DD-MM-YYYY (what the apps send) or YYYY-MM-DD, or an ISO date-time with a zone.',
    example: '30-10-2026',
    maxLength: CLAIM_CAPS.purchaseDate.maxLength,
  })
  @IsString()
  @IsNotEmpty({ message: 'Purchase date is required.' })
  @MaxLength(CLAIM_CAPS.purchaseDate.maxLength, {
    message: CLAIM_CAPS.purchaseDate.message,
  })
  purchaseDate: string;

  /** #5497 review round 2 L3: capped like the other claim text fields. */
  @ApiProperty({ maxLength: CLAIM_CAPS.note.maxLength })
  @IsString()
  @MaxLength(CLAIM_CAPS.note.maxLength, { message: CLAIM_CAPS.note.message })
  note: string;

  @ApiProperty({
    description:
      'The amount in baht as the member typed it: digits, "," before each group of three digits, and "." before at most 2 decimals (the shape the app shows on its check sheet). A currency mark or word, a space inside the number, "." between thousands or "," as the decimal point is refused.',
    example: '1,250.50',
    maxLength: CLAIM_CAPS.amount.maxLength,
  })
  @IsString()
  @IsNotEmpty({ message: 'Amount is required.' })
  @MaxLength(CLAIM_CAPS.amount.maxLength, {
    message: CLAIM_CAPS.amount.message,
  })
  amount: string;
}

export class GetMissingOrderDto {
  @ApiProperty({
    required: true,
    default: 10,
    minimum: 1,
    maximum: CUSTOMER_LIST_MAX_LIMIT,
  })
  @IsNumber()
  @Min(1)
  @Max(CUSTOMER_LIST_MAX_LIMIT)
  limit: number;

  @ApiProperty({ required: true, default: 1 })
  @IsNumber()
  page: number;

  @ApiProperty({ required: false, default: '' })
  @IsOptional()
  @IsString()
  search?: string;

  /*
   * Claim-list filters (founder call 2026-08-14). Typed as strings here and VALIDATED in
   * the service against the canonical status list and real date parsing — the DTO only
   * guarantees the shape, not that the values are meaningful.
   */
  @ApiProperty({ required: false, enum: MISSION_ORDER_STATUSES })
  @IsOptional()
  @IsString()
  status?: string;

  /** ISO date. Claims with a purchase date before this are excluded. */
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  dateFrom?: string;

  /** ISO date. Claims with a purchase date after this are excluded. */
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  dateTo?: string;
}
