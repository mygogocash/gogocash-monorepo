import { ConflictException, UnauthorizedException } from '@nestjs/common';
import type { AdminRole } from '../user-admin/schemas/user-admin.schema';

export type AdminActor = Readonly<{
  id: string;
  label: string;
  role?: string;
  /**
   * The admin's sign-in email as AuthAdminGuard read it from the database.
   * Set only by `requireMoneyApprovalActor`, for the two-person approval rule
   * (#3113): an admin may not take a money decision on their own member
   * account.
   */
  email?: string;
}>;

type AdminJwtClaims = {
  sub?: unknown;
  username?: unknown;
  email?: unknown;
  role?: unknown;
};

const nonEmptyClaim = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

/**
 * Resolve audit identity only from claims populated by AuthAdminGuard.
 * Mutations fail closed when a legacy/malformed token has no stable subject.
 */
export function requireAdminActor(request: unknown): AdminActor {
  const claims =
    typeof request === 'object' && request !== null && 'user' in request
      ? ((request as { user?: unknown }).user as AdminJwtClaims | undefined)
      : undefined;
  const id = nonEmptyClaim(claims?.sub);
  if (!id) {
    throw new UnauthorizedException(
      'Your admin session is missing an identity. Please sign in again.',
    );
  }

  const role = nonEmptyClaim(claims?.role) as AdminRole | undefined;

  return {
    id,
    label:
      nonEmptyClaim(claims?.username) ?? nonEmptyClaim(claims?.email) ?? id,
    ...(role ? { role } : {}),
  };
}

/**
 * #3106: the acting admin when the token names one, else undefined. For
 * saves that record who saved without refusing a session that has no
 * stable subject.
 */
export function optionalAdminActor(request: unknown): AdminActor | undefined {
  try {
    return requireAdminActor(request);
  } catch {
    return undefined;
  }
}

/**
 * `requireAdminActor` plus the database-authoritative admin email, for the
 * withdrawal money decisions (approve, mark paid, record returned) that must
 * be taken by someone other than the requesting member (#3113).
 */
export function requireMoneyApprovalActor(request: unknown): AdminActor {
  const actor = requireAdminActor(request);
  const claims =
    typeof request === 'object' && request !== null && 'user' in request
      ? ((request as { user?: unknown }).user as AdminJwtClaims | undefined)
      : undefined;
  const email = nonEmptyClaim(claims?.email);
  return email ? { ...actor, email } : actor;
}

const ADMIN_ACTOR_PRECONDITION_FAILED = 'ADMIN_ACTOR_PRECONDITION_FAILED';

/**
 * The money grants' reviewed-actor check, moved unchanged from
 * withdraw.controller.ts (#3504 S1): the `X-Expected-Admin-Id` header must be
 * the signed-in admin's id, else 409 `ADMIN_ACTOR_PRECONDITION_FAILED` and the
 * service is never called. Create Reward, the quest rank prize and the reward
 * list call it.
 */
export function assertExpectedAdminActor(
  expectedActorIdRaw: string | undefined,
  authenticatedActorId: string,
): void {
  const expectedActorId = String(expectedActorIdRaw ?? '').trim();
  if (
    !expectedActorId ||
    expectedActorId.length > 128 ||
    expectedActorId !== authenticatedActorId
  ) {
    throw new ConflictException({
      code: ADMIN_ACTOR_PRECONDITION_FAILED,
      message:
        'The signed-in admin changed after this reward was reviewed. Review it again before submitting.',
    });
  }
}
