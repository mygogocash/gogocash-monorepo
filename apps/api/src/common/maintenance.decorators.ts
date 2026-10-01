import { SetMetadata } from '@nestjs/common';

/**
 * Route marks for the maintenance guard (#3040, plan §9.2). Writes are
 * refused by default during a maintenance window; these say where the default
 * is wrong:
 * - MaintenanceExempt: keeps working, e.g. an inbound provider callback on the
 *   cutover hold list (docs/migration/inbound-manifest.json) or the session
 *   refresh that keeps members signed in;
 * - WritesOnGet: a GET that writes, refused like any other write;
 * - MaintenanceClickout: Shop Now and click-out, refused with 504 instead of
 *   503, because installed apps read a mint 503 as a frozen shop.
 */
export const MAINTENANCE_EXEMPT_KEY = 'gogocash:maintenance-exempt';
export const WRITES_ON_GET_KEY = 'gogocash:writes-on-get';
export const MAINTENANCE_CLICKOUT_KEY = 'gogocash:maintenance-clickout';

export const MaintenanceExempt = () =>
  SetMetadata(MAINTENANCE_EXEMPT_KEY, true);
export const WritesOnGet = () => SetMetadata(WRITES_ON_GET_KEY, true);
export const MaintenanceClickout = () =>
  SetMetadata(MAINTENANCE_CLICKOUT_KEY, true);
