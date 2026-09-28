import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** Largest grouping one request may make; a brand rarely has more links. */
export const BRAND_GROUPING_MAX_LINKS = 50;

export class PreviewBrandGroupingDto {
  @ApiProperty({ description: 'Market being grouped (ISO-2, e.g. TH)' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  country!: string;

  @ApiProperty({ type: [String], description: 'Links (offer ids) to group' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BRAND_GROUPING_MAX_LINKS)
  @ArrayUnique()
  @IsMongoId({ each: true })
  offer_ids!: string[];

  @ApiPropertyOptional({ description: 'Existing brand to add the links to' })
  @IsOptional()
  @IsMongoId()
  brand_id?: string;

  @ApiPropertyOptional({ description: 'Name of a new brand' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  brand_name?: string;

  @ApiPropertyOptional({
    description: 'Link whose logo becomes the brand logo',
  })
  @IsOptional()
  @IsMongoId()
  logo_offer_id?: string;

  @ApiPropertyOptional({
    description: 'Link whose cover becomes the brand cover',
  })
  @IsOptional()
  @IsMongoId()
  cover_offer_id?: string;
}

export class ApplyBrandGroupingDto extends PreviewBrandGroupingDto {
  @ApiProperty({
    description:
      'Client-generated id for this Apply; sending it again returns the first result instead of grouping twice',
  })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,64}$/)
  request_id!: string;

  @ApiPropertyOptional({
    description:
      'plan_hash of the preview the admin approved; Apply is refused if the plan changed since',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  plan_hash?: string;
}

export class ListBrandGroupingsQueryDto {
  @ApiPropertyOptional({ description: 'Only groupings in this market' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  country?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}
