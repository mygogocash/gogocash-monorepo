import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';

import { ADMIN_V2_POINT_GRANT_SCHEDULE_OFF_MESSAGE } from '@gogocash/contracts';

import { assertMintingIsHq } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { requireAdminAccess } from 'src/admin/scope/require-admin-access';

import { isAdminPointGrantScheduleEnabled } from './admin-point-grant-schedule-switch';

/** On the client allowlist in `common/feature-error-codes.ts`. */
const POINT_GRANT_SCHEDULE_DISABLED = 'POINT_GRANT_SCHEDULE_DISABLED';

/**
 * #4970 S2 (BE-13): runs after `AuthAdminGuard` and `RolesGuard` on the
 * create and approve routes. Head office first (the same 403 as every other
 * minting route), then the switch: off answers 503
 * `POINT_GRANT_SCHEDULE_DISABLED` before the body is validated and before any
 * handler runs, so nothing is stored. A guard rather than a handler check,
 * because Nest validates the body after guards and a malformed body must not
 * turn the refusal into a 400.
 */
@Injectable()
export class AdminPointGrantScheduleGuard implements CanActivate {
  constructor(@Optional() private readonly adminScope?: AdminScopeService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context
      .switchToHttp()
      .getRequest<Parameters<AdminScopeService['resolveFromRequest']>[0]>();
    assertMintingIsHq(await requireAdminAccess(this.adminScope, req));
    if (!isAdminPointGrantScheduleEnabled()) {
      throw new ServiceUnavailableException({
        code: POINT_GRANT_SCHEDULE_DISABLED,
        message: ADMIN_V2_POINT_GRANT_SCHEDULE_OFF_MESSAGE,
      });
    }
    return true;
  }
}
