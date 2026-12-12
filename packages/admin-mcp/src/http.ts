/**
 * Stateless Streamable HTTP for Admin MCP.
 *
 * Speaks MCP JSON-RPC over POST /mcp. No Durable Object, no OAuthProvider,
 * no JWT_ADMIN_SECRET. The caller presents a Cloudflare Access JWT; when
 * Access secrets exist this handler verifies it on every request before the
 * Railway session cache or exchange, then runs the allowlisted tools.
 */
import {
  emailFromAccessPayload,
  hasAccessOAuthConfig,
  verifyPresentedAccessJwt,
  type AccessOAuthEnv,
} from "./access-oauth.js";
import { createAdminMcpClient, exchangeMcpSession } from "./client.js";
import { adminMcpWritesAllowed, isAllowedAdminMcpApiUrl } from "./config.js";
import {
  APPROVAL_SECRET_MIN_LENGTH,
  parseActionCaps,
  parseEnabledActions,
  type ActionRuntime,
} from "./actions.js";
import { ALLOWED_WRITE_TOOLS } from "./deny.js";
import {
  SERVER_INSTRUCTIONS,
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
  publicMcpOrigin,
  toolAnnotations,
} from "./tool-schemas.js";
import {
  ACTION_TOOL_NAMES,
  listRegisteredToolNames,
  runAdminMcpTool,
  type AdminMcpToolContext,
} from "./tools.js";

export const ADMIN_MCP_HTTP_MAX_BODY_BYTES = 65_536;
const ADMIN_MCP_SESSION_CACHE_TTL_MS = 60_000;
const ADMIN_MCP_PROTOCOL_VERSION = "2025-03-26";

const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
]);

export type AdminMcpWorkerEnv = AccessOAuthEnv & {
  GOGOCASH_API_URL: string;
  GOGOCASH_ADMIN_MCP_WRITES?: string;
  GOGOCASH_ADMIN_MCP_ALLOW_PRODUCTION?: string;
  MCP_PUBLIC_ORIGIN?: string;
  /** Comma list of money/access/outreach action keys switched on. Unset: none. */
  GOGOCASH_ADMIN_MCP_ACTIONS?: string;
  /** Shared with the API (ADMIN_MCP_APPROVAL_SECRET there). A Worker secret. */
  ADMIN_MCP_APPROVAL_SECRET?: string;
  [key: `GOGOCASH_ADMIN_MCP_MAX_${string}`]: string | undefined;
};

export type CachedAdminSession = { token: string; exp: number };

export type AdminMcpHttpDeps = {
  env: AdminMcpWorkerEnv;
  /** Access JWT from OAuthProvider props. Wins over the request Authorization. */
  accessJwt?: string;
  /** Access-verified email from OAuthProvider props, for action approvals. */
  operatorEmail?: string;
  exchangeSession?: typeof exchangeMcpSession;
  createClient?: typeof createAdminMcpClient;
  now?: () => number;
  sessionCache?: Map<string, CachedAdminSession>;
  /**
   * Called on every MCP request before Railway cache/exchange when Access
   * secrets exist (or when a test injects it). Default verifies RS256+iss+aud.
   */
  verifyAccessJwt?: (token: string, env: AdminMcpWorkerEnv) => Promise<unknown>;
};

type JsonRpcRequest = {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
};

type RpcPayload = {
  jsonrpc: "2.0";
  id?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
};

function jsonHeaders(extra?: Record<string, string>): HeadersInit {
  return { "content-type": "application/json", ...extra };
}

function jsonResponse(
  data: unknown,
  status = 200,
  extra?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: jsonHeaders(extra),
  });
}

function mcpMessageResponse(
  request: Request,
  payload: RpcPayload,
  status: number,
): Response {
  const body = JSON.stringify(payload);
  const accept = request.headers.get("accept") ?? "";
  const wantsJson =
    accept === "" ||
    accept.includes("application/json") ||
    accept.includes("*/*");
  if (!wantsJson && accept.includes("text/event-stream")) {
    return new Response(`event: message\ndata: ${body}\n\n`, {
      status,
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      },
    });
  }
  return new Response(body, {
    status,
    headers: jsonHeaders(),
  });
}

function unauthorized(
  request: Request,
  env: AdminMcpWorkerEnv,
  message = "missing Access bearer",
): Response {
  const origin = publicMcpOrigin(env, request.url);
  return jsonResponse({ error: message }, 401, {
    "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
  });
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match) return null;
  const token = match[1];
  if (token.length > 8192) return null;
  return token;
}

async function hashAccessJwt(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function resolveAdminToken(
  accessJwt: string,
  deps: AdminMcpHttpDeps,
  apiUrl: string,
  allowCache: boolean,
): Promise<string> {
  const now = deps.now ?? Date.now;
  const cache = allowCache
    ? (deps.sessionCache ?? defaultSessionCache)
    : undefined;
  const cacheKey = cache ? await hashAccessJwt(accessJwt) : "";
  if (cache) {
    const hit = cache.get(cacheKey);
    if (hit && hit.exp > now()) return hit.token;
  }

  const exchange = deps.exchangeSession ?? exchangeMcpSession;
  const token = await exchange({ apiUrl, accessJwt });
  if (cache) {
    cache.set(cacheKey, { token, exp: now() + ADMIN_MCP_SESSION_CACHE_TTL_MS });
    if (cache.size > 256) {
      for (const [key, value] of cache) {
        if (value.exp <= now()) cache.delete(key);
      }
    }
  }
  return token;
}

function advertisedTools(writesEnabled: boolean, actionsEnabled: boolean) {
  return listRegisteredToolNames(writesEnabled, actionsEnabled).map((name) => ({
    name,
    description: TOOL_DESCRIPTIONS[name] ?? name,
    inputSchema: TOOL_INPUT_SCHEMAS[name] ?? {
      type: "object",
      additionalProperties: false,
    },
    annotations: toolAnnotations(
      name,
      (ALLOWED_WRITE_TOOLS as readonly string[]).includes(name) ||
        ACTION_TOOL_NAMES.includes(name),
    ),
  }));
}

function protocolVersionFrom(params: unknown): string {
  if (!params || typeof params !== "object") return ADMIN_MCP_PROTOCOL_VERSION;
  const requested = (params as { protocolVersion?: unknown }).protocolVersion;
  if (
    typeof requested === "string" &&
    SUPPORTED_PROTOCOL_VERSIONS.has(requested)
  ) {
    return requested;
  }
  return ADMIN_MCP_PROTOCOL_VERSION;
}

type DispatchResult =
  | { kind: "notification" }
  | { kind: "rpc"; status: number; payload: RpcPayload };

async function dispatchRpc(
  message: JsonRpcRequest,
  ctx: AdminMcpToolContext,
): Promise<DispatchResult> {
  const id = message.id;
  const isNotification = id === undefined;
  const method = typeof message.method === "string" ? message.method : "";

  if (message.jsonrpc !== "2.0" || !method) {
    return {
      kind: "rpc",
      status: 400,
      payload: {
        jsonrpc: "2.0",
        id: id ?? null,
        error: { code: -32600, message: "Invalid Request" },
      },
    };
  }

  if (isNotification) {
    return { kind: "notification" };
  }

  if (method === "initialize") {
    return {
      kind: "rpc",
      status: 200,
      payload: {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: protocolVersionFrom(message.params),
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "gogocash-admin", version: "0.1.0" },
          instructions: SERVER_INSTRUCTIONS,
        },
      },
    };
  }

  if (method === "ping") {
    return {
      kind: "rpc",
      status: 200,
      payload: { jsonrpc: "2.0", id, result: {} },
    };
  }

  if (method === "tools/list") {
    return {
      kind: "rpc",
      status: 200,
      payload: {
        jsonrpc: "2.0",
        id,
        result: {
          tools: advertisedTools(ctx.writesEnabled, Boolean(ctx.actions)),
        },
      },
    };
  }

  if (method === "tools/call") {
    const params = message.params;
    if (!params || typeof params !== "object") {
      return {
        kind: "rpc",
        status: 200,
        payload: {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Invalid params" },
        },
      };
    }
    const name = (params as { name?: unknown }).name;
    if (typeof name !== "string" || !name || name.length > 64) {
      return {
        kind: "rpc",
        status: 200,
        payload: {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Invalid params" },
        },
      };
    }
    const args = (params as { arguments?: unknown }).arguments ?? {};
    const result = await runAdminMcpTool(name, ctx, args);
    return {
      kind: "rpc",
      status: 200,
      payload: { jsonrpc: "2.0", id, result },
    };
  }

  return {
    kind: "rpc",
    status: 200,
    payload: {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    },
  };
}

const defaultSessionCache = new Map<string, CachedAdminSession>();

/**
 * Money, access and outreach actions need: Access sign-in on this Worker (so
 * the approval page can verify the admin), the KV store, an Access-verified
 * operator email, the approval secret, at least one action switched on, and a
 * non-production API. Otherwise there is no runtime and the tools are hidden.
 */
function actionRuntime(
  deps: AdminMcpHttpDeps,
  request: Request,
  apiUrl: string,
  verifiedEmail: string | null,
): ActionRuntime | undefined {
  const env = deps.env;
  const enabled = parseEnabledActions(env.GOGOCASH_ADMIN_MCP_ACTIONS);
  const secret = env.ADMIN_MCP_APPROVAL_SECRET ?? "";
  // The email from this request's verified Access JWT; the OAuth props'
  // email, when present, must agree with it.
  const email = verifiedEmail ?? "";
  const propsEmail = deps.operatorEmail?.trim().toLowerCase();
  if (
    !email ||
    (propsEmail !== undefined && propsEmail !== email) ||
    !env.OAUTH_KV ||
    enabled.size === 0 ||
    secret.length < APPROVAL_SECRET_MIN_LENGTH
  ) {
    return undefined;
  }
  return {
    enabled,
    operatorEmail: email,
    kv: env.OAUTH_KV,
    origin: publicMcpOrigin(env, request.url),
    secret,
    caps: parseActionCaps(env as Record<string, unknown>),
    // Never against production, whatever GOGOCASH_ADMIN_MCP_ALLOW_PRODUCTION says.
    apiAllowsActions: isAllowedAdminMcpApiUrl(apiUrl, false),
    now: deps.now,
  };
}

export async function handleAdminMcpHttp(
  request: Request,
  deps: AdminMcpHttpDeps,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/mcp") {
    return new Response("Not found", { status: 404 });
  }
  if (request.method !== "POST") {
    return new Response("Method not allowed", {
      status: 405,
      headers: { Allow: "POST" },
    });
  }

  const apiUrl = (deps.env.GOGOCASH_API_URL || "").replace(/\/$/, "");
  if (!apiUrl)
    return jsonResponse({ error: "GOGOCASH_API_URL is not set" }, 503);
  if (
    !isAllowedAdminMcpApiUrl(
      apiUrl,
      deps.env.GOGOCASH_ADMIN_MCP_ALLOW_PRODUCTION === "1",
    )
  ) {
    return jsonResponse({ error: "API URL is not allowed" }, 403);
  }

  const accessJwt = deps.accessJwt ?? bearerToken(request);
  if (!accessJwt) {
    return unauthorized(request, deps.env);
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (contentType && !contentType.toLowerCase().includes("application/json")) {
    return new Response("Unsupported Media Type", { status: 415 });
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (
      Number.isFinite(contentLength) &&
      contentLength > ADMIN_MCP_HTTP_MAX_BODY_BYTES
    ) {
      return jsonResponse({ error: "payload too large" }, 413);
    }
  }

  const raw = await request.text();
  if (raw.length > ADMIN_MCP_HTTP_MAX_BODY_BYTES) {
    return jsonResponse({ error: "payload too large" }, 413);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return mcpMessageResponse(
      request,
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      },
      400,
    );
  }
  if (Array.isArray(parsed) || !parsed || typeof parsed !== "object") {
    return mcpMessageResponse(
      request,
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid Request" },
      },
      400,
    );
  }
  const message = parsed as JsonRpcRequest;
  const protocolVersion = request.headers.get("mcp-protocol-version");
  if (
    message.method !== "initialize" &&
    protocolVersion !== null &&
    protocolVersion !== "" &&
    !SUPPORTED_PROTOCOL_VERSIONS.has(protocolVersion)
  ) {
    return mcpMessageResponse(
      request,
      {
        jsonrpc: "2.0",
        id: message.id ?? null,
        error: {
          code: -32000,
          message: `Unsupported protocol version: ${protocolVersion}`,
        },
      },
      400,
    );
  }

  const shouldVerifyAccessJwt =
    Boolean(deps.verifyAccessJwt) || hasAccessOAuthConfig(deps.env);
  let verifiedEmail: string | null = null;
  if (shouldVerifyAccessJwt) {
    try {
      const verify = deps.verifyAccessJwt ?? verifyPresentedAccessJwt;
      verifiedEmail = emailFromAccessPayload(await verify(accessJwt, deps.env));
    } catch {
      return unauthorized(request, deps.env, "invalid Access token");
    }
  }

  let adminToken: string;
  try {
    adminToken = await resolveAdminToken(
      accessJwt,
      deps,
      apiUrl,
      shouldVerifyAccessJwt,
    );
  } catch {
    return unauthorized(request, deps.env, "MCP session exchange failed");
  }

  const createClient = deps.createClient ?? createAdminMcpClient;
  const writesEnabled = adminMcpWritesAllowed(
    apiUrl,
    deps.env.GOGOCASH_ADMIN_MCP_WRITES,
  );
  const ctx: AdminMcpToolContext = {
    client: createClient({ apiUrl, accessToken: adminToken }),
    writesEnabled,
    actions: writesEnabled
      ? actionRuntime(deps, request, apiUrl, verifiedEmail)
      : undefined,
  };
  const dispatched = await dispatchRpc(message, ctx);
  if (dispatched.kind === "notification") {
    return new Response(null, { status: 202 });
  }
  return mcpMessageResponse(request, dispatched.payload, dispatched.status);
}
