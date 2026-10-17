import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/** Plan "Security and abuse": public DTOs bound `country` at 60 characters. */
const MAX_COUNTRY_LENGTH = 60;

/**
 * Query allowlist for `GET /flash-sale/current`. The global pipe runs
 * `whitelist` + `forbidNonWhitelisted`, so any other parameter is a 400 and a
 * repeated `country` (an array) fails `IsString`.
 */
export class FlashSaleCurrentQueryDto {
  @ApiPropertyOptional({
    description:
      'ISO 3166-1 alpha-2 market. Omitted or blank reads TH; anything else that is not an ISO-2 code answers `none`.',
    example: 'TH',
    maxLength: MAX_COUNTRY_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_COUNTRY_LENGTH)
  country?: string;
}
