import type { RouteManifestRow } from "./manifest.ts";

/** The Workers that serve ops. gogocash-ingress is not built, so it is not listed. */
export const OWNER_WORKERS = ["admin-api", "customer-api"] as const;
export type OwnerWorker = (typeof OWNER_WORKERS)[number];

/**
 * Ingress guards (approved program §3, gogocash-ingress): postbacks, partner
 * credentials and API keys. Their ops belong to the ingress Worker, which is
 * not built, so no customer or admin Worker serves them.
 */
const INGRESS_GUARD = /PostbackTokenGuard$|^PartnerCredentialGuard$|^ApiKeyGuard$/;

/**
 * The Worker that serves an op once owners.json gives it to "workers", or null
 * when no Worker does yet. A positive allowlist: an op that is not admin or
 * public/authenticated, or that is raw-body or ingress, is never routed to a Worker.
 */
export function workerFor(route: RouteManifestRow): OwnerWorker | null {
  if (route.raw_body) return null; // gogocash-ingress, not built
  if (route.guards.includes("AuthAdminGuard")) return "admin-api"; // the only Worker with JWT_ADMIN_SECRET
  if (
    (route.classification === "public" || route.classification === "authenticated") &&
    !route.guards.some((guard) => INGRESS_GUARD.test(guard))
  ) {
    return "customer-api";
  }
  return null; // internal, partner-scoped, or ingress
}
