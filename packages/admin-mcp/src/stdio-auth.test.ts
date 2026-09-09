import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveAdminMcpConfig } from "./config.js";
import {
  isMcpChannelAdminToken,
  resolveStdioAdminToken,
} from "./stdio-auth.js";

function unsignedJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(
    JSON.stringify({ alg: "none", typ: "JWT" }),
  ).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

describe("stdio MCP token class", () => {
  it("accepts only session_channel mcp admin access tokens", () => {
    assert.equal(
      isMcpChannelAdminToken(
        unsignedJwt({ typ: "admin_access", session_channel: "mcp" }),
      ),
      true,
    );
    assert.equal(
      isMcpChannelAdminToken(
        unsignedJwt({ typ: "admin_access", session_channel: "web" }),
      ),
      false,
    );
  });

  it("refuses an admin session JWT in GOGOCASH_ACCESS_JWT", async () => {
    const config = resolveAdminMcpConfig({
      GOGOCASH_ACCESS_JWT: unsignedJwt({
        typ: "admin_access",
        session_channel: "web",
      }),
    });
    await assert.rejects(
      () => resolveStdioAdminToken(config, async () => "should-not-run"),
      /not an admin session token/,
    );
  });

  it("exchanges a Cloudflare Access JWT instead of sending it to /admin/*", async () => {
    const config = resolveAdminMcpConfig({
      GOGOCASH_ACCESS_JWT: "access-jwt",
    });
    const token = await resolveStdioAdminToken(config, async () => "mcp-token");
    assert.equal(token, "mcp-token");
  });

  it("refuses a web login JWT", async () => {
    const config = resolveAdminMcpConfig({
      GOGOCASH_ADMIN_JWT: unsignedJwt({
        typ: "admin_access",
        session_channel: "web",
      }),
    });
    await assert.rejects(
      () => resolveStdioAdminToken(config, async () => "should-not-run"),
      /Refusing a web\/native admin JWT/,
    );
  });

  it("reuses an already-minted MCP-channel token", async () => {
    const mcp = unsignedJwt({
      typ: "admin_access",
      session_channel: "mcp",
    });
    const config = resolveAdminMcpConfig({ GOGOCASH_ADMIN_JWT: mcp });
    const token = await resolveStdioAdminToken(config, async () => {
      throw new Error("must not exchange");
    });
    assert.equal(token, mcp);
  });

  it("refuses a native admin JWT", async () => {
    const config = resolveAdminMcpConfig({
      GOGOCASH_ADMIN_JWT: unsignedJwt({
        typ: "admin_access",
        session_channel: "native",
      }),
    });
    await assert.rejects(
      () => resolveStdioAdminToken(config, async () => "should-not-run"),
      /Refusing a web\/native admin JWT/,
    );
  });

  it("prefers GOGOCASH_ACCESS_JWT over a presented web JWT", async () => {
    const config = resolveAdminMcpConfig({
      GOGOCASH_ACCESS_JWT: "access-jwt",
      GOGOCASH_ADMIN_JWT: unsignedJwt({
        typ: "admin_access",
        session_channel: "web",
      }),
    });
    const token = await resolveStdioAdminToken(config, async () => "mcp-token");
    assert.equal(token, "mcp-token");
  });

  it("requires GOGOCASH_ACCESS_JWT when nothing is presented", async () => {
    const config = resolveAdminMcpConfig({});
    await assert.rejects(
      () => resolveStdioAdminToken(config, async () => "should-not-run"),
      /GOGOCASH_ACCESS_JWT is required/,
    );
  });
});
