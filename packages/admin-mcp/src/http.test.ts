import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AdminMcpClient } from "./client.js";
import {
  ADMIN_MCP_HTTP_MAX_BODY_BYTES,
  handleAdminMcpHttp,
  type AdminMcpWorkerEnv,
} from "./http.js";
import { listRegisteredToolNames } from "./tools.js";

function env(overrides: Partial<AdminMcpWorkerEnv> = {}): AdminMcpWorkerEnv {
  return {
    GOGOCASH_API_URL: "https://api-preview.gogocash.co",
    ...overrides,
  };
}

function client(
  handler: (
    path: string,
    init?: RequestInit,
  ) => Promise<unknown> = async () => ({}),
): AdminMcpClient {
  return { request: handler as AdminMcpClient["request"] };
}

function rpcRequest(
  body: unknown,
  options: {
    authorization?: string;
    accessJwt?: string;
    url?: string;
    method?: string;
    env?: AdminMcpWorkerEnv;
    exchange?: (options: {
      apiUrl: string;
      accessJwt: string;
    }) => Promise<string>;
    client?: AdminMcpClient;
    cache?: Map<string, { token: string; exp: number }>;
    verifyAccessJwt?: (
      token: string,
      env: AdminMcpWorkerEnv,
    ) => Promise<unknown>;
  } = {},
): Promise<Response> {
  return handleAdminMcpHttp(
    new Request(options.url ?? "https://mcp-admin-preview.gogocash.co/mcp", {
      method: options.method ?? "POST",
      headers: {
        "content-type": "application/json",
        ...(options.authorization
          ? { authorization: options.authorization }
          : {}),
      },
      body: options.method === "GET" ? undefined : JSON.stringify(body),
    }),
    {
      env: options.env ?? env(),
      accessJwt: options.accessJwt,
      exchangeSession: options.exchange ?? (async () => "admin-token"),
      createClient: () => options.client ?? client(),
      sessionCache: options.cache,
      verifyAccessJwt: options.verifyAccessJwt,
    },
  );
}

describe("handleAdminMcpHttp", () => {
  it("refuses GET and missing bearer", async () => {
    const get = await rpcRequest(
      {},
      { method: "GET", authorization: "Bearer access" },
    );
    assert.equal(get.status, 405);

    const unauth = await rpcRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {},
    });
    assert.equal(unauth.status, 401);
    // RFC 9728 §5.1: clients find the authorization server from this parameter.
    assert.match(
      unauth.headers.get("www-authenticate") ?? "",
      /^Bearer resource_metadata="https?:\/\/[^"]+\/\.well-known\/oauth-protected-resource"$/,
    );
  });

  it("refuses production API URLs without the allow flag", async () => {
    const response = await rpcRequest(
      { jsonrpc: "2.0", id: 1, method: "ping" },
      {
        authorization: "Bearer access",
        env: env({ GOGOCASH_API_URL: "https://api.gogocash.co" }),
      },
    );
    assert.equal(response.status, 403);
  });

  it("answers initialize, tools/list, and ping over JSON-RPC", async () => {
    const init = await rpcRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26" },
      },
      { authorization: "Bearer access-jwt" },
    );
    assert.equal(init.status, 200);
    const initBody = (await init.json()) as {
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    assert.equal(initBody.result.protocolVersion, "2025-03-26");
    assert.equal(initBody.result.serverInfo.name, "gogocash-admin");

    const listed = await rpcRequest(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { authorization: "Bearer access-jwt" },
    );
    const listBody = (await listed.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    const names = listBody.result.tools.map((tool) => tool.name);
    assert.ok(names.includes("admin_whoami"));
    assert.equal(names.includes("approve_offer"), false);
    const getOffer = listBody.result.tools.find(
      (tool) => tool.name === "get_offer",
    ) as { inputSchema?: { required?: string[] } };
    assert.deepEqual(getOffer.inputSchema?.required, ["id"]);

    const ping = await rpcRequest(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "ping", arguments: {} },
      },
      { authorization: "Bearer access-jwt" },
    );
    const pingBody = (await ping.json()) as {
      result: { content: Array<{ text: string }> };
    };
    assert.match(pingBody.result.content[0]?.text ?? "", /gogocash-admin-mcp/);

    const unknown = await rpcRequest(
      { jsonrpc: "2.0", id: 4, method: "resources/list" },
      { authorization: "Bearer access-jwt" },
    );
    assert.equal(unknown.status, 200);
    const unknownBody = (await unknown.json()) as {
      error?: { code: number };
    };
    assert.equal(unknownBody.error?.code, -32601);
  });

  it("never advertises write tools against a production API, even with both flags", async () => {
    const readNames = new Set(listRegisteredToolNames(false));
    const writeOnly = listRegisteredToolNames(true).filter(
      (name) => !readNames.has(name),
    );
    assert.ok(writeOnly.length > 0, "no write-only tools to check");

    const listed = await rpcRequest(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      {
        authorization: "Bearer access-jwt",
        env: env({
          GOGOCASH_API_URL: "https://api.gogocash.co",
          GOGOCASH_ADMIN_MCP_ALLOW_PRODUCTION: "1",
          GOGOCASH_ADMIN_MCP_WRITES: "1",
        }),
      },
    );
    assert.equal(listed.status, 200);
    const listBody = (await listed.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    const names = listBody.result.tools.map((tool) => tool.name);
    assert.deepEqual(
      names.filter((name) => writeOnly.includes(name)),
      [],
    );
  });

  it("rejects an unsupported MCP-Protocol-Version after initialize", async () => {
    const response = await handleAdminMcpHttp(
      new Request("https://mcp-admin-preview.gogocash.co/mcp", {
        method: "POST",
        headers: {
          authorization: "Bearer access",
          "content-type": "application/json",
          "mcp-protocol-version": "1999-01-01",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
        }),
      }),
      {
        env: env(),
        exchangeSession: async () => "admin-token",
        createClient: () => client(),
        sessionCache: new Map(),
      },
    );
    assert.equal(response.status, 400);
  });

  it("does not leak exchange failures and never registers money-path tools", async () => {
    const failed = await rpcRequest(
      { jsonrpc: "2.0", id: 1, method: "ping" },
      {
        authorization: "Bearer access",
        exchange: async () => {
          throw new Error('{"token":"should-not-leak","stack":"nope"}');
        },
      },
    );
    assert.equal(failed.status, 401);
    const body = await failed.text();
    assert.equal(body.includes("should-not-leak"), false);
    assert.match(body, /MCP session exchange failed/);

    const denied = await rpcRequest(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "approve_withdraw", arguments: { confirm: true } },
      },
      { authorization: "Bearer access" },
    );
    const deniedBody = (await denied.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    assert.equal(deniedBody.result.isError, true);
    assert.match(deniedBody.result.content[0]?.text ?? "", /refuses/);
  });

  it("reuses a cached admin token for the Access JWT burst window", async () => {
    let exchanges = 0;
    const cache = new Map<string, { token: string; exp: number }>();
    const options = {
      authorization: "Bearer same-access-jwt",
      cache,
      verifyAccessJwt: async () => undefined,
      exchange: async () => {
        exchanges += 1;
        return "admin-token";
      },
    };
    const first = await rpcRequest(
      { jsonrpc: "2.0", id: 1, method: "ping" },
      options,
    );
    const second = await rpcRequest(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      options,
    );
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(exchanges, 1);
  });

  it("does not cache Railway tokens unless Access JWT was verified", async () => {
    let exchanges = 0;
    const cache = new Map<string, { token: string; exp: number }>();
    const options = {
      authorization: "Bearer same-access-jwt",
      cache,
      exchange: async () => {
        exchanges += 1;
        return "admin-token";
      },
    };
    await rpcRequest({ jsonrpc: "2.0", id: 1, method: "ping" }, options);
    await rpcRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" }, options);
    assert.equal(exchanges, 2);
  });

  it("accepts an Access JWT from OAuth props without a request Bearer", async () => {
    const response = await rpcRequest(
      { jsonrpc: "2.0", id: 1, method: "ping" },
      {
        accessJwt: "access-from-oauth-props",
        cache: new Map(),
      },
    );
    assert.equal(response.status, 200);
  });

  it("prefers OAuth props Access JWT over the request Authorization", async () => {
    let exchanged: string | undefined;
    const response = await rpcRequest(
      { jsonrpc: "2.0", id: 1, method: "ping" },
      {
        authorization: "Bearer mcp-oauth-token-not-access",
        accessJwt: "access-from-oauth-props",
        cache: new Map(),
        exchange: async ({ accessJwt }) => {
          exchanged = accessJwt;
          return "admin-token";
        },
      },
    );
    assert.equal(response.status, 200);
    assert.equal(exchanged, "access-from-oauth-props");
  });

  it("verifies Access JWT on every request before using a cached Railway token", async () => {
    let verifies = 0;
    let exchanges = 0;
    const cache = new Map<string, { token: string; exp: number }>();
    const options = {
      authorization: "Bearer same-access-jwt",
      cache,
      verifyAccessJwt: async () => {
        verifies += 1;
      },
      exchange: async () => {
        exchanges += 1;
        return "admin-token";
      },
    };
    const first = await rpcRequest(
      { jsonrpc: "2.0", id: 1, method: "ping" },
      options,
    );
    const second = await rpcRequest(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      options,
    );
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(verifies, 2);
    assert.equal(exchanges, 1);
  });

  it("does not use the Railway cache when Access JWT verification fails", async () => {
    let exchanges = 0;
    const cache = new Map<string, { token: string; exp: number }>();
    const ok = await rpcRequest(
      { jsonrpc: "2.0", id: 1, method: "ping" },
      {
        authorization: "Bearer access-jwt",
        cache,
        verifyAccessJwt: async () => undefined,
        exchange: async () => {
          exchanges += 1;
          return "admin-token";
        },
      },
    );
    assert.equal(ok.status, 200);
    const failed = await rpcRequest(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      {
        authorization: "Bearer access-jwt",
        cache,
        verifyAccessJwt: async () => {
          throw new Error("expired token");
        },
        exchange: async () => {
          exchanges += 1;
          return "admin-token";
        },
      },
    );
    assert.equal(failed.status, 401);
    const body = await failed.text();
    assert.match(body, /invalid Access token/);
    assert.equal(body.includes("expired token"), false);
    assert.equal(exchanges, 1);
    assert.match(
      failed.headers.get("www-authenticate") ?? "",
      /oauth-protected-resource/,
    );
  });

  it("rejects a non-Access bearer when Access secrets are configured", async () => {
    const response = await rpcRequest(
      { jsonrpc: "2.0", id: 1, method: "ping" },
      {
        authorization: "Bearer not-an-access-jwt",
        env: env({
          ACCESS_CLIENT_ID: "id",
          ACCESS_CLIENT_SECRET: "secret",
          ACCESS_TOKEN_URL:
            "https://example.cloudflareaccess.com/cdn-cgi/access/sso/oidc/x/token",
          ACCESS_AUTHORIZATION_URL:
            "https://example.cloudflareaccess.com/cdn-cgi/access/sso/oidc/x/authorization",
          ACCESS_JWKS_URL:
            "https://example.cloudflareaccess.com/cdn-cgi/access/sso/oidc/x/certs",
        }),
      },
    );
    assert.equal(response.status, 401);
    assert.match(await response.text(), /invalid Access token/);
  });

  it("rejects oversized JSON-RPC bodies", async () => {
    const response = await handleAdminMcpHttp(
      new Request("https://mcp-admin-preview.gogocash.co/mcp", {
        method: "POST",
        headers: {
          authorization: "Bearer access",
          "content-type": "application/json",
          "content-length": String(ADMIN_MCP_HTTP_MAX_BODY_BYTES + 1),
        },
        body: "{}",
      }),
      {
        env: env(),
        exchangeSession: async () => "admin-token",
        createClient: () => client(),
      },
    );
    assert.equal(response.status, 413);
  });
});
