import type {
  ApiRouteInventory,
  ApiRouteInventoryRow,
} from './api-route-inventory';

/**
 * The route manifest the Cloudflare gateway routes by (migration program §5,
 * packages/api-contract/route-manifest.json): every route in the order
 * Express tries them, with the facts a Workers port must reproduce. It
 * carries no source revision, so it changes only when a route or its facts
 * do; the api-route-inventory spec fails when the committed file is stale.
 *
 * packages/api-contract validates it (parseRouteManifest) and owns the
 * matcher; this side only projects the booted inventory.
 */
// v2 (migration W1 admin API): every row also carries default_status, its
// body and query inputs, and the admin metadata the guards read. A v1 row is
// a v2 row with those fields left out.
export const ROUTE_MANIFEST_SCHEMA = 'gogocash.api-route-manifest.v2' as const;

export type RouteManifestRow = Pick<
  ApiRouteInventoryRow,
  | 'method'
  | 'path'
  | 'registration_index'
  | 'controller'
  | 'handler'
  | 'classification'
  | 'guards'
  | 'roles'
  | 'rate_limit'
  | 'raw_body'
  | 'maintenance'
  | 'default_status'
  | 'body'
  | 'query'
  | 'admin'
> & { op: string };

export interface RouteManifest {
  schema: typeof ROUTE_MANIFEST_SCHEMA;
  routes: RouteManifestRow[];
}

export function buildRouteManifest(
  inventory: ApiRouteInventory,
): RouteManifest {
  const routes = [...inventory.routes]
    .sort((a, b) => a.registration_index - b.registration_index)
    .map((route) => ({
      op: `${route.method} ${route.path}`,
      method: route.method,
      path: route.path,
      registration_index: route.registration_index,
      controller: route.controller,
      handler: route.handler,
      classification: route.classification,
      guards: [...route.guards],
      roles: [...route.roles],
      rate_limit: route.rate_limit === null ? null : { ...route.rate_limit },
      raw_body: route.raw_body,
      maintenance: route.maintenance,
      default_status: route.default_status,
      body: structuredClone(route.body),
      query: structuredClone(route.query),
      admin: structuredClone(route.admin),
    }));
  return { schema: ROUTE_MANIFEST_SCHEMA, routes };
}

/** One route per line, so a route change is a one-line diff. */
export function formatRouteManifest(manifest: RouteManifest): string {
  const rows = manifest.routes.map((route) => `    ${JSON.stringify(route)}`);
  return `{\n  "schema": ${JSON.stringify(manifest.schema)},\n  "routes": [\n${rows.join(',\n')}\n  ]\n}\n`;
}
