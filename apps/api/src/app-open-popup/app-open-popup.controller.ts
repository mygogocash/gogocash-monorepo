import {
  BadRequestException,
  Controller,
  Get,
  Headers,
  Query,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';

import { appOpenPopupPlatformFromUserAgent } from './app-open-popup-user-agent';
import { AppOpenPopupService } from './app-open-popup.service';
import {
  APP_OPEN_POPUP_PLATFORMS,
  isAppOpenPopupPlatform,
  type AppOpenPopupPlatform,
  type AppOpenPopupSetResponse,
} from './app-open-popup.contract';

/**
 * #5117 — the caller's platform. Absent means "not sent" (builds released
 * before the filter); the route then falls back to the User-Agent
 * (`appOpenPopupPlatformFromUserAgent`).
 *
 * Anything else that is not exactly `web`, `ios` or `android` is a 400, not a
 * silent fallback: falling back to "every platform" would hand a web-only
 * popup to whichever client sent the typo, and the customer app already
 * treats any non-2xx as "no popup", so the error costs it nothing.
 */
function parsePlatformQuery(raw: unknown): AppOpenPopupPlatform | undefined {
  if (raw === undefined) return undefined;
  if (isAppOpenPopupPlatform(raw)) return raw;
  throw new BadRequestException(
    `platform must be one of ${APP_OPEN_POPUP_PLATFORMS.join(', ')}`,
  );
}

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
      'Popups to show on app open right now (active window evaluated in the country timezone), ordered.',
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
            platforms: ['web', 'ios', 'android'],
          },
        ],
      },
    },
  })
  @ApiQuery({
    name: 'platform',
    required: false,
    enum: APP_OPEN_POPUP_PLATFORMS,
    description:
      "The caller's platform; only popups marked for it are returned. When omitted, a native-app User-Agent picks the platform (CFNetwork or Darwin/ is ios; exactly GoGoCash/<version>, React Native's Android default, or okhttp from older builds is android); a browser (Mozilla/), any other User-Agent or none gets every platform. Any other value is a 400.",
  })
  listActive(
    @Query('country') country?: string,
    @Query('platform') platform?: unknown,
    @Headers('user-agent') userAgent?: string,
  ): Promise<AppOpenPopupSetResponse> {
    // Parse first, so an invalid platform is a 400 whatever the User-Agent.
    const requested = parsePlatformQuery(platform);
    return this.service.getActive(
      undefined,
      country,
      requested ?? appOpenPopupPlatformFromUserAgent(userAgent),
    );
  }
}
