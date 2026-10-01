import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { OptimisePostbackTokenGuard } from './optimise-postback-token.guard';
import { mapOptimiseConversionToConversionPayload } from './optimise.mappers';
import { MaintenanceExempt } from '../common/maintenance.decorators';

/**
 * Match Involve's postback budget: vendor retries + burst traffic. Per-route
 * (not shared with Involve) — RateLimitGuard keys on `req.route.path` by default.
 */
export const OPTIMISE_POSTBACK_RATE_LIMIT = {
  windowMs: 60_000,
  max: 600,
} as const;

@ApiTags('Optimise')
@Controller('optimise')
export class OptimiseController {
  constructor(
    private readonly conversionIngestService: ConversionIngestService,
  ) {}

  @UseGuards(OptimisePostbackTokenGuard, RateLimitGuard)
  @RateLimit(OPTIMISE_POSTBACK_RATE_LIMIT)
  @MaintenanceExempt()
  @Get('postback')
  async handleGetPostback(
    @Query() query: Record<string, unknown>,
  ): Promise<string> {
    const mapped = mapOptimiseConversionToConversionPayload(query);
    if (mapped) {
      await this.conversionIngestService.upsertFromNetworkPostback(
        mapped,
        'optimise',
      );
      return 'OK';
    }
    return 'SKIPPED';
  }

  @UseGuards(OptimisePostbackTokenGuard, RateLimitGuard)
  @RateLimit(OPTIMISE_POSTBACK_RATE_LIMIT)
  @MaintenanceExempt()
  @Post('postback')
  async handlePostPostback(
    @Body() body: Record<string, unknown>,
    @Query() query: Record<string, unknown>,
  ): Promise<string> {
    const payload = { ...query, ...body };
    const mapped = mapOptimiseConversionToConversionPayload(payload);
    if (mapped) {
      await this.conversionIngestService.upsertFromNetworkPostback(
        mapped,
        'optimise',
      );
      return 'OK';
    }
    return 'SKIPPED';
  }
}
