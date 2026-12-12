/**
 * Browser-safe entry for the admin panel's in-page WebMCP tools.
 *
 * The admin panel registers these with `document.modelContext` so a browser
 * agent can read what an operator could already open. They reuse this
 * package's read catalog, input parsing and redaction, so the remote Admin MCP
 * and the in-page tools share one policy for what leaves the API.
 *
 * Read-only by construction: the catalog is the no-writes tool list, and
 * `runAdminWebReadTool` refuses any name outside it before calling the API.
 * In the browser the operator's web session carries the request, so the API's
 * MCP write gate never applies; writes stay out of this entry entirely.
 */
import { AdminMcpApiError, type AdminMcpClient } from "./client.ts";
import {
  CATALOG_TOOL_NAMES,
  listRegisteredToolNames,
  runAdminMcpTool,
} from "./tools.ts";
import { TOOL_DESCRIPTIONS, TOOL_INPUT_SCHEMAS } from "./tool-schemas.ts";

export { AdminMcpApiError, type AdminMcpClient };

/**
 * `ping` never calls the API, so it tells an in-page agent nothing. The
 * route-catalog tools stay remote-only: in the browser the operator's web
 * session would carry them past the API's MCP allowlist.
 */
export const ADMIN_WEB_READ_TOOLS: readonly string[] = Object.freeze(
  listRegisteredToolNames(false).filter(
    (name) => name !== "ping" && !CATALOG_TOOL_NAMES.includes(name),
  ),
);

export type AdminWebToolSpec = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: true; untrustedContentHint: true };
};

export function adminWebReadToolSpecs(): AdminWebToolSpec[] {
  return ADMIN_WEB_READ_TOOLS.map((name) => ({
    name,
    description: TOOL_DESCRIPTIONS[name] ?? name,
    inputSchema: TOOL_INPUT_SCHEMAS[name] ?? {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    // Every result can carry free text written outside this session, even
    // whoami: an operator can rename themselves.
    annotations: { readOnlyHint: true, untrustedContentHint: true },
  }));
}

/**
 * Runs one read tool and returns its (already redacted) data. Failures throw
 * with the same short messages the remote server returns, e.g. "API 403", so
 * no upstream body or stack reaches the agent.
 */
export async function runAdminWebReadTool(
  name: string,
  client: AdminMcpClient,
  input: unknown,
): Promise<unknown> {
  if (!ADMIN_WEB_READ_TOOLS.includes(name)) {
    throw new Error(`${name} is not an admin read tool.`);
  }
  const result = await runAdminMcpTool(
    name,
    { client, writesEnabled: false },
    input,
  );
  const text = result.content[0]?.text ?? "";
  if (result.isError) throw new Error(text || "tool failed");
  return JSON.parse(text) as unknown;
}
