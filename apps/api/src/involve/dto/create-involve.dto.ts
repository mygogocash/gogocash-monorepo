// src/offers/dto/offer.dto.ts
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

class Commission {
  // If you need dynamic keys, do not use decorators on them
  [key: string]: string;
}

class SpecialCommission {}

export class OfferDto {
  @IsInt()
  offer_id: number;

  @IsInt()
  merchant_id: number;

  @IsString()
  offer_name: string;

  @IsString()
  description: string;

  @IsString()
  preview_url: string;

  @IsInt()
  is_require_approval: number;

  @IsString()
  currency: string;

  @IsString()
  logo: string;

  @IsString()
  lookup_value: string;

  @IsInt()
  validation_terms: number;

  @IsInt()
  payment_terms: number;

  @IsString()
  datetime_updated: string;

  @IsString()
  datetime_created: string;

  @IsBoolean()
  marketplace_store_offer: boolean;

  @IsString()
  categories: string;

  @IsString()
  countries: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => Commission)
  commissions: Commission[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SpecialCommission)
  special_commissions: SpecialCommission[];

  @IsString()
  tracking_link: string;

  @IsString()
  commission_tracking: string;

  @IsString()
  tracking_type: string;

  @IsString()
  directory_page: string;
}

/**
 * `POST /involve/xtra-click` — record that we sent the authenticated user out to
 * an Involve Xtra shop, so the postback attribution gate recognises the later
 * conversion (see InvolveService.registerXtraClick).
 *
 * Carries only server-resolved catalogue identities. No user id (that is server-derived from
 * the verified Firebase token — a client-named user would let a caller
 * pre-authorise attribution for someone else) and no URL (the stored deeplink is
 * the offer's own `tracking_link`, so no caller-chosen destination can be
 * persisted into the affiliate cache).
 */
export class RegisterXtraClickDto {
  @IsInt()
  @IsNotEmpty()
  @ApiProperty({ description: "Involve's numeric offer id for the Xtra shop." })
  offer_id: number;

  @IsInt()
  @IsNotEmpty()
  @ApiProperty({ description: "Involve's numeric Xtra shop id." })
  shop_id: number;
}

/**
 * `POST /involve/manual-click` — activate an admin-curated, already-tracked
 * offer without sending its synthetic catalogue ids to Involve's paid mint
 * endpoint. User identity and the tracking URL are both resolved server-side.
 */
export class ActivateManualOfferDto {
  @IsInt()
  @IsNotEmpty()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  @ApiProperty({ description: 'Numeric id of the approved manual offer.' })
  offer_id: number;
}

/**
 * `POST /involve/import-offer` (#2885) — bring one Involve-approved brand into
 * admin as a review draft. The id is Involve's numeric offer id as shown in
 * the Involve dashboard; nothing else is accepted from the client.
 */
export class ImportInvolveOfferDto {
  @IsInt()
  @IsNotEmpty()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  @ApiProperty({ description: "Involve's numeric offer id, e.g. 5116." })
  offer_id: number;
}

export class CreateAffiliateDto {
  @IsNumber()
  @IsNotEmpty()
  @ApiProperty()
  offer_id: number;

  @IsNumber()
  @IsNotEmpty()
  @ApiProperty()
  merchant_id: number;

  @IsString()
  @MaxLength(2048)
  @ApiProperty()
  deeplink: string;
}

export class CreateAffiliateAiDto {
  @IsString()
  @IsNotEmpty()
  @ApiProperty()
  email: string;

  @IsNumber()
  @IsNotEmpty()
  @ApiProperty()
  offer_id: number;

  @IsNumber()
  @IsNotEmpty()
  @ApiProperty()
  merchant_id: number;
}

export class RequestGetConversion {
  @IsNumber()
  page: number;

  @IsNumber()
  limit: number;
}
export class ConversionData {
  data: RequestGetConversion;
}
