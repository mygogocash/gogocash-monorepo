import type { Request } from 'express';

/**
 * The principal `FirebaseAuthGuard` attaches to `request.user`.
 *
 * Derived from the guard, not from the token shapes callers wish they had:
 * - Backend-JWT path: every verified access-token claim (`generateToken`
 *   signs `userId`, `firebaseId`, `session_version`, plus `iat`/`exp`), then
 *   `sub` and `userId` overwritten with the trimmed, non-empty subject.
 * - Firebase ID-token path (fresh or cached): exactly `sub`, `userId` and
 *   `firebaseId`.
 *
 * So `sub` and `userId` are always a non-empty Mongo user id string. Nothing
 * else is guaranteed on both paths — in particular there is no `email`.
 */
interface AuthenticatedUser {
  sub: string;
  userId: string;
  firebaseId?: string;
  session_version?: number;
  [claim: string]: unknown;
}

/** Request on a route guarded by `FirebaseAuthGuard`. */
export interface AuthenticatedRequest extends Request {
  user: AuthenticatedUser;
}

/**
 * The principal `AuthAdminGuard` attaches to `request.user`: the verified admin
 * JWT claims, with identity and authorization fields overwritten from the
 * `user_admin` row read on every request.
 */
interface AuthenticatedAdmin {
  sub: string;
  email?: string;
  username?: string;
  role?: string;
  session_version: number;
  scope?: unknown;
  [claim: string]: unknown;
}

/** Request on a route guarded by `AuthAdminGuard`. */
export interface AdminAuthenticatedRequest extends Request {
  user: AuthenticatedAdmin;
}
