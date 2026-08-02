import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { AppOpenPopupService } from './app-open-popup.service';
import type { AppOpenPopupSetResponse } from './app-open-popup.contract';

/**
 * PUBLIC app-open popup feed. Deliberately unguarded: the customer app hits
 * this on cold start, including for logged-out users, so an auth guard here
 * would silently hide every campaign from real traffic.
 *
 * Nothing sensitive is exposed — the payload is admin-authored marketing
 * artwork and its schedule — and only popups inside their active window are
 * returned, so a scheduled-but-not-yet-live campaign is not readable early.
 */
@ApiTags('App Open Popup')
@Controller('app-open-popups')
export class AppOpenPopupController {
  constructor(private readonly service: AppOpenPopupService) {}

  @Get()
  @ApiOperation({
    summary:
      'Popups to show on app open right now (active window evaluated in Asia/Bangkok), ordered.',
  })
  @ApiOkResponse({
    schema: {
      example: {
        popups: [
          {
            id: 'pop-songkran',
            order: 1,
            imageDesktop:
              'https://cdn.gogocash.co/app-open-popups/songkran-desktop.webp',
            imageMobile:
              'https://cdn.gogocash.co/app-open-popups/songkran-mobile.webp',
            link: 'https://app.gogocash.co/quest',
            duration: '5',
            startDate: '2026-04-13',
            endForever: false,
            endDate: '2026-04-15',
            enabled: true,
          },
        ],
      },
    },
  })
  listActive(): Promise<AppOpenPopupSetResponse> {
    return this.service.getActive();
  }
}
