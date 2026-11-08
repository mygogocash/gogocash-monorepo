import {
  Controller,
  Headers,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';

import { RateLimit } from '../../auth/rate-limit.decorator';
import { RateLimitGuard } from '../../auth/rate-limit.guard';
import { ResendWebhookService } from './resend-webhook.service';

/**
 * #5862 W-4: per client address, per minute. Svix delivers Resend's events
 * from a handful of addresses and sends a refused (429) event again later,
 * and this API sends transactional email only, so a real burst of bounces
 * stays far below 20 a second from one address. A caller past it is refused
 * before the signature check runs.
 */
const RESEND_WEBHOOK_RATE_LIMIT = { windowMs: 60_000, max: 1_200 } as const;

/**
 * Resend's delivery events (#5724 slice 3.1). Public, like the LINE and
 * Messenger webhooks beside it: the service checks the switch, then the
 * Standard Webhooks signature over the raw body before it reads or writes
 * anything. The raw body is read at most 64 KiB, by the route's own parser
 * (`resendWebhookBodyParser`, #5862 W-4), and a per-client budget runs first.
 */
@Controller('webhooks')
export class ResendWebhookController {
  constructor(private readonly webhooks: ResendWebhookService) {}

  @Post('resend')
  @UseGuards(RateLimitGuard)
  @RateLimit(RESEND_WEBHOOK_RATE_LIMIT)
  @HttpCode(200)
  receive(
    @Req() req: { rawBody?: Buffer },
    @Headers('svix-id') id: string | undefined,
    @Headers('svix-timestamp') timestamp: string | undefined,
    @Headers('svix-signature') signature: string | undefined,
  ) {
    return this.webhooks.handle({
      rawBody: req.rawBody,
      headers: { id, timestamp, signature },
    });
  }
}
