/**
 * The route manifest (migration program §5, "Routing files"): every API route
 * in the order Express tries them. It is generated from the booted route
 * inventory by `npm run audit:route-manifest -w gogocash-api`, and the
 * inventory spec fails when the committed file is out of date.
 *
 * An op is named "METHOD /path", the way the route inventory and the inbound
 * manifest spell a route. Paths are literal segments and `{param}` segments
 * only: the inventory refuses wildcards, optional segments and regex routes.
 */
export const ROUTE_MANIFEST_SCHEMA = "gogocash.api-route-manifest.v1";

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
}

export interface RouteManifest {
  readonly schema: typeof ROUTE_MANIFEST_SCHEMA;
  readonly routes: readonly RouteManifestRow[];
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

function parseRow(value: unknown, index: number): RouteManifestRow {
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
  return {
    op,
    method,
    path,
    registration_index,
    controller,
    handler,
    classification: value.classification as RouteClassification,
    guards,
    roles: stringArray(value.roles, `${where}.roles`),
    rate_limit: rateLimit,
    raw_body: value.raw_body,
    maintenance: value.maintenance as RouteMaintenance,
  };
}

/** Validates an untrusted manifest (for example the committed JSON). */
export function parseRouteManifest(value: unknown): RouteManifest {
  if (!isRecord(value) || value.schema !== ROUTE_MANIFEST_SCHEMA) {
    return invalid(`schema: expected ${ROUTE_MANIFEST_SCHEMA}`);
  }
  if (!Array.isArray(value.routes) || value.routes.length === 0) {
    return invalid("routes: expected a non-empty array");
  }
  const routes = value.routes.map(parseRow);
  const ops = new Set(routes.map((route) => route.op));
  if (ops.size !== routes.length) invalid("routes: duplicate op");
  return { schema: ROUTE_MANIFEST_SCHEMA, routes };
}
