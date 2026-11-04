import { IsOptional, IsString } from 'class-validator';
import { NotNegativeMaxCap } from '../negative-max-cap';

/**
 * #2069 — admin `POST /offer` create body. Multipart fields arrive as strings;
 * `OfferService.createAdminOffer` still parses booleans/numbers. Every field
 * the form currently sends must be decorated so global whitelist +
 * forbidNonWhitelisted does not 400 a legitimate create.
 */
export class CreateAdminOfferDto {
  @IsOptional()
  @IsString()
  brand_name?: string;

  @IsOptional()
  @IsString()
  offer_name_display?: string;

  @IsOptional()
  @IsString()
  affiliate_tracking_link?: string;

  @IsOptional()
  @IsString()
  tracking_link?: string;

  @IsOptional()
  @IsString()
  provider_offer_id?: string;

  @IsOptional()
  @IsString()
  provider_merchant_id?: string;

  @IsOptional()
  @IsString()
  policy_category_id?: string;

  @IsOptional()
  @IsString()
  custom_terms?: string;

  @IsOptional()
  @IsString()
  note_to_user?: string;

  @IsOptional()
  @IsString()
  extra_store?: string;

  @IsOptional()
  @IsString()
  is_global?: string;

  @IsOptional()
  @IsString()
  is_platform?: string;

  @IsOptional()
  @IsString()
  countries?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  currency?: string;

  @IsOptional()
  @IsString()
  logo?: string;

  @IsOptional()
  @IsString()
  lookup_value?: string;

  @IsOptional()
  @IsString()
  categories?: string;

  @IsOptional()
  @IsString()
  commission_store?: string;

  @IsOptional()
  @IsString()
  @NotNegativeMaxCap()
  max_cap?: string;

  @IsOptional()
  @IsString()
  disabled?: string;

  @IsOptional()
  @IsString()
  extra_point?: string;

  @IsOptional()
  @IsString()
  product_types?: string;

  @IsOptional()
  @IsString()
  product_type?: string;

  @IsOptional()
  @IsString()
  default_country?: string;

  @IsOptional()
  @IsString()
  app_deeplink?: string;

  @IsOptional()
  @IsString()
  offer_display_tags?: string;

  @IsOptional()
  @IsString()
  request_key?: string;

  @IsOptional()
  @IsString()
  tracking_period_mode?: string;

  @IsOptional()
  @IsString()
  tracking_days?: string;

  @IsOptional()
  @IsString()
  confirm_days?: string;

  @IsOptional()
  @IsString()
  flow_type?: string;

  @IsOptional()
  @IsString()
  tracking_subtitle?: string;

  @IsOptional()
  @IsString()
  confirm_subtitle?: string;
}
