import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

import { AppChromeService } from './app-chrome.service';

/**
 * The chrome as every customer client reads it at startup.
 *
 * Deliberately unauthenticated. The bottom bar needs this BEFORE anyone can
 * sign in (the region picker is the market signal), so a guard here would
 * be a deadlock rather than a hardening, and the response carries nothing
 * private — only which products are on, which 4th tab to draw, the
 * country default density, and which app shell (legacy or v2) to open on.
 *
 * An empty collection is the meaningful default: it records no opinion, so
 * every client falls back to the compiled Quest bar.
 */
@ApiTags('App Chrome')
@Controller('app-chrome')
export class AppChromeController {
  constructor(private readonly appChromeService: AppChromeService) {}

  @Get()
  read(@Query('market') market?: string) {
    return this.appChromeService.getPublicChrome(market);
  }
}
