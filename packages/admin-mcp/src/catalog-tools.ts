/**
 * Catalog tools: reach any admin page's API route listed in route-catalog.ts.
 *
 * - admin_catalog: find a route by area, kind or words.
 * - admin_read: call a read route; the result is scrubbed of personal data.
 * - admin_write: call a write route (writes switch + confirm: true, never
 *   against a production API).
 *
 * Money, access and outreach routes are not reachable here; they go through
 * the action tools (actions.ts), which need their own switch and a human
 * approval page.
 */
import { z } from "zod/v4";
import type { AdminMcpClient } from "./client.js";
import {
  ADMIN_ROUTE_CATALOG,
  findAdminRoute,
  isSensitiveRoute,
  pathParamNames,
  type AdminRoute,
  type AdminRouteKind,
} from "./route-catalog.js";
import { scrubPersonalData } from "./scrub.js";

export const CATALOG_LIMITS = {
  routeId: 64,
  search: 80,
  pathParam: 128,
  queryKeys: 20,
  queryKey: 40,
  queryValue: 200,
  bodyBytes: 16_384,
  resultBytes: 60_000,
  catalogPage: 60,
} as const;

const PATH_PARAM_VALUE = /^[A-Za-z0-9._:@-]{1,128}$/;
const QUERY_KEY = /^[A-Za-z0-9_.[\]-]{1,40}$/;
const ROUTE_ID = /^[a-z0-9_]{1,64}$/;
/** `.` and `..` would be resolved away by URL parsing and reach another route. */
const DOT_SEGMENT = /^\.+$/;
const utf8 = new TextEncoder();

function utf8Bytes(text: string): number {
  return utf8.encode(text).length;
}

/** The text the model gets back (tools.ts jsonResult serializes the same way). */
function modelText(payload: unknown): string {
  return JSON.stringify(payload, null, 2) ?? "";
}

export class CatalogInputError extends Error {}

const catalogInput = z
  .object({
    section: z.string().max(40).optional(),
    kind: z.enum(["read", "write", "money", "access", "outreach"]).optional(),
    search: z.string().max(CATALOG_LIMITS.search).optional(),
    page: z.number().int().min(1).optional(),
  })
  .strict();

const pathParamsInput = z
  .record(z.string(), z.union([z.string(), z.number()]))
  .optional();

const queryInput = z
  .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
  .optional();

const readInput = z
  .object({
    route: z.string().regex(ROUTE_ID),
    path_params: pathParamsInput,
    query: queryInput,
  })
  .strict();

const writeInput = z
  .object({
    route: z.string().regex(ROUTE_ID),
    path_params: pathParamsInput,
    body: z.record(z.string(), z.unknown()).optional(),
    confirm: z.literal(true),
  })
  .strict();

/** Where money, access and outreach routes go instead of admin_read / admin_write. */
const SENSITIVE_ROUTE_HINT =
  "reached only through admin_action_prepare, then a person approves it on the approval page";

function describeRoute(route: AdminRoute) {
  return {
    route: route.id,
    method: route.method,
    path: route.path,
    kind: route.kind,
    section: route.section,
    summary: route.summary,
    path_params: pathParamNames(route.path),
    ...(route.action ? { action: route.action } : {}),
  };
}

export function listCatalog(input: unknown) {
  const parsed = catalogInput.parse(input ?? {});
  const words = (parsed.search ?? "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const matches = ADMIN_ROUTE_CATALOG.filter((route) => {
    if (parsed.kind && route.kind !== parsed.kind) return false;
    if (parsed.section && route.section !== parsed.section) return false;
    if (words.length === 0) return true;
    const haystack =
      `${route.id} ${route.path} ${route.section} ${route.summary}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
  const page = parsed.page ?? 1;
  const start = (page - 1) * CATALOG_LIMITS.catalogPage;
  const sections = [...new Set(ADMIN_ROUTE_CATALOG.map((r) => r.section))].sort();
  return {
    total: matches.length,
    page,
    totalPages: Math.max(1, Math.ceil(matches.length / CATALOG_LIMITS.catalogPage)),
    routes: matches
      .slice(start, start + CATALOG_LIMITS.catalogPage)
      .map(describeRoute),
    sections,
    kinds: {
      read: "admin_read",
      write: "admin_write (writes switch, confirm: true)",
      money: SENSITIVE_ROUTE_HINT,
      access: SENSITIVE_ROUTE_HINT,
      outreach: SENSITIVE_ROUTE_HINT,
    } satisfies Record<AdminRouteKind, string>,
  };
}

/** Fill `:name` segments; every one must be given and look like an id. */
export function buildPath(
  route: AdminRoute,
  params: Record<string, string | number> | undefined,
): string {
  const names = pathParamNames(route.path);
  const given = params ?? {};
  for (const key of Object.keys(given)) {
    if (!names.includes(key)) {
      throw new CatalogInputError(`Unknown path parameter: ${key}`);
    }
  }
  return route.path
    .split("/")
    .map((segment) => {
      if (!segment.startsWith(":")) return segment;
      const name = segment.slice(1);
      const raw = given[name];
      const value = raw === undefined ? "" : String(raw);
      if (!PATH_PARAM_VALUE.test(value) || DOT_SEGMENT.test(value)) {
        throw new CatalogInputError(`Path parameter ${name} is missing or not an id.`);
      }
      return encodeURIComponent(value);
    })
    .join("/");
}

function buildQuery(
  query: Record<string, string | number | boolean> | undefined,
): string {
  if (!query) return "";
  const entries = Object.entries(query);
  if (entries.length > CATALOG_LIMITS.queryKeys) {
    throw new CatalogInputError("Too many query parameters.");
  }
  const params = new URLSearchParams();
  for (const [key, value] of entries) {
    if (!QUERY_KEY.test(key)) {
      throw new CatalogInputError(`Bad query parameter name: ${key}`);
    }
    const text = String(value);
    if (text.length > CATALOG_LIMITS.queryValue) {
      throw new CatalogInputError(`Query parameter ${key} is too long.`);
    }
    params.set(key, text);
  }
  const encoded = params.toString();
  return encoded ? `?${encoded}` : "";
}

/**
 * Keep the text the model receives under the byte budget, envelope and
 * truncation note included. Only `data` is cut; the envelope (route, done,
 * removed_fields) always survives so a finished write still says so.
 */
function boundResult(
  envelope: Record<string, unknown>,
  data: unknown,
): Record<string, unknown> {
  const full = { ...envelope, data };
  if (utf8Bytes(modelText(full)) <= CATALOG_LIMITS.resultBytes) return full;
  const compact = JSON.stringify(data) ?? "";
  const cut = (length: number) => ({
    ...envelope,
    truncated: true,
    note: "The result was too large. Ask for a smaller page or add filters.",
    preview: compact.slice(0, length),
  });
  let low = 0;
  let high = compact.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (utf8Bytes(modelText(cut(mid))) <= CATALOG_LIMITS.resultBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return cut(low);
}

/**
 * Sections whose write responses carry a member's own words or evidence
 * (missing-order claims: remarks, notes, evidence links; support threads:
 * message bodies). The model gets only
 * that the write was done and the record's status.
 */
const STATUS_ONLY_SECTIONS: ReadonlySet<string> = new Set([
  "missing-orders",
  "customer-inbox",
]);

function statusOf(response: unknown): string | null {
  if (response === null || typeof response !== "object") return null;
  const record = response as Record<string, unknown>;
  const inner =
    record.data !== null && typeof record.data === "object"
      ? (record.data as Record<string, unknown>)
      : record;
  return typeof inner.status === "string" ? inner.status.slice(0, 40) : null;
}

function routeOfKind(id: string, kinds: AdminRouteKind[]): AdminRoute {
  const route = findAdminRoute(id);
  if (!route) throw new CatalogInputError(`Unknown route: ${id}. Use admin_catalog.`);
  if (!kinds.includes(route.kind)) {
    if (isSensitiveRoute(route)) {
      throw new CatalogInputError(
        `${id} is a ${route.kind} route. It is ${SENSITIVE_ROUTE_HINT}.`,
      );
    }
    throw new CatalogInputError(
      route.kind === "read"
        ? `${id} is a read route. Use admin_read.`
        : `${id} changes data. Use admin_write.`,
    );
  }
  return route;
}

export async function catalogRead(
  client: AdminMcpClient,
  input: unknown,
): Promise<unknown> {
  const parsed = readInput.parse(input ?? {});
  const route = routeOfKind(parsed.route, ["read"]);
  const path = buildPath(route, parsed.path_params) + buildQuery(parsed.query);
  const body = await client.request(path);
  const { data, removed_fields } = scrubPersonalData(body);
  return boundResult({ route: route.id, removed_fields }, data);
}

export async function catalogWrite(
  client: AdminMcpClient,
  input: unknown,
): Promise<unknown> {
  const parsed = writeInput.parse(input ?? {});
  const route = routeOfKind(parsed.route, ["write"]);
  const path = buildPath(route, parsed.path_params);
  const body = JSON.stringify(parsed.body ?? {});
  if (utf8Bytes(body) > CATALOG_LIMITS.bodyBytes) {
    throw new CatalogInputError("The request body is too large.");
  }
  const response = await client.request(path, { method: route.method, body });
  if (STATUS_ONLY_SECTIONS.has(route.section)) {
    return { route: route.id, done: true, status: statusOf(response) };
  }
  const { data } = scrubPersonalData(response);
  return boundResult({ route: route.id, done: true }, data);
}
