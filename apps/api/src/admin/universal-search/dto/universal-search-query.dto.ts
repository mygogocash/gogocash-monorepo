import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNumberString,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

import { UNIVERSAL_SEARCH_QUERY_MAX_LENGTH } from '../universal-search.service';

/**
 * #3132 — `GET /admin/universal-search` query. The global ValidationPipe
 * (whitelist + forbidNonWhitelisted) refuses any other key, an array `q`
 * (`?q=a&q=b`) and an over-long one before the service sees it. The service
 * validates both again, so a direct caller gets the same answer.
 */
export class UniversalSearchQueryDto {
  @ApiProperty({
    description:
      'A member id, email or phone; a partner record (conversion) id; a claim id or claimed order number; a tap id; or a payout id. Exact matches only.',
    maxLength: UNIVERSAL_SEARCH_QUERY_MAX_LENGTH,
  })
  @IsString()
  @MaxLength(UNIVERSAL_SEARCH_QUERY_MAX_LENGTH)
  q!: string;

  @ApiPropertyOptional({
    description: 'How many linked results to return (1 to 20, default 5)',
  })
  @IsOptional()
  @IsNumberString({ no_symbols: true })
  limit?: string;
}
