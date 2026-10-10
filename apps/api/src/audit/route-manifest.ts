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
export const ROUTE_MANIFEST_SCHEMA = 'gogocash.api-route-manifest.v1' as const;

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
    }));
  return { schema: ROUTE_MANIFEST_SCHEMA, routes };
}

/** One route per line, so a route change is a one-line diff. */
export function formatRouteManifest(manifest: RouteManifest): string {
  const rows = manifest.routes.map((route) => `    ${JSON.stringify(route)}`);
  return `{\n  "schema": ${JSON.stringify(manifest.schema)},\n  "routes": [\n${rows.join(',\n')}\n  ]\n}\n`;
}
