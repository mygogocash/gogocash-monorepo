import {
  Controller,
  Get,
  InternalServerErrorException,
  Logger,
  Param,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { customerAppOrigin } from 'src/common/customer-app-origin';
import { wantsJson } from 'src/common/wants-json';

import {
  genericCard,
  inviteImageCard,
  shareRef,
  type ShareCard,
} from './share-card';
import {
  SHARE_PAGE_CSP,
  sharePage,
  sharePageHtml,
  sharePageJson,
} from './share-page';
import { ShareService, type ShareImage } from './share.service';

/**
 * Generous for a public read on purpose. A share link is opened by many
 * people at once, and the nginx hop in front of these routes can make many of
 * them look like one client to the limiter. Card reads are cached for a
 * minute per id and images per content, so the budget guards the database
 * against random ids rather than the hot path.
 */
const SHARE_PAGE_RATE_LIMIT = {
  windowMs: 60_000,
  max: 300,
  key: 'share-page',
};
const SHARE_IMAGE_RATE_LIMIT = {
  windowMs: 60_000,
  max: 300,
  key: 'share-og-image',
};

/** Crawlers re-read pages often; five minutes keeps a fixed prize fresh. */
const PAGE_CACHE_CONTROL = 'public, max-age=300';
/** A versioned image URL changes whenever its content does. */
const IMAGE_CACHE_CONTROL =
  'public, max-age=604800, stale-while-revalidate=86400';
/**
 * The generic image stands in for ids that may exist a minute from now, and a
 * shop image missing its logo is retried soon rather than kept for a week.
 */
const SHORT_IMAGE_CACHE_CONTROL = 'public, max-age=300';

/** `<id>.png` → `<id>`; anything else → '' (and so the generic card). */
function pngStem(file: string): string {
  return /^[^/]+\.png$/i.test(file) ? file.slice(0, -'.png'.length) : '';
}

/**
 * Smart links: `/q/<quest>`, `/s/<shop>` and `/i/<code>` on the customer web
 * (nginx proxies them here) answer with a small page whose Open Graph tags
 * draw a rich card in LINE, Messenger and Facebook, then send the person on to
 * the matching app route with their `ref` kept. `Accept: application/json`
 * returns the same card as data.
 *
 * Public, no auth, rate limited. No member data: see share-card.ts.
 */
@ApiTags('Share')
@Controller('share')
export class ShareController {
  private readonly logger = new Logger(ShareController.name);

  constructor(private readonly share: ShareService) {}

  @Get('q/:questId')
  @UseGuards(RateLimitGuard)
  @RateLimit(SHARE_PAGE_RATE_LIMIT)
  @ApiOperation({
    summary:
      'Quest smart link: Open Graph page that redirects to /quest/:id (JSON with Accept: application/json).',
  })
  async questPage(
    @Param('questId') questId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    this.sendPage(req, res, await this.share.questCard(questId));
  }

  @Get('s/:offerId')
  @UseGuards(RateLimitGuard)
  @RateLimit(SHARE_PAGE_RATE_LIMIT)
  @ApiOperation({
    summary:
      'Shop smart link: Open Graph page that redirects to /shop/:id (JSON with Accept: application/json).',
  })
  async shopPage(
    @Param('offerId') offerId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    this.sendPage(req, res, await this.share.shopCard(offerId));
  }

  @Get('i/:code')
  @UseGuards(RateLimitGuard)
  @RateLimit(SHARE_PAGE_RATE_LIMIT)
  @ApiOperation({
    summary:
      'Invite smart link: Open Graph page that redirects to /?ref=:code. The code is shape-checked, never looked up.',
  })
  invitePage(
    @Param('code') code: string,
    @Req() req: Request,
    @Res() res: Response,
  ): void {
    this.sendPage(req, res, this.share.inviteCard(code));
  }

  // The image URLs are `/share/og/q/<questId>.png` and `/share/og/s/<offerId>.png`.
  // The whole last segment is the parameter, `.png` included, because the
  // route inventory audit accepts only whole-segment parameters.
  @Get('og/q/:file')
  @UseGuards(RateLimitGuard)
  @RateLimit(SHARE_IMAGE_RATE_LIMIT)
  @ApiProduces('image/png')
  @ApiOperation({
    summary: 'Quest share image, 1200×630 PNG. `file` is `<questId>.png`.',
  })
  async questImage(
    @Param('file') file: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.sendImage(res, await this.share.questCard(pngStem(file)));
  }

  @Get('og/s/:file')
  @UseGuards(RateLimitGuard)
  @RateLimit(SHARE_IMAGE_RATE_LIMIT)
  @ApiProduces('image/png')
  @ApiOperation({
    summary: 'Shop share image, 1200×630 PNG. `file` is `<offerId>.png`.',
  })
  async shopImage(
    @Param('file') file: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.sendImage(res, await this.share.shopCard(pngStem(file)));
  }

  @Get('og/i.png')
  @UseGuards(RateLimitGuard)
  @RateLimit(SHARE_IMAGE_RATE_LIMIT)
  @ApiProduces('image/png')
  @ApiOperation({
    summary: 'Invite share image, 1200×630 PNG. The same for every code.',
  })
  async inviteImage(@Res() res: Response): Promise<void> {
    await this.sendImage(res, inviteImageCard());
  }

  @Get('og/generic.png')
  @UseGuards(RateLimitGuard)
  @RateLimit(SHARE_IMAGE_RATE_LIMIT)
  @ApiProduces('image/png')
  @ApiOperation({
    summary: 'Generic share image, 1200×630 PNG, for unknown links.',
  })
  async genericImage(@Res() res: Response): Promise<void> {
    await this.sendImage(res, genericCard());
  }

  private sendPage(req: Request, res: Response, card: ShareCard): void {
    const page = sharePage(card, customerAppOrigin(), shareRef(req.query.ref));
    res.setHeader('Cache-Control', PAGE_CACHE_CONTROL);
    res.setHeader('Vary', 'Accept');
    if (wantsJson(req)) {
      res.status(200).json(sharePageJson(page));
      return;
    }
    // Replaces the API-wide CSP, which would block the redirect script.
    res.setHeader('Content-Security-Policy', SHARE_PAGE_CSP);
    res.status(200).type('html').send(sharePageHtml(page));
  }

  private async sendImage(res: Response, card: ShareCard): Promise<void> {
    let shown = card;
    let image: ShareImage;
    try {
      image = await this.share.imagePng(card);
    } catch {
      // Even the generic card failed to render: a server-side failure, so the
      // matching Nest exception (still a 500), never a bare Error (#3935).
      if (card.kind === 'generic') {
        throw new InternalServerErrorException('Share image unavailable');
      }
      this.logger.warn(`Share image fell back to generic (${card.kind})`);
      shown = genericCard();
      image = await this.share.imagePng(shown);
    }
    res.setHeader(
      'Cache-Control',
      shown.kind === 'generic' || image.degraded
        ? SHORT_IMAGE_CACHE_CONTROL
        : IMAGE_CACHE_CONTROL,
    );
    // Link previews are fetched and shown from other origins.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.status(200).type('png').send(image.png);
  }
}
