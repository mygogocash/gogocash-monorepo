import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { EDGE_HEADER, HOP_BY_HOP, SPOOFABLE_HEADERS, rebuildForwardedHeaders } from "../src/forwarded-headers.ts";

// The headers an admin call forwards, as the gateway's forwardForAdmin sends them
// (infra/cloudflare/gateway/gateway.mjs), minus the edge secret: the Worker holds
// no CF_EDGE_SECRET, so it never injects the edge header (design D5).

const GATEWAY = readFileSync(new URL("../../../infra/cloudflare/gateway/gateway.mjs", import.meta.url), "utf8");

/** The quoted strings inside the first literal that `opener` matches, in source order. */
function literalStrings(source: string, opener: RegExp): string[] {
  const match = opener.exec(source);
  if (!match) throw new Error(`the gateway literal ${opener} is not in gateway.mjs`);
  return [...match[1].matchAll(/"([^"]+)"/g)].map((quoted) => quoted[1]);
}

const CLIENT_IPS = ["203.0.113.7", "2001:db8::7"];
const HOP_BY_HOP_NAMES = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"];
const SPOOFABLE_NAMES = ["x-real-ip", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded", "true-client-ip", "x-client-ip", "x-cluster-client-ip"];

/** Alternate upper and lower case through the name, so the lookup is tested in mixed case. */
const mixedCase = (name: string): string => name.replace(/[a-z]/g, (letter, offset) => (offset % 2 ? letter.toUpperCase() : letter));

describe("rebuildForwardedHeaders", () => {
  it("keeps the gateway's header lists and rules, pinned to its source", () => {
    expect(literalStrings(GATEWAY, /export const SPOOFABLE_HEADERS = Object\.freeze\(\[([^\]]*)\]\)/)).toEqual([...SPOOFABLE_HEADERS]);
    expect(literalStrings(GATEWAY, /const HOP_BY_HOP = new Set\(\[([^\]]*)\]\)/)).toEqual([...HOP_BY_HOP]);
    expect(GATEWAY).toContain('export const DEFAULT_EDGE_HEADER = "x-edge-auth";');
    expect(EDGE_HEADER).toBe("x-edge-auth");
    expect(GATEWAY).toContain('return lower === "cookie" || lower.startsWith("cf-") || lower.startsWith("x-middleware-");');
    expect(GATEWAY).toContain("if (!isAdminPrivateHeader(name.toLowerCase())) inbound.append(name, value);");
    expect(GATEWAY).toContain("if (HOP_BY_HOP.has(lower) || SPOOFABLE_HEADERS.includes(lower) || lower === edgeHeader) continue;");
    expect(GATEWAY).toContain('headers.set("x-real-ip", client);');
    expect(GATEWAY).toContain('headers.set("x-forwarded-for", client);');
  });

  it("removes each client-supplied proxy header, in any case and repeated, and pins the staff IP", () => {
    for (const ip of CLIENT_IPS) {
      for (const name of SPOOFABLE_NAMES) {
        const incoming = new Headers();
        incoming.append(mixedCase(name), "6.6.6.6");
        incoming.append(name, "7.7.7.7");
        const out = rebuildForwardedHeaders(incoming, ip);
        for (const value of out.values()) expect(value, name).not.toMatch(/6\.6\.6\.6|7\.7\.7\.7/);
        expect(out.get("x-real-ip"), name).toBe(ip);
        expect(out.get("x-forwarded-for"), name).toBe(ip);
        // Only the two pinned names survive; the other spoofable names are gone.
        expect(out.has(name), name).toBe(name === "x-real-ip" || name === "x-forwarded-for");
      }
    }
  });

  it("drops hop-by-hop headers, the edge header, cookies and Cloudflare internals, and never adds an edge header", () => {
    const incoming = new Headers();
    for (const name of [...HOP_BY_HOP_NAMES, "x-edge-auth", "cookie", "cf-connecting-ip", "cf-ray", "x-middleware-subrequest"]) {
      incoming.append(mixedCase(name), "guess");
    }
    const out = rebuildForwardedHeaders(incoming, "203.0.113.7");
    for (const name of [...HOP_BY_HOP_NAMES, "x-edge-auth", "cookie", "cf-connecting-ip", "cf-ray", "x-middleware-subrequest"]) {
      expect(out.has(name), name).toBe(false);
    }
    expect([...out.keys()].some((name) => name.startsWith("x-edge"))).toBe(false);
    expect([...out.keys()].sort()).toEqual(["x-forwarded-for", "x-real-ip"]);
  });

  it("keeps every other header with its value byte-equal", () => {
    const kept: Record<string, string> = {
      authorization: "Bearer test-token-1",
      "content-type": "application/json; charset=utf-8",
      "content-length": "17",
      "content-encoding": "identity",
      origin: "https://admin-preview.gogocash.co",
      "if-none-match": '"etag-1"',
      "accept-language": "th-TH,en;q=0.8",
      "x-app-locale": "th",
      "idempotency-key": "key-1",
    };
    const incoming = new Headers(kept);
    const out = rebuildForwardedHeaders(incoming, "2001:db8::7");
    for (const [name, value] of Object.entries(kept)) expect(out.get(name), name).toBe(value);
  });

  it("leaves the incoming headers unchanged", () => {
    const incoming = new Headers({ "x-forwarded-for": "6.6.6.6", cookie: "a=b" });
    rebuildForwardedHeaders(incoming, "203.0.113.7");
    expect(incoming.get("x-forwarded-for")).toBe("6.6.6.6");
    expect(incoming.get("cookie")).toBe("a=b");
  });
});
