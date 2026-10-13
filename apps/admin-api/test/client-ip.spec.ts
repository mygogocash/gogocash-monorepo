import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { isClientIp } from "../src/client-ip.ts";

// The admin-api refuses exactly the calls the gateway's AdminUpstream
// refuses (infra/cloudflare/gateway/gateway.mjs isClientIp).

const GATEWAY = readFileSync(new URL("../../../infra/cloudflare/gateway/gateway.mjs", import.meta.url), "utf8");

describe("isClientIp", () => {
  it("keeps the gateway's own rule, pinned to its source", () => {
    expect(GATEWAY).toContain(String.raw`const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;`);
    expect(GATEWAY).toContain("const IPV6_CHARACTERS = /^[0-9a-f:.]+$/i;");
    expect(GATEWAY).toContain('return new URL(`http://[${value}]/`).hostname !== "[::]";');
  });

  it("takes one literal IPv4 or IPv6 address and nothing else", () => {
    for (const ip of ["203.0.113.7", "0.0.0.0", "255.255.255.255", "2001:db8::1", "::1", "::ffff:192.0.2.1"]) expect(isClientIp(ip), ip).toBe(true);
    for (const ip of [undefined, 7, "", "256.1.1.1", "1.2.3", "01.2.3.4", "1.2.3.4:80", "10.0.0.1, 10.0.0.2", ":::", "::", "a:b", "fe80::1%en0", "localhost"]) {
      expect(isClientIp(ip), String(ip)).toBe(false);
    }
  });
});
