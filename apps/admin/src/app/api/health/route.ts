import { adminForwarderMisconfigured } from "@/lib/adminForwarder";
import { resolveAccessGateConfig } from "@/lib/cloudflareAccess";

/**
 * Railway's deploy health check (`healthcheckPath` in railway*.json).
 *
 * It reaches the container directly, without Cloudflare Access, so the proxy
 * lets this one path past the Access gate. It says nothing about the app
 * beyond whether it can serve: a Railway deployment without the Access
 * settings, or without ADMIN_FORWARDER_SECRET, reports an error here, fails its
 * health check, and never replaces the deployment that is serving.
 */
export function GET(): Response {
  const healthy =
    resolveAccessGateConfig().mode !== "misconfigured" &&
    !adminForwarderMisconfigured();
  return Response.json(
    { status: healthy ? "ok" : "error" },
    {
      status: healthy ? 200 : 503,
      headers: {
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    },
  );
}
