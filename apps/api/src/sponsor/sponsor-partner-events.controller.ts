import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Post,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { SponsorPartnerEventsService } from './sponsor-partner-events.service';
import { ConsumesRawBody } from '../common/consumes-raw-body.decorator';
import { MaintenanceExempt } from '../common/maintenance.decorators';

/**
 * Concierge Partner Connect SaaS events (#2467 / OpenQuok).
 *
 * Path is PRD `/v1/partner/events` under SponsorModule — not MiniPay
 * `apps/api/src/partner/` (#1060). Auth is Bearer + HMAC on the service.
 * Flags fail-closed → 503. Unguarded Nest route (self-auth like RevenueCat).
 */
@ApiTags('Sponsor Partner Events')
@Controller('v1/partner')
export class SponsorPartnerEventsController {
  constructor(private readonly events: SponsorPartnerEventsService) {}

  @ConsumesRawBody()
  @MaintenanceExempt()
  @Post('events')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'OpenQuok / SaaS partner event ingest (Bearer + X-Gogo-Signature HMAC).',
  })
  handle(
    @Req() req: { rawBody?: Buffer },
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-gogo-signature') signature: string | undefined,
    @Body() payload: unknown,
  ) {
    if (!Buffer.isBuffer(req.rawBody)) {
      throw new BadRequestException('Partner event raw body is required.');
    }
    return this.events.handle({
      authorization,
      signature,
      payload,
      rawBody: req.rawBody,
    });
  }
}
