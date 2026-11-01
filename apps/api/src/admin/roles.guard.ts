import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from './roles.decorator';
import { PERMISSIONS_KEY } from './permissions.decorator';
import {
  ACCOUNTANT_ROLE_ID,
  MONEY_APPROVAL_FORBIDDEN_MESSAGE,
  MONEY_APPROVAL_KEY,
  MONEY_APPROVAL_PERMISSION,
  isAccountantOnlyApproval,
  markMoneyApprover,
  type MoneyApprovalScope,
} from './money-approval';
import { AdminRoleService } from './roles/admin-role.service';
import {
  isBuiltInAdminRole,
  permissionsForAdminRole,
} from './roles/built-in-admin-roles';
import {
  AdminRole,
  roleHasAccess,
} from './user-admin/schemas/user-admin.schema';

const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";

type GuardedAdminUser = {
  role?: AdminRole | string;
  permissions?: unknown;
};

function deny(message: string = FORBIDDEN_MESSAGE): never {
  throw new ForbiddenException(message);
}

/**
 * Attached `permissions` are only used when the array is non-empty. An empty
 * list is not authoritative — looking it up would lock custom roles out if a
 * later caller stamped `permissions: []` on `req.user`.
 */
function attachedPermissions(
  user: GuardedAdminUser | undefined,
): string[] | undefined {
  const raw = user?.permissions;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const perms = raw.filter(
    (entry): entry is string => typeof entry === 'string',
  );
  return perms.length > 0 ? perms : undefined;
}

function hasEveryPermission(
  granted: readonly string[],
  required: readonly string[],
): boolean {
  return required.every((permission) => granted.includes(permission));
}

/**
 * Enforces minimum-role on admin routes that declare `@Roles(...)`. Routes
 * without `@Roles` are not affected — this guard is opt-in per route. Always
 * apply AFTER `AuthAdminGuard` so `request['user']` is populated.
 *
 * Role resolution fails CLOSED: `roleHasAccess` maps a missing/unknown `role`
 * claim to the least privilege ('viewer'), never superadmin. A pre-rollout JWT
 * with no role claim is therefore treated as viewer (read-only), not granted
 * blanket access. (See `roleHasAccess` in user-admin/schemas/user-admin.schema.ts.)
 *
 * Custom role ids also fail rank. When the route also declares
 * `@RequirePermission(...)`, a matching catalog string can still pass.
 * Built-in ranks cannot use that bypass — `@Roles` stays their floor even
 * when the catalog lists the same permission (admin has `fee:manage` but
 * still cannot hit a `@Roles('superadmin')` money write).
 *
 * Money approval (#3113, founder decision 2026-10-03). A route marked
 * `@MoneyApproval()` checks `withdraw:approve` against the caller's
 * database-authoritative role BEFORE rank, so rank alone cannot approve money
 * once `WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1`. With the flag on only holders
 * pass; with it off the route keeps the rank/permission rules below, plus the
 * built-in Accountant (see money-approval.ts).
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Optional() private readonly adminRoles?: AdminRoleService,
  ) {}

  canActivate(context: ExecutionContext): boolean | Promise<boolean> {
    const required = this.reflector.getAllAndOverride<AdminRole[] | undefined>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required || required.length === 0) return true;

    const request = context.switchToHttp().getRequest();
    const user = request['user'] as GuardedAdminUser | undefined;

    const moneyScope = this.reflector.getAllAndOverride<
      MoneyApprovalScope | undefined
    >(MONEY_APPROVAL_KEY, [context.getHandler(), context.getClass()]);
    // Switch off: main's rank/permission rules exactly, plus the built-in
    // Accountant. Only the Accountant needs the permission read then, so no
    // other role's approval depends on a database read it did not need before.
    if (
      moneyScope &&
      (isAccountantOnlyApproval() || user?.role === ACCOUNTANT_ROLE_ID)
    ) {
      const granted = this.adminRoles
        ? this.adminRoles.permissionsForRole(user?.role)
        : permissionsForAdminRole(user?.role);
      const decide = (catalog: string[]) =>
        this.decideMoneyApproval(
          context,
          required,
          request,
          user,
          moneyScope,
          catalog,
        );
      return Array.isArray(granted) ? decide(granted) : granted.then(decide);
    }

    return this.rankOrPermission(context, required, user);
  }

  /**
   * `catalog` comes from the role the auth guard just re-read from Mongo.
   * Signed `permissions` on the token, when present, can only narrow it: a
   * stale token must not keep a revoked approval alive.
   */
  private decideMoneyApproval(
    context: ExecutionContext,
    required: AdminRole[],
    request: object,
    user: GuardedAdminUser | undefined,
    scope: MoneyApprovalScope,
    catalog: readonly string[],
  ): boolean | Promise<boolean> {
    const attached = attachedPermissions(user);
    const holds =
      catalog.includes(MONEY_APPROVAL_PERMISSION) &&
      (!attached || attached.includes(MONEY_APPROVAL_PERMISSION));
    markMoneyApprover(request, holds);

    const strict = isAccountantOnlyApproval();
    // Flag on: every holder. Flag off: only the built-in Accountant is added,
    // so custom roles and every existing tier keep today's rules exactly.
    if (holds && (strict || user?.role === ACCOUNTANT_ROLE_ID)) return true;
    if (strict && scope === 'route') deny(MONEY_APPROVAL_FORBIDDEN_MESSAGE);
    // `handler` scope with the flag on: non-holders may still do the
    // non-money work the route allows today; the handler refuses the rest.
    return this.rankOrPermission(context, required, user);
  }

  private rankOrPermission(
    context: ExecutionContext,
    required: AdminRole[],
    user: GuardedAdminUser | undefined,
  ): boolean | Promise<boolean> {
    // Pass if the actual role meets at least ONE of the listed minimums.
    // `@Roles('approver')` means "approver or higher".
    if (required.some((role) => roleHasAccess(user?.role, role))) {
      return true;
    }

    const requiredPermissions = this.reflector.getAllAndOverride<
      string[] | undefined
    >(PERMISSIONS_KEY, [context.getHandler(), context.getClass()]);
    if (!requiredPermissions || requiredPermissions.length === 0) {
      deny();
    }

    if (isBuiltInAdminRole(user?.role)) {
      deny();
    }

    // #4262: custom roles cap at the approver floor. A `@Roles('superadmin')`
    // route stays Super Admin only even when the custom catalog lists the
    // matching permission (fee:manage / brands:manage / sponsor:manage).
    if (!required.every((role) => roleHasAccess('approver', role))) {
      deny();
    }

    const attached = attachedPermissions(user);
    if (attached) {
      if (hasEveryPermission(attached, requiredPermissions)) return true;
      deny();
    }

    // Stay synchronous when AdminRoleService is not injected so existing
    // `new RolesGuard(reflector)` specs keep throwing immediately.
    if (!this.adminRoles) {
      if (
        hasEveryPermission(
          permissionsForAdminRole(user?.role),
          requiredPermissions,
        )
      ) {
        return true;
      }
      deny();
    }

    return this.adminRoles.permissionsForRole(user?.role).then((granted) => {
      if (hasEveryPermission(granted, requiredPermissions)) return true;
      deny();
    });
  }
}
