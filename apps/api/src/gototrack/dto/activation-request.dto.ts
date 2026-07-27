import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsNumber, IsOptional, IsString } from 'class-validator';

/**
 * Issue #971 — `golink`, `shop_detail`, and `line` used to be valid
 * activation sources. The service special-cased consent to *only* the
 * `gototrack*` set, so any authenticated caller could pick a bypass
 * source and mint against the paid Involve provider without a detection
 * event and without opting in. Only the three real gototrack sources
 * remain; every remaining source now goes through the settings/consent
 * gate and the detection-event requirement.
 */
export const activationSources = [
  'gototrack',
  'gototrack_background_prompt',
  'gototrack_agent',
] as const;

export type ActivationSource = (typeof activationSources)[number];

export class ActivationRequestDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  detectionEventId?: string;

  @ApiProperty()
  @IsString()
  merchantId: string;

  /**
   * @deprecated Ignored since the server derives the mint identity from
   * `merchantId`. Retained so existing app builds keep validating; remove once
   * no shipped client sends it.
   */
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  offerId?: number;

  /** @deprecated Ignored — see `offerId`. */
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  networkMerchantId?: number;

  @ApiProperty({ enum: activationSources })
  @IsIn(activationSources)
  source: ActivationSource;
}
