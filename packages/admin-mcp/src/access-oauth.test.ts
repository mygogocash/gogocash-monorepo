import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  accessAuthorizeUrl,
  accessIssuerFromTokenUrl,
  clearAccessJwksCache,
  emailFromAccessPayload,
  handleAccessOAuthRequest,
  hasAccessOAuthConfig,
  verifyPresentedAccessJwt,
} from "./access-oauth.js";

describe("Access OAuth config", () => {
  it("requires https Access endpoints", () => {
    assert.equal(hasAccessOAuthConfig({}), false);
    assert.equal(
      hasAccessOAuthConfig({
        ACCESS_CLIENT_ID: "id",
        ACCESS_CLIENT_SECRET: "secret",
        ACCESS_TOKEN_URL: "http://evil.example/token",
        ACCESS_AUTHORIZATION_URL:
          "https://example.cloudflareaccess.com/cdn-cgi/access/sso/oidc/x/authorization",
        ACCESS_JWKS_URL:
          "https://example.cloudflareaccess.com/cdn-cgi/access/sso/oidc/x/certs",
      }),
      false,
    );
    assert.equal(
      hasAccessOAuthConfig({
        ACCESS_CLIENT_ID: "id",
        ACCESS_CLIENT_SECRET: "secret",
        ACCESS_TOKEN_URL:
          "https://example.cloudflareaccess.com/cdn-cgi/access/sso/oidc/x/token",
        ACCESS_AUTHORIZATION_URL:
          "https://example.cloudflareaccess.com/cdn-cgi/access/sso/oidc/x/authorization",
        ACCESS_JWKS_URL:
          "https://example.cloudflareaccess.com/cdn-cgi/access/sso/oidc/x/certs",
      }),
      true,
    );
  });

  it("normalizes Access emails and rejects junk", () => {
    assert.equal(
      emailFromAccessPayload({ email: "  Ops@GoGoCash.CO " }),
      "ops@gogocash.co",
    );
    assert.equal(emailFromAccessPayload({ email: "not-an-email" }), null);
  });

  it("builds an Access authorize URL with PKCE", () => {
    const href = accessAuthorizeUrl({
      authorizationUrl:
        "https://example.cloudflareaccess.com/cdn-cgi/access/sso/oidc/x/authorization",
      clientId: "client",
      redirectUri: "https://mcp-admin-preview.gogocash.co/callback",
      state: "state-1",
      codeChallenge: "challenge-1",
    });
    const url = new URL(href);
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(
      url.searchParams.get("redirect_uri"),
      "https://mcp-admin-preview.gogocash.co/callback",
    );
    assert.equal(url.searchParams.get("client_id"), "client");
  });

  it("derives the OIDC issuer from the token URL", () => {
    assert.equal(
      accessIssuerFromTokenUrl(
        "https://example.cloudflareaccess.com/cdn-cgi/access/sso/oidc/x/token",
      ),
      "https://example.cloudflareaccess.com/cdn-cgi/access/sso/oidc/x",
    );
  });
});

describe("handleAccessOAuthRequest", () => {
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

  it("503s when Access secrets are missing", async () => {
    const response = await handleAccessOAuthRequest(
      new Request("https://mcp-admin-preview.gogocash.co/authorize"),
      {},
    );
    assert.equal(response.status, 503);
  });

  it("redirects /authorize to Access with PKCE state stored in KV", async () => {
    const kv = new Map<string, string>();
    const response = await handleAccessOAuthRequest(
      new Request(
        "https://mcp-admin-preview.gogocash.co/authorize?client_id=cursor",
      ),
      {
        ...accessEnv,
        OAUTH_KV: {
          get: async (key) => kv.get(key) ?? null,
          put: async (key, value) => {
            kv.set(key, value);
          },
        },
        OAUTH_PROVIDER: {
          parseAuthRequest: async () => ({
            clientId: "cursor",
            redirectUri: "cursor://anysphere.cursor-mcp/oauth/callback",
            scope: ["mcp"],
          }),
          completeAuthorization: async () => ({
            redirectTo: "cursor://callback",
          }),
        },
      },
    );
    assert.equal(response.status, 302);
    const location = response.headers.get("location") ?? "";
    assert.match(location, /code_challenge=/);
    assert.match(
      location,
      /redirect_uri=https%3A%2F%2Fmcp-admin-preview.gogocash.co%2Fcallback/,
    );
    assert.equal(kv.size, 1);
  });

  it("ignores a forged Host header when building the Access redirect", async () => {
    const kv = new Map<string, string>();
    const response = await handleAccessOAuthRequest(
      new Request("https://evil.example/authorize?client_id=cursor"),
      {
        ...accessEnv,
        OAUTH_KV: {
          get: async (key) => kv.get(key) ?? null,
          put: async (key, value) => {
            kv.set(key, value);
          },
        },
        OAUTH_PROVIDER: {
          parseAuthRequest: async () => ({
            clientId: "cursor",
            redirectUri: "cursor://anysphere.cursor-mcp/oauth/callback",
            scope: ["mcp"],
          }),
          completeAuthorization: async () => ({
            redirectTo: "cursor://callback",
          }),
        },
      },
    );
    const location = response.headers.get("location") ?? "";
    assert.equal(location.includes("evil.example"), false);
    assert.match(location, /mcp-admin-preview.gogocash.co/);
  });

  // Registration checks redirects, but a client registered before the
  // allowlist keeps its stored redirect, and parseAuthRequest only matches
  // the request against that stored value. /authorize applies the policy too.
  for (const redirectUri of [
    "microsoft-edge:https://evil.example/cb",
    "web+x://cb",
  ]) {
    it(`refuses /authorize for a stored redirect the policy no longer allows: ${redirectUri}`, async () => {
      const kv = new Map<string, string>();
      const response = await handleAccessOAuthRequest(
        new Request(
          `https://mcp-admin-preview.gogocash.co/authorize?client_id=legacy&redirect_uri=${encodeURIComponent(redirectUri)}`,
        ),
        {
          ...accessEnv,
          OAUTH_KV: {
            get: async (key) => kv.get(key) ?? null,
            put: async (key, value) => {
              kv.set(key, value);
            },
          },
          OAUTH_PROVIDER: {
            parseAuthRequest: async () => ({
              clientId: "legacy",
              redirectUri,
              scope: ["mcp"],
            }),
            completeAuthorization: async () => {
              throw new Error("authorize must not complete");
            },
          },
        },
      );
      assert.equal(response.status, 400);
      assert.equal(response.headers.get("location"), null);
      assert.equal(kv.size, 0);
    });
  }

  it("rejects a callback without state", async () => {
    const response = await handleAccessOAuthRequest(
      new Request("https://mcp-admin-preview.gogocash.co/callback?code=abc"),
      {
        ...accessEnv,
        OAUTH_KV: {
          get: async () => null,
          put: async () => undefined,
        },
        OAUTH_PROVIDER: {
          parseAuthRequest: async () => ({
            clientId: "x",
            redirectUri: "cursor://anysphere.cursor-mcp/oauth/callback",
            scope: [],
          }),
          completeAuthorization: async () => ({ redirectTo: "/" }),
        },
      },
    );
    assert.equal(response.status, 400);
  });
});

const ACCESS_ISS =
  "https://example.cloudflareaccess.com/cdn-cgi/access/sso/oidc/x";

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

async function rsaKeyPair(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
}

async function signRs256Jwt(
  privateKey: CryptoKey,
  payload: Record<string, unknown>,
  kid: string,
): Promise<string> {
  const header = bytesToBase64Url(
    new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT", kid })),
  );
  const body = bytesToBase64Url(
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      privateKey,
      new TextEncoder().encode(`${header}.${body}`),
    ),
  );
  return `${header}.${body}.${bytesToBase64Url(signature)}`;
}

describe("verifyPresentedAccessJwt", () => {
  const accessEnv = {
    ACCESS_CLIENT_ID: "id",
    ACCESS_CLIENT_SECRET: "secret",
    ACCESS_TOKEN_URL: `${ACCESS_ISS}/token`,
    ACCESS_AUTHORIZATION_URL: `${ACCESS_ISS}/authorization`,
    ACCESS_JWKS_URL: `${ACCESS_ISS}/certs`,
  };

  it("verifies RS256 iss/aud/exp and caches JWKS", async () => {
    clearAccessJwksCache();
    const kid = "test-key";
    const { publicKey, privateKey } = await rsaKeyPair();
    const jwk = (await crypto.subtle.exportKey("jwk", publicKey)) as JsonWebKey;
    const token = await signRs256Jwt(
      privateKey,
      {
        exp: Math.floor(Date.now() / 1000) + 3600,
        iss: ACCESS_ISS,
        aud: "id",
        email: "ops@gogocash.co",
      },
      kid,
    );
    let fetches = 0;
    const fetchImpl: typeof fetch = async () => {
      fetches += 1;
      return new Response(JSON.stringify({ keys: [{ ...jwk, kid }] }), {
        headers: { "content-type": "application/json" },
      });
    };
    const payload = (await verifyPresentedAccessJwt(
      token,
      accessEnv,
      fetchImpl,
    )) as { email?: string };
    await verifyPresentedAccessJwt(token, accessEnv, fetchImpl);
    assert.equal(payload.email, "ops@gogocash.co");
    assert.equal(fetches, 1);
  });

  it("rejects expired, wrong-audience, and unsigned tokens", async () => {
    clearAccessJwksCache();
    const kid = "test-key";
    const { publicKey, privateKey } = await rsaKeyPair();
    const jwk = (await crypto.subtle.exportKey("jwk", publicKey)) as JsonWebKey;
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify({ keys: [{ ...jwk, kid }] }), {
        headers: { "content-type": "application/json" },
      });
    const expired = await signRs256Jwt(
      privateKey,
      {
        exp: Math.floor(Date.now() / 1000) - 30,
        iss: ACCESS_ISS,
        aud: "id",
      },
      kid,
    );
    const wrongAud = await signRs256Jwt(
      privateKey,
      {
        exp: Math.floor(Date.now() / 1000) + 3600,
        iss: ACCESS_ISS,
        aud: "other-client",
      },
      kid,
    );
    await assert.rejects(
      () => verifyPresentedAccessJwt(expired, accessEnv, fetchImpl),
      /expired token/,
    );
    await assert.rejects(
      () => verifyPresentedAccessJwt(wrongAud, accessEnv, fetchImpl),
      /audience mismatch/,
    );
    await assert.rejects(
      () => verifyPresentedAccessJwt("not-a-jwt", accessEnv, fetchImpl),
      /invalid token/,
    );
  });

  it("refetches JWKS when the kid is missing from cache", async () => {
    clearAccessJwksCache();
    const pairA = await rsaKeyPair();
    const pairB = await rsaKeyPair();
    const jwkA = {
      ...((await crypto.subtle.exportKey(
        "jwk",
        pairA.publicKey,
      )) as JsonWebKey),
      kid: "kid-a",
    };
    const jwkB = {
      ...((await crypto.subtle.exportKey(
        "jwk",
        pairB.publicKey,
      )) as JsonWebKey),
      kid: "kid-b",
    };
    const claims = {
      exp: Math.floor(Date.now() / 1000) + 3600,
      iss: ACCESS_ISS,
      aud: "id",
    };
    const tokenA = await signRs256Jwt(pairA.privateKey, claims, "kid-a");
    const tokenB = await signRs256Jwt(pairB.privateKey, claims, "kid-b");
    let fetches = 0;
    const fetchImpl: typeof fetch = async () => {
      fetches += 1;
      const keys = fetches === 1 ? [jwkA] : [jwkA, jwkB];
      return new Response(JSON.stringify({ keys }), {
        headers: { "content-type": "application/json" },
      });
    };
    await verifyPresentedAccessJwt(tokenA, accessEnv, fetchImpl);
    await verifyPresentedAccessJwt(tokenB, accessEnv, fetchImpl);
    assert.equal(fetches, 2);
  });
});
