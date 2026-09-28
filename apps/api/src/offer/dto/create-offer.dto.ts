import { ApiProperty } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { MISSION_ORDER_STATUSES } from '../schemas/missing-order.schema';

/**
 * Legacy create-offer body stub. Admin offer writes use UpdateOfferAdminDto /
 * multipart routes instead. Empty class is intentional — under whitelist +
 * forbidNonWhitelisted only `{}` is accepted (#46).
 */
export class CreateOfferDto {}

/**
 * Page-size ceiling for the member's own list bodies (`POST /offer/my-offers`,
 * `POST /offer/missing-order`). Without it one request could read a member's
 * whole history, and `limit: 0` reaches Mongo as "no limit". The customer app
 * sends 10 (both lists) or 20 (support claim picker), so 100 is headroom.
 */
export const CUSTOMER_LIST_MAX_LIMIT = 100;

export class GetMyOfferDto {
  @IsNumber()
  @Min(1)
  @Max(CUSTOMER_LIST_MAX_LIMIT)
  limit: number;

  @IsNumber()
  page: number;
}

export class SaveMissingOrderDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty({ message: 'Brand (offer) is required.' })
  offer_id: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty({ message: 'Order ID is required.' })
  orderId: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty({ message: 'Purchase date is required.' })
  purchaseDate: string;

  @ApiProperty()
  @IsString()
  note: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty({ message: 'Amount is required.' })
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
