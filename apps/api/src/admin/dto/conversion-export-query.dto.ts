import { ApiPropertyOptional } from '@nestjs/swagger';
import { ADMIN_V2_CONVERSION_SEARCH_KEYS } from '@gogocash/contracts';
import { IsOptional, IsString } from 'class-validator';

/**
 * #4364 (BE-23): `GET /admin/conversion-all/export` takes the list's filters
 * and nothing else, key for key with the contract's
 * `AdminV2ConversionExportQuery`. `page` and `limit` are refused (the pipe
 * forbids unknown keys), because an export is every matching row up to the
 * cap, never one page. Each value is one string; the service reads them as
 * the list does, and refuses a `market` that is not one ISO-2 code.
 */
export class ConversionExportQueryDto {
  @ApiPropertyOptional({
    description: 'Searched in `key`; ignored without `key`, like the list.',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ enum: ADMIN_V2_CONVERSION_SEARCH_KEYS })
  @IsOptional()
  @IsString()
  key?: string;

  @ApiPropertyOptional({
    description: 'A stored status word; `paid` reads as `approved`.',
  })
  @IsOptional()
  @IsString()
  status?: string;

  @ApiPropertyOptional({
    description:
      'One ISO 3166-1 alpha-2 market. Omit (or leave blank) for every market in your scope. Anything else is refused, never dropped.',
    example: 'TH',
  })
  @IsOptional()
  @IsString()
  market?: string;
}
