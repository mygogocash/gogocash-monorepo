import { CanActivate, Injectable } from '@nestjs/common';

import { assertDailyCheckinEnabled } from './daily-checkin-enabled';

/**
 * The Daily Rewards kill switch as a guard. Applied at controller level, it
 * runs before the method-level FirebaseAuthGuard, TermsAcceptanceGuard and
 * RateLimitGuard, and before the global ValidationPipe. While the switch is
 * off every route therefore answers 404 `DAILY_CHECKIN_DISABLED`: a guest does
 * not get 401, a member with stale Terms does not get 428 (which the app would
 * render as a Terms prompt instead of hiding the card), no rate-limit budget
 * is spent, and a bad body does not get 400.
 */
@Injectable()
export class DailyCheckinEnabledGuard implements CanActivate {
  canActivate(): true {
    assertDailyCheckinEnabled();
    return true;
  }
}
