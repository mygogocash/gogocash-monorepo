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

export class CatalogInputError extends Error {}

const catalogInput = z
  .object({
    section: z.string().max(40).optional(),
    kind: z.enum(["read", "write", "money", "access", "outreach"]).optional(),
    search: z.string().max(CATALOG_LIMITS.search).optional(),
    page: z.coerce.number().int().min(1).optional(),
  })
  .strict();

const pathParamsInput = z
  .record(z.string(), z.union([z.string(), z.number()]))
  .optional();

const queryInput = z
  .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
  .optional();

export const readInput = z
  .object({
    route: z.string().regex(ROUTE_ID),
    path_params: pathParamsInput,
    query: queryInput,
  })
  .strict();

export const writeInput = z
  .object({
    route: z.string().regex(ROUTE_ID),
    path_params: pathParamsInput,
    body: z.record(z.string(), z.unknown()).optional(),
    confirm: z.literal(true),
  })
  .strict();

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
      money: "admin_action_prepare, then a person approves on the approval page",
      access: "admin_action_prepare, then a person approves on the approval page",
      outreach: "admin_action_prepare, then a person approves on the approval page",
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
      if (!PATH_PARAM_VALUE.test(value)) {
        throw new CatalogInputError(`Path parameter ${name} is missing or not an id.`);
      }
      return encodeURIComponent(value);
    })
    .join("/");
}

export function buildQuery(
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

/** Keep a result small enough for the model; say so when it was cut. */
export function boundResult(payload: unknown): unknown {
  const text = JSON.stringify(payload);
  if (text === undefined || text.length <= CATALOG_LIMITS.resultBytes) {
    return payload;
  }
  return {
    truncated: true,
    note: "The result was too large. Ask for a smaller page or add filters.",
    preview: text.slice(0, CATALOG_LIMITS.resultBytes),
  };
}

function routeOfKind(id: string, kinds: AdminRouteKind[]): AdminRoute {
  const route = findAdminRoute(id);
  if (!route) throw new CatalogInputError(`Unknown route: ${id}. Use admin_catalog.`);
  if (!kinds.includes(route.kind)) {
    if (isSensitiveRoute(route)) {
      throw new CatalogInputError(
        `${id} is a ${route.kind} route. Use admin_action_prepare; a person must approve it.`,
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
  return boundResult({ route: route.id, removed_fields, data });
}

export async function catalogWrite(
  client: AdminMcpClient,
  input: unknown,
): Promise<unknown> {
  const parsed = writeInput.parse(input ?? {});
  const route = routeOfKind(parsed.route, ["write"]);
  const path = buildPath(route, parsed.path_params);
  const body = JSON.stringify(parsed.body ?? {});
  if (body.length > CATALOG_LIMITS.bodyBytes) {
    throw new CatalogInputError("The request body is too large.");
  }
  const response = await client.request(path, { method: route.method, body });
  const { data } = scrubPersonalData(response);
  return boundResult({ route: route.id, done: true, data });
}
