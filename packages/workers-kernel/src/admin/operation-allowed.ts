import { NestHttpException } from "./nest-exception.ts";

/**
 * AuthAdminGuard.assertOperationAllowed (apps/api/src/admin/jwt-auth-admin.guard.ts:251-339)
 * and the native write capability gate it calls
 * (apps/api/src/admin/admin-native-write-capability.ts). The guard runs it
 * last, after request.user is set, and before RolesGuard.
 */

export const ADMIN_MCP_READ_NOT_ALLOWLISTED = "This admin MCP read is not allowlisted.";
export const ADMIN_NATIVE_WRITES_DISABLED = "Native admin writes are currently disabled.";
export const ADMIN_NATIVE_WRITE_NOT_APPROVED = "This native admin write has not been approved for this environment.";
export const ADMIN_MCP_WRITES_DISABLED = "Admin MCP writes are currently disabled.";
export const ADMIN_MCP_WRITE_NOT_ALLOWLISTED = "This admin MCP write is not allowlisted.";

/**
 * The codes ride in the exception body, but none is in the filter's
 * ALLOWED_ERROR_CODES, so the client body is `{statusCode, message, path}`.
 */
export const ADMIN_MCP_READ_NOT_ALLOWLISTED_CODE = "ADMIN_MCP_READ_NOT_ALLOWLISTED";
export const ADMIN_NATIVE_WRITES_DISABLED_CODE = "ADMIN_NATIVE_WRITES_DISABLED";
export const ADMIN_NATIVE_WRITE_NOT_APPROVED_CODE = "ADMIN_NATIVE_WRITE_NOT_APPROVED";
export const ADMIN_MCP_WRITES_DISABLED_CODE = "ADMIN_MCP_WRITES_DISABLED";
export const ADMIN_MCP_WRITE_NOT_ALLOWLISTED_CODE = "ADMIN_MCP_WRITE_NOT_ALLOWLISTED";

export interface AdminWriteEnv {
  ADMIN_NATIVE_WRITES_ENABLED?: string;
  ADMIN_NATIVE_WRITE_CAPABILITIES?: string;
  ADMIN_MCP_WRITES_ENABLED?: string;
}

/** The handler's (or controller's) admin operation metadata. */
export interface AdminOperationMarks {
  /** @AdminReadOperation(): a non-GET route that only reads. */
  readonly adminRead?: boolean;
  /** @AdminWriteOperation(): wins over the verb and over adminRead. */
  readonly adminWrite?: boolean;
  /** @AdminMcpRead() */
  readonly mcpRead?: boolean;
  /** @AdminMcpWrite() */
  readonly mcpWrite?: boolean;
  /** @AdminNativeWriteCapability(name) */
  readonly nativeCapability?: string;
}

// ---------------------------------------------------------------------------
// Native write capability (admin-native-write-capability.ts)

/** Every capability an API handler may declare (ADMIN_NATIVE_WRITE_CAPABILITIES). */
export const ADMIN_NATIVE_WRITE_CAPABILITIES = {
  CASHBACK_RESOLVE: "cashback.resolve",
  POINT_GRANT: "point.grant",
  AUTH_PROVIDER_AVAILABILITY_WRITE: "auth.provider_availability",
  MARKET_AVAILABILITY_WRITE: "market.availability",
  APP_CHROME_WRITE: "market.app_chrome",
  HOME_LAYOUT_WRITE: "market.home_layout",
  COUNTRY_CREATE: "market.country_create",
  TRACKING_LIVENESS_WRITE: "tracking.liveness",
  PRODUCT_ACCESS_WRITE: "product.access",
  SUPPORT_INBOX_SEND: "support.inbox_send",
} as const;

export type AdminNativeWriteApproval = Readonly<{
  capability: string;
  screenRoute: string;
  approvedAt: string;
  approvedBy: string;
  evidence: string;
}>;

/**
 * Deliberately empty, as in the API: no native write has been approved, so
 * every native write is refused whatever the environment says. Adding an
 * entry is a reviewed release change in the API first; the spec pins this to
 * the API's list.
 */
export const ADMIN_NATIVE_WRITE_APPROVALS: readonly AdminNativeWriteApproval[] = [];

/** isAdminNativeWritesEnabled: exactly "true". */
export function isAdminNativeWritesEnabled(env: AdminWriteEnv): boolean {
  return env.ADMIN_NATIVE_WRITES_ENABLED === "true";
}

/** isAdminMcpWritesEnabled: exactly "true". */
export function isAdminMcpWritesEnabled(env: AdminWriteEnv): boolean {
  return env.ADMIN_MCP_WRITES_ENABLED === "true";
}

export function configuredAdminNativeWriteCapabilities(env: AdminWriteEnv): ReadonlySet<string> {
  return new Set(
    String(env.ADMIN_NATIVE_WRITE_CAPABILITIES ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
}

/** Switch on, named by a committed approval, and enabled by the environment allowlist. */
export function isAdminNativeWriteCapabilityApproved(
  capabilityRaw: string | undefined,
  env: AdminWriteEnv,
  approvals: readonly AdminNativeWriteApproval[] = ADMIN_NATIVE_WRITE_APPROVALS,
): boolean {
  const capability = (capabilityRaw ?? "").trim();
  if (!capability) return false;
  return (
    isAdminNativeWritesEnabled(env) &&
    approvals.some((approval) => approval.capability === capability) &&
    configuredAdminNativeWriteCapabilities(env).has(capability)
  );
}

// ---------------------------------------------------------------------------
// assertOperationAllowed

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Write metadata wins over both the verb and a read annotation. */
export function isAdminReadOnlyOperation(method: string, marks: AdminOperationMarks): boolean {
  return marks.adminWrite !== true && (SAFE_METHODS.has(method.toUpperCase()) || marks.adminRead === true);
}

function refuse(code: string, message: string): NestHttpException {
  return new NestHttpException({ statusCode: 403, code, message }, 403);
}

/**
 * Returns when the session channel may run the operation; throws the guard's
 * 403 otherwise. A web session is never refused here.
 */
export function assertOperationAllowed(
  method: string,
  channel: "web" | "native" | "mcp",
  marks: AdminOperationMarks,
  env: AdminWriteEnv,
  approvals: readonly AdminNativeWriteApproval[] = ADMIN_NATIVE_WRITE_APPROVALS,
): void {
  const readOnly = isAdminReadOnlyOperation(method, marks);

  if (channel === "mcp" && readOnly && marks.mcpRead !== true) {
    throw refuse(ADMIN_MCP_READ_NOT_ALLOWLISTED_CODE, ADMIN_MCP_READ_NOT_ALLOWLISTED);
  }
  if (channel === "native" && !readOnly && !isAdminNativeWritesEnabled(env)) {
    throw refuse(ADMIN_NATIVE_WRITES_DISABLED_CODE, ADMIN_NATIVE_WRITES_DISABLED);
  }
  if (channel === "native" && !readOnly && !isAdminNativeWriteCapabilityApproved(marks.nativeCapability, env, approvals)) {
    throw refuse(ADMIN_NATIVE_WRITE_NOT_APPROVED_CODE, ADMIN_NATIVE_WRITE_NOT_APPROVED);
  }
  if (channel === "mcp" && !readOnly && !isAdminMcpWritesEnabled(env)) {
    throw refuse(ADMIN_MCP_WRITES_DISABLED_CODE, ADMIN_MCP_WRITES_DISABLED);
  }
  if (channel === "mcp" && !readOnly && marks.mcpWrite !== true) {
    throw refuse(ADMIN_MCP_WRITE_NOT_ALLOWLISTED_CODE, ADMIN_MCP_WRITE_NOT_ALLOWLISTED);
  }
}
