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

function deny(): never {
  throw new ForbiddenException(FORBIDDEN_MESSAGE);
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
