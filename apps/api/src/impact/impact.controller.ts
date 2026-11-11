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
import {
  ImpactPostbackTokenGuard,
  isImpactNoticeRouteOpen,
} from './impact-postback-token.guard';
import { mapImpactNoticeToConversionPayload } from './impact.mappers';

/** The AccessTrade postback budget, per route (RateLimitGuard keys on the path). */
const IMPACT_POSTBACK_RATE_LIMIT = {
  windowMs: 60_000,
  max: 600,
} as const;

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
    // The guard checks the switch first (#5862 W-2); read again here so the
    // handler never ingests on a closed route whatever guards run before it.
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
    const stored = await this.conversionIngestService.upsertFromNetworkPostback(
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
