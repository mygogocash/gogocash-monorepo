/**
 * Runtime half of the parallel-run control.
 *
 * resolveScreenTarget() decides where a route should be served from, but a
 * decision nobody consults is a paragraph, not a control — the money-path
 * screens rendered natively for weeks while every document said they resolved
 * to web. This module is the production caller: the root layout asks it about
 * every route, so a new route file cannot forget the gate.
 */
import { PUBLIC_ROUTES } from "@admin/auth/routeAccess";
import {
  resolveAdminWebBaseUrl,
  resolveAdminWebRouteUrl,
} from "@admin/config/adminAppConfig";
import { approvedRoutes } from "./parallelRunApprovals";
import { resolveScreenTarget } from "./screenRegistry";

export type MigrationGateVerdict =
  { kind: "native" } | { kind: "web"; reason: string; pattern: string };

/**
 * Rebuild the registry route pattern from expo-router segments.
 *
 * useSegments() preserves bracket segments (["withdraw", "[id]"]), so the
 * result matches SCREEN_REGISTRY keys exactly. usePathname() would hand back
 * the resolved path (/withdraw/abc123), which misses every dynamic route and
 * silently falls into the "not in the migration registry" branch — a wrong
 * answer that looks like a safe one.
 */
export function routePatternFromSegments(segments: readonly string[]): string {
  const visible = segments.filter((segment) => !segment.startsWith("("));
  return visible.length === 0 ? "/" : `/${visible.join("/")}`;
}

/**
 * The approvals set defaults to approvedRoutes() so the production caller
 * CANNOT forget to pass it — an options-less resolveScreenTarget() call treats
 * every money-path route as unapproved regardless of what the approvals file
 * says. Tests inject their own set.
 */
export function resolveMigrationGate(
  segments: readonly string[],
  approvals: ReadonlySet<string> = approvedRoutes(),
): MigrationGateVerdict {
  const pattern = routePatternFromSegments(segments);
  if (PUBLIC_ROUTES.has(pattern)) return { kind: "native" };

  const target = resolveScreenTarget(pattern, {
    parallelRunApproved: approvals,
  });
  return target.target === "native"
    ? { kind: "native" }
    : { kind: "web", pattern, reason: target.reason };
}

/**
 * Where the matching environment's web admin serves this path. Development
 * and preview builds must never hand an operator to production. No session
 * material is added; the operator authenticates with the web admin itself.
 */
export function webAdminUrl(
  path: string,
  baseUrl: string = resolveAdminWebBaseUrl(),
): string {
  return resolveAdminWebRouteUrl(path, baseUrl);
}
