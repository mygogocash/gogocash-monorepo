import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { SupportInboxService } from './support-inbox.service';

const SAFE_MESSENGER_CHALLENGE_RE = /^[A-Za-z0-9._-]+$/;

function escapePlainTextForHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

@Controller('webhooks')
export class SupportWebhookController {
  constructor(private readonly inbox: SupportInboxService) {}

  @Post('line-messaging')
  @HttpCode(200)
  ingestLine(
    @Req() req: { rawBody?: Buffer },
    @Headers('x-line-signature') signature: string | undefined,
    @Body() payload: unknown,
  ) {
    if (!Buffer.isBuffer(req.rawBody)) {
      throw new BadRequestException('LINE webhook raw body is required.');
    }
    return this.inbox.ingestLineWebhook({
      rawBody: req.rawBody,
      signature,
      payload,
    });
  }

  @Get('facebook-messenger')
  verifyFacebook(
    @Query('hub.mode') mode: string | undefined,
    @Query('hub.verify_token') token: string | undefined,
    @Query('hub.challenge') challenge: string | undefined,
    @Res() res: Response,
  ) {
    const value = this.inbox.facebookVerifyChallenge({
      mode,
      token,
      challenge,
    });
    if (!SAFE_MESSENGER_CHALLENGE_RE.test(value)) {
      throw new BadRequestException('Facebook Messenger challenge is invalid.');
    }
    res.status(200).type('text/plain').send(escapePlainTextForHtml(value));
  }

  @Post('facebook-messenger')
  @HttpCode(200)
  ingestFacebook(
    @Req() req: { rawBody?: Buffer },
    @Headers('x-hub-signature-256') signature: string | undefined,
    @Body() payload: unknown,
  ) {
    if (!Buffer.isBuffer(req.rawBody)) {
      throw new BadRequestException('Messenger webhook raw body is required.');
    }
    return this.inbox.ingestFacebookWebhook({
      rawBody: req.rawBody,
      signature,
      payload,
    });
  }
}
