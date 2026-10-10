import { verifyNestHs } from "./hs-jwt.ts";

/**
 * The checks the API's guards run on a verified HS token before their first
 * database read, ported line by line, with the API's own 401 messages. Each
 * function ends where the guard would read the database and says what it
 * would read (`needs`), so a Worker can finish the decision once it has that
 * data (from the bridge's read-models), or hand the request to Nest.
 *
 * Sources: apps/api/src/auth/firebase-auth.guard.ts (member access),
 * apps/api/src/auth/auth.service.ts refreshSession and verifyTempToken,
 * apps/api/src/admin/jwt-auth-admin.guard.ts (admin access) and
 * apps/api/src/admin/session/admin-{native,mcp}-session.ts.
 */

export const MEMBER_EXPIRED = "Your session has expired. Please sign in again.";
export const MEMBER_MISSING_TOKEN = "Missing token";
export const REFRESH_INVALID = "Invalid or expired refresh token";
export const TEMP_INVALID = "Invalid or expired temporary token";
export const ADMIN_TOKEN_NOT_FOUND = "token not found";
export const ADMIN_EXPIRED = "Your admin session has expired. Please sign in again.";
export const ADMIN_INVALID = "Your admin session is no longer valid. Please sign in again.";
export const ADMIN_NATIVE_OFF = "Native admin sessions are currently disabled or expired.";
export const ADMIN_MCP_OFF = "Admin MCP sessions are currently disabled or expired.";

export type Unauthorized = { readonly decision: "unauthorized"; readonly status: 401; readonly message: string };

const unauthorized = (message: string): Unauthorized => ({ decision: "unauthorized", status: 401, message });

type Claims = Record<string, unknown>;

/** firebase-auth.guard.ts readSessionVersion: anything but a safe integer >= 0 reads as 0. */
export function readSessionVersion(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/** bson's ObjectId.isValid for a string: 24 hex digits. */
export function isObjectIdHex(value: string): boolean {
  return /^[0-9a-fA-F]{24}$/.test(value);
}

// ---------------------------------------------------------------------------
// Member access (FirebaseAuthGuard, path 1)

export type MemberAccessDecision =
  | Unauthorized
  /** Not a backend token (or a falsy payload): the guard tries Firebase next. */
  | { readonly decision: "firebase_path"; readonly token: string }
  | {
      readonly decision: "needs_db";
      /** users.findOne({_id: userId}, {disabled, session_version}); 401 when missing or disabled. */
      readonly needs: "users.session_version";
      readonly userId: string;
      /** Must equal the user's session_version (readSessionVersion on both sides). */
      readonly sessionVersion: number;
      readonly claims: Claims;
    };

export async function verifyMemberAccess(
  authorization: string | null | undefined,
  jwtSecret: string,
  nowMs: number = Date.now(),
): Promise<MemberAccessDecision> {
  // `authorization?.split(' ')`: the first two space-separated fields only.
  const [type, token] = authorization?.split(" ") ?? [];
  if (type !== "Bearer" || !token) return unauthorized(MEMBER_MISSING_TOKEN);

  const verified = await verifyNestHs(token, jwtSecret, nowMs);
  if (!verified.ok || !verified.payload) return { decision: "firebase_path", token };
  const claims = verified.payload as Claims;

  if (claims.typ !== undefined && claims.typ !== null) return unauthorized(MEMBER_EXPIRED);
  const subject = typeof claims.userId === "string" ? claims.userId.trim() : "";
  if (!subject) return unauthorized(MEMBER_EXPIRED);
  return {
    decision: "needs_db",
    needs: "users.session_version",
    userId: subject,
    sessionVersion: readSessionVersion(claims.session_version),
    claims: { ...claims, sub: subject, userId: subject },
  };
}

// ---------------------------------------------------------------------------
// Member refresh (AuthService.refreshSession) and the OTP temp token

export type RefreshDecision =
  | Unauthorized
  | {
      readonly decision: "needs_db";
      /** new ObjectId(userId) (401 if invalid), then the user row: disabled and session_version. */
      readonly needs: "users.refresh";
      readonly userId: unknown;
      readonly sessionVersion: number;
    };

export async function verifyMemberRefresh(refreshToken: string, jwtSecret: string, nowMs: number = Date.now()): Promise<RefreshDecision> {
  const verified = await verifyNestHs(refreshToken, jwtSecret, nowMs);
  if (!verified.ok) return unauthorized(REFRESH_INVALID);
  const claims = verified.payload as Claims;
  if (claims.typ !== "refresh" || !claims.userId) return unauthorized(REFRESH_INVALID);
  return { decision: "needs_db", needs: "users.refresh", userId: claims.userId, sessionVersion: readSessionVersion(claims.session_version) };
}

export type TempTokenDecision = Unauthorized | { readonly decision: "ok"; readonly email: unknown };

/** AuthService.verifyTempToken: stateless; only `type === 'otp_verified'` is checked. */
export async function verifyOtpTempToken(token: string, jwtSecret: string, nowMs: number = Date.now()): Promise<TempTokenDecision> {
  const verified = await verifyNestHs(token, jwtSecret, nowMs);
  if (!verified.ok) return unauthorized(TEMP_INVALID);
  const claims = verified.payload as Claims;
  if (claims.type !== "otp_verified") return unauthorized(TEMP_INVALID);
  return { decision: "ok", email: claims.email };
}

// ---------------------------------------------------------------------------
// Admin access (AuthAdminGuard)

const GENERATION_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

/** adminNativeSessionGeneration / adminMcpSessionGeneration. */
export function sessionGeneration(raw: string | undefined): string | null {
  const generation = String(raw ?? "").trim();
  return GENERATION_PATTERN.test(generation) ? generation : null;
}

export interface AdminSessionEnv {
  ADMIN_NATIVE_SESSION_ENABLED?: string;
  ADMIN_NATIVE_SESSION_GENERATION?: string;
  ADMIN_MCP_SESSION_ENABLED?: string;
  ADMIN_MCP_SESSION_GENERATION?: string;
}

export type AdminAccessDecision =
  | Unauthorized
  | {
      readonly decision: "needs_db";
      /** useradmins by _id (503 on a read error, 401 when missing), then session_version equality. */
      readonly needs: "useradmins.session_version";
      readonly adminId: string;
      readonly channel: "web" | "native" | "mcp";
      /**
       * Must strictly equal the admin's session_version ?? 0. Null when the
       * token's value can never match (not a safe integer >= 0): the guard
       * still reads the admin first, so a read error is 503 and only then 401.
       */
      readonly sessionVersion: number | null;
      readonly claims: Claims;
    };

export async function verifyAdminAccess(
  authorization: string | null | undefined,
  adminSecret: string,
  env: AdminSessionEnv,
  nowMs: number = Date.now(),
): Promise<AdminAccessDecision> {
  if (!authorization || !authorization.startsWith("Bearer ")) return unauthorized(ADMIN_TOKEN_NOT_FOUND);
  const verified = await verifyNestHs(authorization.substring(7), adminSecret, nowMs);
  if (!verified.ok) return unauthorized(ADMIN_EXPIRED);
  const claims = verified.payload as Claims;

  if (claims.typ !== "admin_access") return unauthorized(ADMIN_INVALID);
  const channel = claims.session_channel;
  if (channel !== "web" && channel !== "native" && channel !== "mcp") return unauthorized(ADMIN_INVALID);
  if (channel === "native") {
    const generation = sessionGeneration(env.ADMIN_NATIVE_SESSION_GENERATION);
    const enabled = env.ADMIN_NATIVE_SESSION_ENABLED === "true" && generation !== null;
    if (!enabled || typeof claims.session_generation !== "string" || claims.session_generation !== generation) {
      return unauthorized(ADMIN_NATIVE_OFF);
    }
  }
  if (channel === "mcp") {
    const generation = sessionGeneration(env.ADMIN_MCP_SESSION_GENERATION);
    const enabled = env.ADMIN_MCP_SESSION_ENABLED === "true" && generation !== null;
    if (!enabled || typeof claims.session_generation !== "string" || claims.session_generation !== generation) {
      return unauthorized(ADMIN_MCP_OFF);
    }
  }

  const subject = typeof claims.sub === "string" ? claims.sub.trim() : String(claims.sub ?? "");
  if (!isObjectIdHex(subject)) return unauthorized(ADMIN_INVALID);

  const raw = claims.session_version ?? 0;
  const sessionVersion = typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  return { decision: "needs_db", needs: "useradmins.session_version", adminId: subject, channel, sessionVersion, claims };
}
