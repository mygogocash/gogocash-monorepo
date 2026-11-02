import { CanActivate, ForbiddenException, Injectable } from '@nestjs/common';

import { ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE } from '@gogocash/contracts';

/**
 * D9 (#4348): merging two member accounts is off unless `MEMBER_MERGE_ENABLED`
 * is the literal `1` on gogocash-api. Unset, `0`, `true`, ` 1` and `1 ` all
 * keep it off. Read on every call, so unsetting it takes effect on the next
 * request of the instance that reads it. The founder turns it on after the
 * staging dry run (knowledge/delivery/kill-switches.md).
 *
 * The literal `process.env.MEMBER_MERGE_ENABLED`, so
 * audit/kill-switch-inventory.spec.ts sees the read. The 6 MiB JSON limit on
 * the write (common/register-api-body-parsers.ts) reads the same variable.
 */
export function isMemberMergeEnabled(): boolean {
  return process.env.MEMBER_MERGE_ENABLED === '1';
}

/**
 * #4336: refuses the merge write with 403 "Merging accounts is switched off."
 * while the switch is off. A guard, not a handler check, so it runs after
 * AuthAdminGuard and RolesGuard (a non Super Admin still gets the role's 403)
 * and before the ValidationPipe, so no body is checked or read while merging
 * is off.
 */
@Injectable()
export class MemberMergeSwitchGuard implements CanActivate {
  canActivate(): boolean {
    if (!isMemberMergeEnabled()) {
      throw new ForbiddenException(ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE);
    }
    return true;
  }
}
