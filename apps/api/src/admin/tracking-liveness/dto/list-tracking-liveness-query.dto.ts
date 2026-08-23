import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class ListTrackingLivenessQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  page?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsIn([
    'merchant',
    'paused_interstitial',
    'identity_remap',
    'unknown',
    'never_probed',
  ])
  hop_class?:
    | 'merchant'
    | 'paused_interstitial'
    | 'identity_remap'
    | 'unknown'
    | 'never_probed';

  @ApiPropertyOptional()
  @IsOptional()
  @IsIn(['available', 'unavailable', 'unknown'])
  partner_availability?: 'available' | 'unavailable' | 'unknown';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(32)
  market?: string;
}
