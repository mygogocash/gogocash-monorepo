import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * One row from the Impact brand-link matching CSV
 * (`brand_name,campaign_id,tracking_link,match_confidence`).
 */
export class BulkAttachTrackingRowDto {
  @ApiProperty({ example: 'TikTok for Business' })
  @IsString()
  @MaxLength(200)
  brand_name!: string;

  @ApiProperty({ example: 16372 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  campaign_id!: number;

  @ApiProperty({
    example: 'https://getstartedtiktok.pxf.io/c/6999675/1359578/16372',
  })
  @IsUrl({ require_tld: false })
  tracking_link!: string;

  @ApiPropertyOptional({ example: 'high' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  match_confidence?: string;
}

export class BulkAttachTrackingDto {
  @ApiProperty({ type: [BulkAttachTrackingRowDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => BulkAttachTrackingRowDto)
  rows!: BulkAttachTrackingRowDto[];

  @ApiPropertyOptional({
    type: [String],
    example: ['Thailand'],
    description:
      'Country routes written for each newly attached Impact offer. Defaults to the brand default_country or Thailand.',
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  countries?: string[];

  @ApiPropertyOptional({ default: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  priority?: number;
}
