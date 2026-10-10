import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { sanitiseLogUrl as apiSanitiseLogUrl } from "../../../apps/api/src/common/sanitise-log-url.ts";
// The program's W0 canary-token scan (#3029), reused as the oracle.
import { createCanaryToken, scanSinks } from "../../../scripts/migration/lib/canary-scan.mjs";
import { redactUrl, sanitiseLogUrl } from "../src/redact.ts";

/** Every place a secret can sit in a URL a Worker might record. */
function plantedUrls(token: string): string[] {
  const percentEncoded = [...token].map((character) => `%${character.charCodeAt(0).toString(16)}`).join("");
  const base64 = Buffer.from(token).toString("base64");
  return [
    `/involve/postback?token=${token}`,
    `/involve/postback?a=1&token=${token}&b=2`,
    `/x?token=${token}&token=${token}`,
    `/x?token=${percentEncoded}`,
    `/x?token=${base64}`,
    `/x?auth=Bearer%20${token}`,
    `/x?token=${token}#fragment`,
    `https://api-preview.example.test/webhooks/x?secret=${token}`,
    `/bot123456:${token}/sendMessage`,
    `https://api.telegram.org/bot123456:${token}/getUpdates?offset=7`,
    `https://api.telegram.org/bot123456%3A${token}/sendMessage`,
    `/bot123456%3a${token}`,
    `/BOT123456:${token}/x`,
    `/proxy/bot987:${token}/file/photo.jpg?token=${token}`,
  ];
}

describe("redactUrl: the W0 canary scan finds nothing", () => {
  it("leaves no form of a planted token in any redacted URL", () => {
    const token = createCanaryToken();
    const sink = mkdtempSync(join(tmpdir(), "edge-kit-canary-"));
    try {
      const output = plantedUrls(token).map(redactUrl);
      writeFileSync(join(sink, "redacted.log"), output.join("\n"));
      // A control file that keeps the token proves the scan can see it.
      writeFileSync(join(sink, "control.log"), plantedUrls(token).join("\n"));
      const { files, hits } = scanSinks(token, [sink]);
      expect(files).toBe(2);
      expect(hits).toEqual([join(sink, "control.log")]);
    } finally {
      rmSync(sink, { recursive: true, force: true });
    }
  });

  it("keeps the shape a reader needs: path, parameter names, the bot method", () => {
    expect(redactUrl("/involve/postback?a=1&token=s3cret")).toBe("/involve/postback?a=[redacted]&token=[redacted]");
    expect(redactUrl("https://api.telegram.org/bot123:ABC-def_1/sendMessage?chat_id=9")).toBe(
      "https://api.telegram.org/bot[redacted]/sendMessage?chat_id=[redacted]",
    );
    expect(redactUrl("/bot123/not-a-token")).toBe("/bot123/not-a-token");
    expect(redactUrl("/robot123:x")).toBe("/robot123:x");
  });
});

describe("sanitiseLogUrl", () => {
  it("is the API's sanitiseLogUrl, on a corpus", () => {
    for (const url of ["/x", "/x?", "/x?a=1&b", "/x?token=a=b", "/x?=v", "/x?a&&b=", "/x?a=1#f", "/p%20q?x=%2F", "?only", "/x?a=1?b=2", ""]) {
      expect(sanitiseLogUrl(url)).toBe(apiSanitiseLogUrl(url));
    }
  });

  it("shares the API's known limit: a secret sent as a bare query name is kept", () => {
    // Names are kept on purpose (they make logs debuggable). A caller must
    // never put a secret in a parameter name.
    expect(redactUrl("/x?bare-secret")).toBe("/x?bare-secret=[redacted]");
  });
});
