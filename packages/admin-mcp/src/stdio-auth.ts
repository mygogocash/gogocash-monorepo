import { exchangeMcpSession } from "./client.js";
import type { AdminMcpConfig } from "./config.js";

function isAdminAccessToken(payload: Record<string, unknown> | null): boolean {
  return payload?.typ === "admin_access";
}

function peekJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3 || token.length > 8192) return null;
  try {
    const padded = parts[1].replaceAll("-", "+").replaceAll("_", "/");
    const json = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "="));
    const payload = JSON.parse(json) as unknown;
    if (!payload || typeof payload !== "object") return null;
    return payload as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function isMcpChannelAdminToken(token: string): boolean {
  const payload = peekJwtPayload(token);
  return payload?.typ === "admin_access" && payload?.session_channel === "mcp";
}

export async function resolveStdioAdminToken(
  config: AdminMcpConfig,
  exchange: typeof exchangeMcpSession = exchangeMcpSession,
): Promise<string> {
  if (config.accessJwt) {
    const accessPayload = peekJwtPayload(config.accessJwt);
    if (isAdminAccessToken(accessPayload)) {
      throw new Error(
        "GOGOCASH_ACCESS_JWT must be a Cloudflare Access JWT, not an admin session token.",
      );
    }
    return exchange({ apiUrl: config.apiUrl, accessJwt: config.accessJwt });
  }
  if (config.presentedJwt && isMcpChannelAdminToken(config.presentedJwt)) {
    return config.presentedJwt;
  }
  if (config.presentedJwt) {
    throw new Error(
      "Refusing a web/native admin JWT on stdio. Set GOGOCASH_ACCESS_JWT (Cloudflare Access) so stdio exchanges an MCP-channel token, or connect to the remote Worker.",
    );
  }
  throw new Error(
    "GOGOCASH_ACCESS_JWT is required for local stdio. Remote Cloudflare hosting uses Access OAuth + /admin/session/mcp/exchange.",
  );
}
