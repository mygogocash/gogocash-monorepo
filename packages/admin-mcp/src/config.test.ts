import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { adminMcpWritesAllowed, resolveAdminMcpConfig } from "./config.js";

describe("resolveAdminMcpConfig", () => {
  it("defaults to api-preview and writes off", () => {
    const config = resolveAdminMcpConfig({});
    assert.equal(config.apiUrl, "https://api-preview.gogocash.co");
    assert.equal(config.writesEnabled, false);
  });

  it("refuses production without the allow flag", () => {
    assert.throws(
      () =>
        resolveAdminMcpConfig({
          GOGOCASH_API_URL: "https://api.gogocash.co",
        }),
      /GOGOCASH_ADMIN_MCP_ALLOW_PRODUCTION=1/,
    );
  });

  it("allows production only with the exact flag", () => {
    const config = resolveAdminMcpConfig({
      GOGOCASH_API_URL: "https://api.gogocash.co",
      GOGOCASH_ADMIN_MCP_ALLOW_PRODUCTION: "1",
    });
    assert.equal(config.apiUrl, "https://api.gogocash.co");
  });

  it("reads GOGOCASH_ACCESS_JWT separately from a presented admin JWT", () => {
    const config = resolveAdminMcpConfig({
      GOGOCASH_ACCESS_JWT: "access",
      GOGOCASH_ADMIN_JWT: "presented",
    });
    assert.equal(config.accessJwt, "access");
    assert.equal(config.presentedJwt, "presented");
  });

  it("refuses Railway app hosts and http preview", () => {
    assert.throws(
      () =>
        resolveAdminMcpConfig({
          GOGOCASH_API_URL: "https://gogocash-api.up.railway.app",
        }),
      /not preview/,
    );
    assert.throws(
      () =>
        resolveAdminMcpConfig({
          GOGOCASH_API_URL: "http://api-preview.gogocash.co",
        }),
      /not preview/,
    );
  });

  it("refuses writes against production even with both flags", () => {
    assert.throws(
      () =>
        resolveAdminMcpConfig({
          GOGOCASH_API_URL: "https://api.gogocash.co",
          GOGOCASH_ADMIN_MCP_ALLOW_PRODUCTION: "1",
          GOGOCASH_ADMIN_MCP_WRITES: "1",
        }),
      /production API: write confirmations are model-supplied/,
    );
  });

  it("refuses writes against api-beta, the other production host", () => {
    assert.throws(
      () =>
        resolveAdminMcpConfig({
          GOGOCASH_API_URL: "https://api-beta.gogocash.co",
          GOGOCASH_ADMIN_MCP_ALLOW_PRODUCTION: "1",
          GOGOCASH_ADMIN_MCP_WRITES: "1",
        }),
      /production API/,
    );
  });

  it("still allows writes against preview when the flag is set", () => {
    const config = resolveAdminMcpConfig({
      GOGOCASH_API_URL: "https://api-preview.gogocash.co",
      GOGOCASH_ADMIN_MCP_WRITES: "1",
    });
    assert.equal(config.writesEnabled, true);
  });
});

describe("adminMcpWritesAllowed", () => {
  it("refuses writes against both production hosts with the flag", () => {
    assert.equal(adminMcpWritesAllowed("https://api.gogocash.co", "1"), false);
    assert.equal(
      adminMcpWritesAllowed("https://api-beta.gogocash.co", "1"),
      false,
    );
  });

  it("allows writes against preview and loopback with the exact flag", () => {
    assert.equal(
      adminMcpWritesAllowed("https://api-preview.gogocash.co", "1"),
      true,
    );
    assert.equal(adminMcpWritesAllowed("http://localhost:3000", "1"), true);
  });

  it("enables writes only for the exact flag value 1", () => {
    assert.equal(
      adminMcpWritesAllowed("https://api-preview.gogocash.co", undefined),
      false,
    );
    assert.equal(
      adminMcpWritesAllowed("https://api-preview.gogocash.co", "true"),
      false,
    );
  });
});
