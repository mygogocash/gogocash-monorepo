import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { SAAS_ATTRIBUTION_EVENT_TYPES } from '../sponsor.contract';

/** Optional partner meta — never treat as GMV authority. */
export class SponsorPartnerEventMetaDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  key_action?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  plan?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  source?: string;
}

/**
 * PRD §11.3 SaaS partner event payload (#2467).
 * `additionalProperties` rejected at service parse (class-validator whitelist).
 */
export class SponsorPartnerEventDto {
  @ApiProperty({ enum: [...SAAS_ATTRIBUTION_EVENT_TYPES] })
  @IsIn([...SAAS_ATTRIBUTION_EVENT_TYPES])
  event!: (typeof SAAS_ATTRIBUTION_EVENT_TYPES)[number];

  @ApiProperty({ format: 'date-time' })
  @IsDateString()
  occurred_at!: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @MinLength(8)
  idempotency_key!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  quest_id!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  mission_id!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  sponsor_campaign_id!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  click_id?: string;

  @ApiPropertyOptional({
    description:
      'Optional opaque hash; internal use only — never on partner CSV',
  })
  @IsOptional()
  @IsString()
  user_ref?: string;

  @ApiPropertyOptional({ type: SponsorPartnerEventMetaDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => SponsorPartnerEventMetaDto)
  meta?: SponsorPartnerEventMetaDto;
}
