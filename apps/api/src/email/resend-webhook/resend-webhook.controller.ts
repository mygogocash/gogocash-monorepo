import { Controller, Headers, HttpCode, Post, Req } from '@nestjs/common';

import { ResendWebhookService } from './resend-webhook.service';

/**
 * Resend's delivery events (#5724 slice 3.1). Public with no Nest guard, like
 * the LINE and Messenger webhooks beside it: the service checks the switch,
 * then the Standard Webhooks signature over the raw body (kept by
 * `rawBody: true` in main.ts) before it reads or writes anything.
 */
@Controller('webhooks')
export class ResendWebhookController {
  constructor(private readonly webhooks: ResendWebhookService) {}

  @Post('resend')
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
