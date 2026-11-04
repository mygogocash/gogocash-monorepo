export type AdminMcpConfig = {
  apiUrl: string;
  writesEnabled: boolean;
  allowProduction: boolean;
  /** Cloudflare Access JWT. Stdio exchanges this on Railway. */
  accessJwt?: string;
  /**
   * Presented admin access token. Accepted only when it is already
   * `typ=admin_access` and `session_channel=mcp`. Web/native JWTs are refused.
   */
  presentedJwt?: string;
};

const PRODUCTION_HOSTS = new Set(["api.gogocash.co", "api-beta.gogocash.co"]);

const STAGING_HOSTS = new Set([
  "api-preview.gogocash.co",
  "api-staging.gogocash.co",
]);

function readTrimmed(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key]?.trim();
  return value ? value : "";
}

function isProductionApiUrl(apiUrl: string): boolean {
  try {
    return PRODUCTION_HOSTS.has(new URL(apiUrl).hostname);
  } catch {
    return false;
  }
}

/**
 * Security decision 02 (2026-10-25): write tools take a `confirm: true` the
 * model writes itself, so text injected from partner data could steer a write.
 * Until the host asks the human (MCP elicitation), writes never run against a
 * production API, whatever the flags say.
 */
export function adminMcpWritesAllowed(
  apiUrl: string,
  writesFlag: string | undefined,
): boolean {
  return writesFlag === "1" && !isProductionApiUrl(apiUrl);
}

/** Preview/staging/loopback only, unless production is explicitly allowed. */
export function isAllowedAdminMcpApiUrl(
  apiUrl: string,
  allowProduction = false,
): boolean {
  try {
    const parsed = new URL(apiUrl);
    if (isLoopbackApiUrl(apiUrl)) {
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    }
    if (parsed.protocol !== "https:") return false;
    if (PRODUCTION_HOSTS.has(parsed.hostname)) return allowProduction;
    return STAGING_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

function isLoopbackApiUrl(apiUrl: string): boolean {
  try {
    const host = new URL(apiUrl).hostname;
    return host === "localhost" || host === "127.0.0.1";
  } catch {
    return false;
  }
}

export function resolveAdminMcpConfig(
  env: NodeJS.ProcessEnv = process.env,
): AdminMcpConfig {
  const apiUrl =
    readTrimmed(env, "GOGOCASH_API_URL") || "https://api-preview.gogocash.co";
  const allowProduction = env.GOGOCASH_ADMIN_MCP_ALLOW_PRODUCTION === "1";
  if (!isAllowedAdminMcpApiUrl(apiUrl, allowProduction)) {
    throw new Error(
      isProductionApiUrl(apiUrl)
        ? "Refusing production API URL without GOGOCASH_ADMIN_MCP_ALLOW_PRODUCTION=1."
        : "Refusing API URL that is not preview, staging, or loopback.",
    );
  }
  if (
    env.GOGOCASH_ADMIN_MCP_WRITES === "1" &&
    !adminMcpWritesAllowed(apiUrl, env.GOGOCASH_ADMIN_MCP_WRITES)
  ) {
    throw new Error(
      "Refusing GOGOCASH_ADMIN_MCP_WRITES=1 against the production API: write confirmations are model-supplied (security decision 02).",
    );
  }
  const accessJwt = readTrimmed(env, "GOGOCASH_ACCESS_JWT") || undefined;
  const presentedJwt =
    readTrimmed(env, "GOGOCASH_ADMIN_JWT") ||
    readTrimmed(env, "GOGOCASH_ADMIN_ACCESS_TOKEN") ||
    readTrimmed(env, "ADMIN_JWT") ||
    undefined;
  return {
    apiUrl: apiUrl.replace(/\/$/, ""),
    writesEnabled: adminMcpWritesAllowed(apiUrl, env.GOGOCASH_ADMIN_MCP_WRITES),
    allowProduction,
    accessJwt,
    presentedJwt,
  };
}
