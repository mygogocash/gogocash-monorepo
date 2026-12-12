import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handleAccessOAuthRequest } from "./access-oauth.js";
import {
  CONSENT_COOKIE,
  CONSENT_PREFIX,
  consentPageResponse,
  displayClientName,
  escapeHtml,
} from "./consent.js";

const accessEnv = {
  ACCESS_CLIENT_ID: "id",
  ACCESS_CLIENT_SECRET: "secret",
  ACCESS_TOKEN_URL:
    "https://example.cloudflareaccess.com/cdn-cgi/access/sso/oidc/x/token",
  ACCESS_AUTHORIZATION_URL:
    "https://example.cloudflareaccess.com/cdn-cgi/access/sso/oidc/x/authorization",
  ACCESS_JWKS_URL:
    "https://example.cloudflareaccess.com/cdn-cgi/access/sso/oidc/x/certs",
};

const CONSENT_ID = "a".repeat(64);
const CSRF = "b".repeat(64);

function harness(redirectUri = "https://chatgpt.com/connector/oauth/abc123") {
  const kv = new Map<string, string>();
  kv.set(
    `${CONSENT_PREFIX}${CONSENT_ID}`,
    JSON.stringify({
      oauthReqInfo: { clientId: "client-1", redirectUri, scope: ["mcp"] },
      accessToken: "access-jwt",
      email: "ops@gogocash.co",
      csrf: CSRF,
      clientName: "ChatGPT",
    }),
  );
  const completed: unknown[] = [];
  const env = {
    ...accessEnv,
    OAUTH_KV: {
      get: async (key: string) => kv.get(key) ?? null,
      put: async (key: string, value: string) => {
        kv.set(key, value);
      },
      delete: async (key: string) => {
        kv.delete(key);
      },
    },
    OAUTH_PROVIDER: {
      parseAuthRequest: async () => ({
        clientId: "client-1",
        redirectUri,
        scope: ["mcp"],
      }),
      completeAuthorization: async (options: unknown) => {
        completed.push(options);
        return { redirectTo: `${redirectUri}?code=xyz&state=s` };
      },
    },
  };
  return { kv, env, completed };
}

function consentPost(
  fields: Record<string, string>,
  cookie: string | null = CSRF,
  origin: string | null = "https://mcp-admin-preview.gogocash.co",
): Request {
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
  };
  if (cookie !== null) headers.cookie = `${CONSENT_COOKIE}=${cookie}`;
  if (origin !== null) headers.origin = origin;
  return new Request("https://mcp-admin-preview.gogocash.co/consent", {
    method: "POST",
    headers,
    body: new URLSearchParams(fields).toString(),
  });
}

describe("consent screen", () => {
  it("names hosted clients by their callback host, not by self-registered names", () => {
    assert.equal(
      displayClientName("Claude", "https://chatgpt.com/connector/oauth/x"),
      "ChatGPT",
    );
    assert.equal(
      displayClientName("ChatGPT", "https://claude.ai/api/mcp/auth_callback"),
      "Claude",
    );
    assert.equal(
      displayClientName("My tool\u0000", "http://localhost:3000/cb"),
      "My tool",
    );
    assert.equal(displayClientName(undefined, "cursor://x/cb"), "An MCP app");
  });

  it("escapes every value it prints and pins a strict page policy", async () => {
    assert.equal(escapeHtml(`<a href="x">'&`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;");
    const response = consentPageResponse({
      consentId: CONSENT_ID,
      csrf: CSRF,
      clientName: "<script>",
      redirectUri: "https://chatgpt.com/connector/oauth/abc",
      email: "ops@gogocash.co",
    });
    const html = await response.text();
    assert.equal(html.includes("<script>"), false);
    assert.match(html, /chatgpt\.com/);
    assert.match(response.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
    assert.match(response.headers.get("set-cookie") ?? "", /__Host-admin-mcp-consent=b+; Path=\/; Secure; HttpOnly; SameSite=Strict/);
    assert.match(html, /change data where admin MCP writes are switched on/);
  });

  it("lets the Allow redirect reach the client's callback origin or app scheme", () => {
    const formAction = (redirectUri: string) =>
      /form-action ([^;]+);/.exec(
        consentPageResponse({
          consentId: CONSENT_ID,
          csrf: CSRF,
          clientName: "App",
          redirectUri,
          email: "ops@gogocash.co",
        }).headers.get("content-security-policy") ?? "",
      )?.[1];
    assert.equal(
      formAction("https://chatgpt.com/connector/oauth/abc"),
      "'self' https://chatgpt.com",
    );
    assert.equal(formAction("cursor://anysphere.cursor-mcp/oauth/callback"), "'self' cursor:");
    assert.equal(formAction("not a url"), "'self'");
  });

  it("keeps a newer tab's cookie when a stale tab is refused", async () => {
    const { env } = harness();
    const stale = await handleAccessOAuthRequest(
      consentPost({ consent_id: CONSENT_ID, csrf: CSRF, decision: "allow" }, "c".repeat(64)),
      env,
    );
    assert.equal(stale.status, 403);
    assert.equal(stale.headers.get("set-cookie"), null);
  });

  it("issues the code only after Allow from the browser that signed in", async () => {
    const { env, completed, kv } = harness();
    const response = await handleAccessOAuthRequest(
      consentPost({ consent_id: CONSENT_ID, csrf: CSRF, decision: "allow" }),
      env,
    );
    assert.equal(response.status, 302);
    assert.match(response.headers.get("location") ?? "", /^https:\/\/chatgpt\.com\/connector\/oauth\/abc123\?code=/);
    assert.equal(completed.length, 1);
    assert.deepEqual((completed[0] as { userId: string }).userId, "ops@gogocash.co");
    assert.equal(kv.size, 0, "the pending grant is single use");
  });

  it("refuses when the cookie or form token does not match", async () => {
    for (const [cookie, csrf] of [
      [null, CSRF],
      ["c".repeat(64), CSRF],
      [CSRF, "c".repeat(64)],
    ] as const) {
      const { env, completed } = harness();
      const response = await handleAccessOAuthRequest(
        consentPost({ consent_id: CONSENT_ID, csrf, decision: "allow" }, cookie),
        env,
      );
      assert.equal(response.status, 403);
      assert.equal(completed.length, 0);
    }
  });

  it("refuses a cross-site post", async () => {
    const { env, completed } = harness();
    const response = await handleAccessOAuthRequest(
      consentPost(
        { consent_id: CONSENT_ID, csrf: CSRF, decision: "allow" },
        CSRF,
        "https://evil.example",
      ),
      env,
    );
    assert.equal(response.status, 403);
    assert.equal(completed.length, 0);
  });

  it("issues nothing on Cancel and cannot be replayed", async () => {
    const { env, completed } = harness();
    const cancel = await handleAccessOAuthRequest(
      consentPost({ consent_id: CONSENT_ID, csrf: CSRF, decision: "deny" }),
      env,
    );
    assert.equal(cancel.status, 200);
    assert.match(cancel.headers.get("set-cookie") ?? "", new RegExp(`${CONSENT_COOKIE}=; .*Max-Age=0`));
    const replay = await handleAccessOAuthRequest(
      consentPost({ consent_id: CONSENT_ID, csrf: CSRF, decision: "allow" }),
      env,
    );
    assert.equal(replay.status, 400);
    assert.equal(completed.length, 0);
  });

  it("re-checks the redirect policy before issuing a code", async () => {
    const { env, completed } = harness("https://evil.example/cb");
    const response = await handleAccessOAuthRequest(
      consentPost({ consent_id: CONSENT_ID, csrf: CSRF, decision: "allow" }),
      env,
    );
    assert.equal(response.status, 400);
    assert.equal(completed.length, 0);
  });
});
