import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

/**
 * Allowlisted catalog fields for Admin MCP (and other narrow clients).
 * Intentionally omits commission_store, max_cap, and provider ids.
 */
export class PatchOfferTrackingDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Matches(/^https:\/\/\S+$/)
  tracking_link?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(253, { each: true })
  merchant_domains?: string[];
}
