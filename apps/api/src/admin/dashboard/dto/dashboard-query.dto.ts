import { IsOptional, IsString, Matches } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class DashboardInsightsQueryDto {
  @ApiPropertyOptional({
    description: 'Time range: 7d, 30d, 90d',
    default: '30d',
  })
  @IsOptional()
  @IsString()
  range?: string;

  /**
   * #3678: narrow the dashboard to one market. Shape only here; the service
   * holds it to the admin's own countries (`clampRequestedMarket`). Empty means
   * every market the admin may see, the same as leaving it out.
   */
  @ApiPropertyOptional({
    description:
      'ISO 3166-1 alpha-2 market to narrow to. Omit for every market in your scope. A market outside your scope is refused.',
    example: 'VN',
  })
  @IsOptional()
  @IsString()
  @Matches(/^([A-Za-z]{2})?$/, {
    message: 'market must be a two-letter ISO 3166-1 alpha-2 code',
  })
  market?: string;
}
