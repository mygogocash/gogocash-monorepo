import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkClientRegistration, isAllowedRedirectUri } from "./client-registration.js";

describe("client registration policy", () => {
  it("accepts loopback, native app and approved hosted client redirects", () => {
    for (const uri of [
      "http://localhost:33418/callback",
      "http://127.0.0.1:6274/oauth/callback",
      "http://[::1]:8080/cb",
      "cursor://anysphere.cursor-mcp/oauth/callback",
      "vscode://vscode.mcp/callback",
      "vscode-insiders://vscode.mcp/callback",
      // RFC 8252 7.1 reverse-DNS private-use scheme.
      "com.example.mcpclient:/oauth/callback",
      "https://claude.ai/api/mcp/auth_callback",
      "https://claude.com/api/mcp/auth_callback",
      "https://chatgpt.com/connector_platform_oauth_redirect",
      "https://chatgpt.com/connector/oauth/AbC_123-xyz",
    ]) {
      assert.equal(isAllowedRedirectUri(uri), true, uri);
    }
  });

  it("rejects redirects that could deliver an operator's code to another web origin", () => {
    for (const uri of [
      "https://evil.example/cb",
      "http://evil.example/cb",
      "http://localhost.evil.example/cb",
      "https://claude.ai/somewhere-else",
      "https://claude.ai/api/mcp/auth_callback?next=https://evil.example",
      "https://chatgpt.com/connector/oauth/",
      "https://chatgpt.com/connector/oauth/abc/../../evil",
      "https://chatgpt.com/connector/oauth/abc?next=https://evil.example",
      "https://chatgpt.com/connector/oauth/abc#x",
      "https://chatgpt.com.evil.example/connector/oauth/abc",
      "https://evil.example/connector_platform_oauth_redirect",
      "https://chatgpt.com/connector_platform_oauth_redirect?x=1",
      "http://user:pass@localhost/cb",
      "javascript:alert(1)",
      "data:text/html,hi",
      "file:///etc/passwd",
      // Not a known client and not reverse-DNS: browsers and operating systems
      // can route schemes like these to a web origin, so a denylist never
      // proves the redirect stays on the operator's device.
      "x-safari-https://evil.example/cb",
      "intent://evil.example/#Intent;scheme=https;end",
      "googlechrome://evil.example/cb",
      "microsoft-edge:https://evil.example/cb",
      "mailto:attacker@evil.example",
      // A web page can claim these with navigator.registerProtocolHandler.
      "web+mcp://cb",
      "magnet:?xt=urn:x",
      "webcal://evil.example/cb",
      "irc://evil.example/cb",
      "not a url",
      42,
    ]) {
      assert.equal(isAllowedRedirectUri(uri), false, String(uri));
    }
  });

  it("refuses registration when any redirect is not allowed", () => {
    const result = checkClientRegistration({
      clientMetadata: {
        redirect_uris: ["http://localhost:3000/cb", "https://evil.example/cb"],
      },
    });
    assert.equal(result?.code, "invalid_redirect_uri");
    assert.equal(result?.status, 400);
  });

  it("refuses registration without redirect_uris", () => {
    assert.equal(checkClientRegistration({ clientMetadata: {} })?.code, "invalid_redirect_uri");
    assert.equal(
      checkClientRegistration({ clientMetadata: { redirect_uris: [] } })?.code,
      "invalid_redirect_uri",
    );
  });

  it("allows registration when every redirect is allowed", () => {
    assert.equal(
      checkClientRegistration({
        clientMetadata: { redirect_uris: ["cursor://anysphere.cursor-mcp/oauth/callback"] },
      }),
      undefined,
    );
  });
});
