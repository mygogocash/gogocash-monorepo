/**
 * The route manifest (migration program §5, "Routing files"): every API route
 * in the order Express tries them. It is generated from the booted route
 * inventory by `npm run audit:route-manifest -w gogocash-api`, and the
 * inventory spec fails when the committed file is out of date.
 *
 * An op is named "METHOD /path", the way the route inventory and the inbound
 * manifest spell a route. Paths are literal segments and `{param}` segments
 * only: the inventory refuses wildcards, optional segments and regex routes.
 *
 * v2 adds, on every row, what a Workers port of the op needs beyond routing:
 * the default status, the body and query inputs with their explicit pipes,
 * and the admin metadata AuthAdminGuard and RolesGuard read. Every v1 field
 * keeps its name and meaning, so a v1 reader (the gateway, the matcher,
 * owners and waves) reads a v2 manifest unchanged, and `parseRouteManifest`
 * still accepts a v1 manifest. A consumer of the v2 facts uses
 * `parseRouteManifestV2`, which refuses v1.
 */
export const ROUTE_MANIFEST_SCHEMA_V1 = "gogocash.api-route-manifest.v1";
export const ROUTE_MANIFEST_SCHEMA = "gogocash.api-route-manifest.v2";
export type RouteManifestSchema = typeof ROUTE_MANIFEST_SCHEMA_V1 | typeof ROUTE_MANIFEST_SCHEMA;

export type RouteClassification =
  | "public"
  | "authenticated"
  | "role-gated"
  | "partner-scoped"
  | "internal";

/** What MaintenanceGuard does to the route while maintenance mode is on. */
export type RouteMaintenance = "allow" | "refuse" | "clickout" | "exempt";

export interface RouteRateLimit {
  readonly window_ms: number;
  readonly max: number;
  /** An explicit shared bucket (`@RateLimit({ key })`), else per route. */
  readonly bucket: string | null;
  /** The per-client ceiling for a principal-keyed budget, if any. */
  readonly max_per_client: number | null;
}

export type RouteJsonValue =
  | null
  | boolean
  | number
  | string
  | readonly RouteJsonValue[]
  | { readonly [key: string]: RouteJsonValue };

/** A pipe declared on a handler parameter. Nest runs it after the global ValidationPipe. */
export interface RoutePipe {
  readonly name: string;
  /** The effective options of a pipe instance, or null for a pipe class run with its defaults. */
  readonly options: Readonly<Record<string, RouteJsonValue>> | null;
}

/** One `@Body()` or `@Query()` handler parameter. */
export interface RouteInput {
  /** `@Body('key')` / `@Query('key')`, or null when the parameter takes the whole object. */
  readonly key: string | null;
  /** The design type: the DTO class name, or a built-in such as String or Object. */
  readonly type: string | null;
  readonly pipes: readonly RoutePipe[];
}

export type RouteMoneyApproval = "route" | "handler";

/** What AuthAdminGuard and RolesGuard read, handler over class. */
export interface RouteAdmin {
  /** `@RequirePermission`: what a custom role needs when it fails `@Roles` rank. */
  readonly permissions: readonly string[];
  /** `@AdminMcpRead`. */
  readonly mcp_read: boolean;
  /** `@AdminMcpWrite`. */
  readonly mcp_write: boolean;
  /** `@AdminReadOperation`: a non-GET route that only reads. */
  readonly read_operation: boolean;
  /** `@AdminWriteOperation`: a GET route that writes. Wins over read_operation. */
  readonly write_operation: boolean;
  /** `@AdminNativeWriteCapability`, or null. */
  readonly native_write_capability: string | null;
  /** `@MoneyApproval`, or null. */
  readonly money_approval: RouteMoneyApproval | null;
  /**
   * Whether the route's RolesGuard was given AdminRoleService, so a custom
   * role's permissions come from `admin_roles`. Null without RolesGuard.
   */
  readonly role_service: boolean | null;
}

export interface RouteManifestRow {
  readonly op: string;
  readonly method: string;
  readonly path: string;
  /** Position in Express's router stack: the first matching route wins. */
  readonly registration_index: number;
  readonly controller: string;
  readonly handler: string;
  readonly classification: RouteClassification;
  readonly guards: readonly string[];
  readonly roles: readonly string[];
  /** The budget RateLimitGuard applies, or null without RateLimitGuard. */
  readonly rate_limit: RouteRateLimit | null;
  /** The handler verifies a signature over the raw body. */
  readonly raw_body: boolean;
  readonly maintenance: RouteMaintenance;
  /** v2: `@HttpCode`, else 201 for POST and 200 otherwise. Absent in v1. */
  readonly default_status?: number;
  /** v2: each `@Body()` parameter, in parameter order. Absent in v1. */
  readonly body?: readonly RouteInput[];
  /** v2: each `@Query()` parameter, in parameter order. Absent in v1. */
  readonly query?: readonly RouteInput[];
  /** v2: null exactly when AuthAdminGuard does not guard the route. Absent in v1. */
  readonly admin?: RouteAdmin | null;
}

export interface RouteManifestRowV2 extends RouteManifestRow {
  readonly default_status: number;
  readonly body: readonly RouteInput[];
  readonly query: readonly RouteInput[];
  readonly admin: RouteAdmin | null;
}

export interface RouteManifest {
  readonly schema: RouteManifestSchema;
  readonly routes: readonly RouteManifestRow[];
}

export interface RouteManifestV2 extends RouteManifest {
  readonly schema: typeof ROUTE_MANIFEST_SCHEMA;
  readonly routes: readonly RouteManifestRowV2[];
}

export class RouteManifestError extends Error {
  override readonly name = "RouteManifestError";
}

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "SEARCH"]);
const CLASSIFICATIONS = new Set<string>([
  "public",
  "authenticated",
  "role-gated",
  "partner-scoped",
  "internal",
]);
const MAINTENANCE = new Set<string>(["allow", "refuse", "clickout", "exempt"]);
const MONEY_APPROVAL = new Set<string>(["route", "handler"]);
const SAFE_METHODS = new Set<string>(["GET", "HEAD", "OPTIONS"]);
/** The roles `@Roles()` may name (api-route-inventory.ts ADMIN_ROLES). */
const ADMIN_ROLE_NAMES = new Set<string>(["viewer", "support", "approver", "superadmin"]);
/**
 * The guard names the route inventory generator records (api-route-inventory.ts GUARD_NAMES).
 * contract.spec.ts pins this list to the generator's table, so a new guard is added in both places.
 */
export const ROUTE_GUARD_NAMES: readonly string[] = [
  "AccesstradePostbackTokenGuard",
  "ApiKeyGuard",
  "AuthAdminGuard",
  "CategoryIntegrityReadinessGuard",
  "CrossmintAuthGuard",
  "DailyCheckinEnabledGuard",
  "FirebaseAuthGuard",
  "GoLinkPreviewSignInGuard",
  "InvolvePostbackTokenGuard",
  "MyCashbackLinkingClosedGuard",
  "OptimisePostbackTokenGuard",
  "OptionalFirebaseAuthGuard",
  "PartnerCredentialGuard",
  "PlayIntegrityGuard",
  "PolicyQaFailureInjectionGuard",
  "PolicyTransactionCapabilityGuard",
  "RateLimitGuard",
  "RolesGuard",
  "TermsAcceptanceGuard",
];
const KNOWN_GUARDS = new Set<string>(ROUTE_GUARD_NAMES);
const LITERAL_SEGMENT = /^[A-Za-z0-9._~%!$&'=@,;-]+$/;
const PARAM_SEGMENT = /^\{[A-Za-z0-9_]+\}$/;

function invalid(message: string): never {
  throw new RouteManifestError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringArray(value: unknown, where: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    return invalid(`${where}: expected an array of strings`);
  }
  return value;
}

/** True for "/" and for "/" followed by literal and `{param}` segments. */
export function isManifestPath(path: string): boolean {
  if (path === "/") return true;
  if (!path.startsWith("/") || path.endsWith("/")) return false;
  return path
    .slice(1)
    .split("/")
    .every((segment) => LITERAL_SEGMENT.test(segment) || PARAM_SEGMENT.test(segment));
}

function parseRateLimit(value: unknown, where: string): RouteRateLimit | null {
  if (value === null) return null;
  if (!isRecord(value)) return invalid(`${where}.rate_limit: expected an object or null`);
  const { window_ms, max, bucket, max_per_client } = value;
  if (!Number.isInteger(window_ms) || (window_ms as number) <= 0) {
    return invalid(`${where}.rate_limit.window_ms: expected a positive integer`);
  }
  if (!Number.isInteger(max) || (max as number) <= 0) {
    return invalid(`${where}.rate_limit.max: expected a positive integer`);
  }
  if (bucket !== null && typeof bucket !== "string") {
    return invalid(`${where}.rate_limit.bucket: expected a string or null`);
  }
  if (max_per_client !== null && (!Number.isInteger(max_per_client) || (max_per_client as number) <= 0)) {
    return invalid(`${where}.rate_limit.max_per_client: expected a positive integer or null`);
  }
  return {
    window_ms: window_ms as number,
    max: max as number,
    bucket,
    max_per_client: max_per_client as number | null,
  };
}

function isJsonValue(value: unknown): value is RouteJsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isRecord(value) && Object.values(value).every(isJsonValue);
}

function parsePipe(value: unknown, where: string): RoutePipe {
  if (!isRecord(value)) return invalid(`${where}: expected an object`);
  const { name, options } = value;
  if (typeof name !== "string" || name === "") return invalid(`${where}.name: expected a non-empty string`);
  if (options !== null && !(isRecord(options) && isJsonValue(options))) {
    return invalid(`${where}.options: expected a JSON object or null`);
  }
  return { name, options };
}

function parseInputs(value: unknown, where: string): RouteInput[] {
  if (!Array.isArray(value)) return invalid(`${where}: expected an array`);
  return value.map((input: unknown, position) => {
    const at = `${where}[${position}]`;
    if (!isRecord(input)) return invalid(`${at}: expected an object`);
    const { key, type, pipes } = input;
    if (key !== null && typeof key !== "string") return invalid(`${at}.key: expected a string or null`);
    if (type !== null && (typeof type !== "string" || type === "")) {
      return invalid(`${at}.type: expected a non-empty string or null`);
    }
    if (!Array.isArray(pipes)) return invalid(`${at}.pipes: expected an array`);
    return { key, type, pipes: pipes.map((pipe: unknown, index) => parsePipe(pipe, `${at}.pipes[${index}]`)) };
  });
}

function parseAdmin(value: unknown, guards: readonly string[], where: string): RouteAdmin | null {
  // The decorators only act through these guards, so the facts must be
  // present exactly when the guards are: a missing block on a guarded route
  // would read as "no restriction".
  if ((value !== null) !== guards.includes("AuthAdminGuard")) {
    return invalid(`${where}.admin: present exactly when AuthAdminGuard is`);
  }
  if (value === null) return null;
  if (!isRecord(value)) return invalid(`${where}.admin: expected an object or null`);
  const permissions = stringArray(value.permissions, `${where}.admin.permissions`);
  if (permissions.some((permission) => permission.trim() === "") || new Set(permissions).size !== permissions.length) {
    return invalid(`${where}.admin.permissions: expected unique non-blank strings`);
  }
  for (const flag of ["mcp_read", "mcp_write", "read_operation", "write_operation"] as const) {
    if (typeof value[flag] !== "boolean") return invalid(`${where}.admin.${flag}: expected a boolean`);
  }
  const capability = value.native_write_capability;
  if (capability !== null && (typeof capability !== "string" || capability === "")) {
    return invalid(`${where}.admin.native_write_capability: expected a non-empty string or null`);
  }
  const money = value.money_approval;
  if (money !== null && (typeof money !== "string" || !MONEY_APPROVAL.has(money))) {
    return invalid(`${where}.admin.money_approval: unsupported`);
  }
  const roleService = value.role_service;
  if (roleService !== null && typeof roleService !== "boolean") {
    return invalid(`${where}.admin.role_service: expected a boolean or null`);
  }
  if ((roleService !== null) !== guards.includes("RolesGuard")) {
    return invalid(`${where}.admin.role_service: present exactly when RolesGuard is`);
  }
  return {
    permissions,
    mcp_read: value.mcp_read as boolean,
    mcp_write: value.mcp_write as boolean,
    read_operation: value.read_operation as boolean,
    write_operation: value.write_operation as boolean,
    native_write_capability: capability,
    money_approval: money as RouteMoneyApproval | null,
    role_service: roleService,
  };
}

/** The v2 facts of one row. */
function parseRowV2(value: Record<string, unknown>, guards: readonly string[], where: string) {
  const status = value.default_status;
  if (!Number.isInteger(status) || (status as number) < 100 || (status as number) > 599) {
    return invalid(`${where}.default_status: expected an HTTP status`);
  }
  return {
    default_status: status as number,
    body: parseInputs(value.body, `${where}.body`),
    query: parseInputs(value.query, `${where}.query`),
    admin: parseAdmin(value.admin, guards, where),
  };
}

/**
 * The rules the route inventory generator applies to roles, guards and maintenance
 * (api-route-inventory.ts: normalizeRoles, classifyRouteSecurity, routeMaintenance),
 * re-checked here so a drifted or hand-edited manifest is refused rather than served.
 * A Worker takes `roles` straight into its guard.
 */
function checkRoleRules(
  where: string,
  row: {
    readonly method: string;
    readonly classification: RouteClassification;
    readonly guards: readonly string[];
    readonly roles: readonly string[];
    readonly maintenance: RouteMaintenance;
    readonly admin: RouteAdmin | null;
  },
): void {
  const { method, classification, guards, roles, maintenance, admin } = row;
  for (const guard of guards) {
    if (!KNOWN_GUARDS.has(guard)) invalid(`${where}.guards: unknown guard ${guard}`);
  }
  const hasAdminAuth = guards.includes("AuthAdminGuard");
  const hasRolesGuard = guards.includes("RolesGuard");
  if (new Set(roles).size !== roles.length) invalid(`${where}.roles: expected unique roles`);
  for (const role of roles) {
    if (!ADMIN_ROLE_NAMES.has(role)) invalid(`${where}.roles: unknown role ${role}`);
  }
  if (roles.length > 0 && (classification !== "role-gated" || !hasAdminAuth || !hasRolesGuard)) {
    invalid(`${where}.roles: only on a role-gated route guarded by AuthAdminGuard and RolesGuard`);
  }
  if (classification === "role-gated" && roles.length === 0) invalid(`${where}.roles: a role-gated route names a role`);
  if (hasRolesGuard && !hasAdminAuth) invalid(`${where}.guards: RolesGuard without AuthAdminGuard`);
  if (hasAdminAuth && classification !== "public" && roles.length === 0) {
    invalid(`${where}.roles: AuthAdminGuard without a role, on a route that is not public`);
  }
  // MaintenanceGuard refuses every write, so no write may be recorded as allowed in maintenance.
  const write = !SAFE_METHODS.has(method) || admin?.write_operation === true;
  if (write && maintenance === "allow") invalid(`${where}.maintenance: allow is only for a safe read`);
}

function parseRow(value: unknown, index: number, schema: RouteManifestSchema): RouteManifestRow {
  const where = `routes[${index}]`;
  if (!isRecord(value)) return invalid(`${where}: expected an object`);
  const { op, method, path, registration_index, controller, handler } = value;
  if (typeof method !== "string" || !METHODS.has(method)) return invalid(`${where}.method: unsupported`);
  if (typeof path !== "string" || !isManifestPath(path)) return invalid(`${where}.path: unsupported`);
  if (op !== `${method} ${path}`) return invalid(`${where}.op: must be "METHOD /path"`);
  if (registration_index !== index) {
    return invalid(`${where}.registration_index: rows must be in registration order`);
  }
  if (typeof controller !== "string" || typeof handler !== "string") {
    return invalid(`${where}: controller and handler must be strings`);
  }
  if (typeof value.classification !== "string" || !CLASSIFICATIONS.has(value.classification)) {
    return invalid(`${where}.classification: unsupported`);
  }
  if (typeof value.maintenance !== "string" || !MAINTENANCE.has(value.maintenance)) {
    return invalid(`${where}.maintenance: unsupported`);
  }
  if (typeof value.raw_body !== "boolean") return invalid(`${where}.raw_body: expected a boolean`);
  const guards = stringArray(value.guards, `${where}.guards`);
  const rateLimit = parseRateLimit(value.rate_limit, where);
  if ((rateLimit !== null) !== guards.includes("RateLimitGuard")) {
    return invalid(`${where}.rate_limit: present exactly when RateLimitGuard is`);
  }
  const classification = value.classification as RouteClassification;
  const roles = stringArray(value.roles, `${where}.roles`);
  const maintenance = value.maintenance as RouteMaintenance;
  const v2 = schema === ROUTE_MANIFEST_SCHEMA ? parseRowV2(value, guards, where) : null;
  if (v2) checkRoleRules(where, { method, classification, guards, roles, maintenance, admin: v2.admin });
  return {
    op,
    method,
    path,
    registration_index,
    controller,
    handler,
    classification,
    guards,
    roles,
    rate_limit: rateLimit,
    raw_body: value.raw_body,
    maintenance,
    ...(v2 ?? {}),
  };
}

/**
 * Validates an untrusted manifest (for example the committed JSON), v1 or v2.
 * A v2 manifest's rows carry the v2 facts; a v1 manifest's rows do not.
 */
export function parseRouteManifest(value: unknown): RouteManifest {
  if (!isRecord(value) || (value.schema !== ROUTE_MANIFEST_SCHEMA && value.schema !== ROUTE_MANIFEST_SCHEMA_V1)) {
    return invalid(`schema: expected ${ROUTE_MANIFEST_SCHEMA} or ${ROUTE_MANIFEST_SCHEMA_V1}`);
  }
  const schema = value.schema as RouteManifestSchema;
  if (!Array.isArray(value.routes) || value.routes.length === 0) {
    return invalid("routes: expected a non-empty array");
  }
  const routes = value.routes.map((row: unknown, index) => parseRow(row, index, schema));
  const ops = new Set(routes.map((route) => route.op));
  if (ops.size !== routes.length) invalid("routes: duplicate op");
  return { schema, routes };
}

/** Like `parseRouteManifest`, for a consumer of the v2 facts: a v1 manifest is refused. */
export function parseRouteManifestV2(value: unknown): RouteManifestV2 {
  if (!isRecord(value) || value.schema !== ROUTE_MANIFEST_SCHEMA) {
    return invalid(`schema: expected ${ROUTE_MANIFEST_SCHEMA}`);
  }
  return parseRouteManifest(value) as RouteManifestV2;
}
