import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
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
  @ApiProperty({ required: true, default: 10 })
  @IsNumber()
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
