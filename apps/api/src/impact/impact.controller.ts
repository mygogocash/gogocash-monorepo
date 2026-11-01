import {
  Body,
  Controller,
  Get,
  Logger,
  Post,
  Query,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { ImpactPostbackTokenGuard } from './impact-postback-token.guard';
import { mapImpactNoticeToConversionPayload } from './impact.mappers';
import { isImpactEnabled } from './impact.provider';

/** The AccessTrade postback budget, per route (RateLimitGuard keys on the path). */
const IMPACT_POSTBACK_RATE_LIMIT = {
  windowMs: 60_000,
  max: 600,
} as const;

/**
 * #3111 slice 2: the notice route is open only with the Impact order intake
 * switch (exactly `true`) and the founder's Impact gate (credentials plus
 * `IMPACT_ACTIVE_CONTRACT_GATE=1`) on this service. Read on every notice, so
 * unsetting `ENABLE_IMPACT_CONVERSION_INGESTION` closes the route at once.
 */
function isImpactNoticeRouteOpen(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    env.ENABLE_IMPACT_CONVERSION_INGESTION === 'true' && isImpactEnabled(env)
  );
}

/**
 * #3111 slice 2: Impact order notices. Each one goes through the same network
 * ingest as Optimise and AccessTrade (mint receipt, postback trust, notice
 * log, save-failure alert). A notice never approves (D36): the mapper stores
 * an APPROVED notice as pending and only the nightly re-read approves.
 */
@ApiTags('Impact')
@Controller('impact')
export class ImpactController {
  private readonly logger = new Logger(ImpactController.name);

  constructor(
    private readonly conversionIngestService: ConversionIngestService,
  ) {}

  @UseGuards(ImpactPostbackTokenGuard, RateLimitGuard)
  @RateLimit(IMPACT_POSTBACK_RATE_LIMIT)
  @Get('postback')
  async handleGetPostback(
    @Query() query: Record<string, unknown>,
  ): Promise<string> {
    return this.ingestNotice(query);
  }

  @UseGuards(ImpactPostbackTokenGuard, RateLimitGuard)
  @RateLimit(IMPACT_POSTBACK_RATE_LIMIT)
  @Post('postback')
  async handlePostPostback(
    @Body() body: Record<string, unknown>,
    @Query() query: Record<string, unknown>,
  ): Promise<string> {
    return this.ingestNotice({
      ...query,
      ...(body && typeof body === 'object' ? body : {}),
    });
  }

  private async ingestNotice(
    payload: Record<string, unknown>,
  ): Promise<string> {
    if (!isImpactNoticeRouteOpen()) {
      throw new ServiceUnavailableException({
        message:
          'This service is temporarily unavailable. Please try again later.',
      });
    }
    const mapped = mapImpactNoticeToConversionPayload(payload);
    if (!mapped) {
      this.logger.warn('impact_notice_skipped');
      return 'SKIPPED';
    }
    // #3111: ingest returns null when there is no mint receipt (and for a
    // released-row skip). Either way nothing new is claimed; answer SKIPPED
    // so Impact does not retry forever on a mint miss.
    const stored =
      await this.conversionIngestService.upsertFromNetworkPostback(
        mapped,
        'impact',
      );
    if (stored === null) {
      this.logger.warn('impact_notice_skipped_no_mint');
      return 'SKIPPED';
    }
    return 'OK';
  }
}
