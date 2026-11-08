import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

import { UNIVERSAL_SEARCH_QUERY_MAX_LENGTH } from '../universal-search.service';

/**
 * #5862 P-L4: `POST /admin/universal-search` body, the same search as the
 * GET's query with the text in the body, so the linked search's typed email
 * or phone stays out of its request address. The global ValidationPipe
 * (whitelist + forbidNonWhitelisted) refuses any other key, a non-string or
 * over-long `q`, and a `limit` that is not a whole number of 1 or more before
 * the service sees it. The service validates both again and caps `limit` at
 * 20. The admin mock refuses the same bodies (`mockUniversalSearchBodyRefusal`).
 */
export class UniversalSearchBodyDto {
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
  @IsInt()
  @Min(1)
  limit?: number;
}
