import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { COMPARE_MAX_ITEMS } from '../compare-rank';

export class CompareRankItemDto {
  @ApiPropertyOptional({
    description: 'Original form slot 0–2 so winner mint can map back.',
    example: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2)
  slot?: number;

  @ApiPropertyOptional({
    example: 'https://shopee.co.th/product/1',
  })
  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['https'] })
  @MaxLength(2048)
  url?: string;

  @ApiPropertyOptional({
    description:
      'Catalog offer Mongo id from /compare?shop=. Matches that shop even when the URL is not a merchant origin.',
    example: '6a49f3e6ce2e0da81d6dc375',
  })
  @IsOptional()
  @IsMongoId()
  shop_id?: string;

  @ApiPropertyOptional({
    description: 'Sticker price in minor units (satang). ฿1,000 = 100000.',
    example: 100000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000_000_000)
  sticker_minor?: number;
}

export class CompareRankDto {
  @ApiProperty({ type: [CompareRankItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(COMPARE_MAX_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => CompareRankItemDto)
  items!: CompareRankItemDto[];

  @ApiPropertyOptional({
    description:
      'Member market ISO-2. Defaults to TH so rank cannot mint a VN row for a TH URL.',
    example: 'TH',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z]{2}$/)
  country?: string;
}
