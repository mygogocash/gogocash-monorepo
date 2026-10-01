import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Post,
  Req,
} from '@nestjs/common';
import { RevenueCatWebhookService } from './revenuecat-webhook.service';
import { ConsumesRawBody } from '../common/consumes-raw-body.decorator';

@Controller('customer-billing/webhooks')
export class RevenueCatWebhookController {
  constructor(private readonly webhooks: RevenueCatWebhookService) {}

  @ConsumesRawBody()
  @Post('revenuecat')
  @HttpCode(200)
  handleRevenueCatWebhook(
    @Req() req: { rawBody?: Buffer },
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-revenuecat-webhook-signature') signature: string | undefined,
    @Body() payload: unknown,
  ) {
    if (!Buffer.isBuffer(req.rawBody)) {
      throw new BadRequestException('Membership webhook raw body is required.');
    }
    return this.webhooks.handle({
      authorization,
      payload,
      rawBody: req.rawBody,
      signature,
    });
  }
}
