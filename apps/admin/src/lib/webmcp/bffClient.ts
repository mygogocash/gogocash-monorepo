import {
  AdminMcpApiError,
  type AdminMcpClient,
} from "@gogocash/admin-mcp/browser";
import {
  ADMIN_AGENT_HEADER,
  type AdminV2ActivityVia,
} from "@gogocash/contracts";

import { trimTrailingChar } from "@/lib/securityPrimitives";

const WEBMCP_VIA: AdminV2ActivityVia = "webmcp";

/** `.` or `..` path segments, raw or percent-encoded. */
const DOT_SEGMENT = /(^|\/)(?:\.|%2e){1,2}(?=\/|\?|$)/i;

/**
 * Admin MCP client over the same-origin BFF (`/api/backend/*`).
 *
 * The BFF attaches the operator's Nest bearer server-side from the NextAuth
 * cookie, so the browser never holds or sends a token. Unlike `apiClient`,
 * a 401 here throws instead of navigating to sign-in: an agent's tool call
 * must not move the operator's page.
 *
 * Read-only at the transport too. A web-session request never meets the
 * API's MCP allowlist, so the catalog is the only gate; refusing every
 * non-GET method and any dot segment (which the browser would resolve to a
 * different route) keeps a future catalog mistake from becoming a write.
 *
 * Every request says it came from the browser agent (`x-admin-agent:
 * webmcp`, #5706 S17), so the API logs its reads `via: webmcp`. The header
 * grants nothing on the API.
 */
export function createBffAdminMcpClient(options: {
  baseUrl: string;
  fetchImpl?: typeof fetch;
}): AdminMcpClient {
  const base = trimTrailingChar(options.baseUrl, "/");
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);

  return {
    async request<T = unknown>(path: string, init: RequestInit = {}) {
      const method = (init.method ?? "GET").toUpperCase();
      if (method !== "GET") {
        throw new Error(`Admin WebMCP is read-only; refused ${method}.`);
      }
      if (!path.startsWith("/") || DOT_SEGMENT.test(path)) {
        throw new Error("Admin WebMCP refused an unexpected path.");
      }
      const headers = new Headers(init.headers);
      headers.delete("authorization");
      headers.set("accept", "application/json");
      // #5706 S17: the API writes `via: webmcp` on the read entry, and
      // Platform activity shows "via browser agent". It also spends the
      // admin's agent budget on the API (`WebMcpBudgetGuard`, #5706 L1),
      // which holds across tabs. It grants nothing.
      headers.set(ADMIN_AGENT_HEADER, WEBMCP_VIA);
      if (init.body !== undefined) {
        headers.set("content-type", "application/json");
      }
      const response = await fetchImpl(`${base}${path}`, {
        ...init,
        headers,
        credentials: "same-origin",
        // An expired Cloudflare Access session answers with a redirect to its
        // login page; fail the call rather than parse that page as data.
        redirect: "error",
      });
      if (!response.ok) {
        throw new AdminMcpApiError(
          response.status,
          `Admin API ${response.status}`,
        );
      }
      const text = await response.text();
      return (text ? JSON.parse(text) : null) as T;
    },
  };
}
