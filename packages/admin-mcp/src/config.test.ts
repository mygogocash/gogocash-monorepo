import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveAdminMcpConfig } from "./config.js";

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
});
