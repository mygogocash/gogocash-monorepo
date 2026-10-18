import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  inviteSmartLink,
  questSmartLinkHref,
  shopSmartLinkHref,
} from "@mobile/navigation/smartLinkRoutes";

const appRoot = path.resolve(__dirname, "../..");
const read = (name: string) => readFileSync(path.join(appRoot, name), "utf8");

/**
 * The body of one top-level `location <selector> { … }` block: up to its own
 * closing line, not the `}` of a `${VAR}` inside it.
 */
function locationBody(nginx: string, selector: string): string {
  const start = nginx.indexOf(`location ${selector} {`);
  if (start < 0) throw new Error(`nginx.conf.template has no location "${selector}"`);
  return nginx.slice(start, nginx.indexOf("\n    }", start) + 6);
}

describe("nginx > share smart links proxy to the API's share module", () => {
  const nginx = read("nginx.conf.template");

  it.each([
    ["^~ /q/", "/share/q/"],
    ["^~ /s/", "/share/s/"],
    ["^~ /i/", "/share/i/"],
    ["^~ /share/og/", "/share/og/"],
  ])("location %s → https://${SHARE_API_HOST}%s, cookies dropped, no headers of its own", (selector, upstream) => {
    const body = locationBody(nginx, selector);
    expect(body).toContain(`proxy_pass https://\${SHARE_API_HOST}${upstream};`);
    expect(body).toContain("proxy_set_header Host ${SHARE_API_HOST};");
    expect(body).toContain("proxy_ssl_server_name on;");
    expect(body).toContain("proxy_ssl_name ${SHARE_API_HOST};");
    expect(body).toContain("proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;");
    // Public routes: a member's app-origin cookies never reach them.
    expect(body).toContain('proxy_set_header Cookie "";');
    // The member's request reached us through Cloudflare, which stamps
    // CF-Connecting-IP on it. Forwarded to the API's own Cloudflare edge, that
    // header reads as a second pass through Cloudflare and is refused with
    // Error 1000, a 403 (production, 2026-10-18). Cleared, the edge stamps
    // our nginx's address instead and the page is served.
    expect(body).toContain('proxy_set_header CF-Connecting-IP "";');
    // The API sends the page's own strict CSP; an nginx copy would stack on it.
    expect(body).not.toMatch(/add_header/);
  });

  it("names no other new upstream variable", () => {
    const variables = new Set(nginx.match(/\$\{[A-Z_]+\}/g));
    expect([...variables].sort()).toEqual([
      "${FIREBASE_HELPER_HOST}",
      "${PORT}",
      "${SHARE_API_HOST}",
    ]);
  });

  it("Dockerfile.web > substitutes the share API host at runtime, defaulting to production", () => {
    const dockerfile = read("Dockerfile.web");
    expect(dockerfile).toContain("ARG SHARE_API_HOST=api.gogocash.co");
    expect(dockerfile).toContain("ENV SHARE_API_HOST=$SHARE_API_HOST");
    expect(dockerfile).toContain("NGINX_ENVSUBST_FILTER=^(PORT|FIREBASE_HELPER_HOST|SHARE_API_HOST)$");
  });

  it.each(["Dockerfile.web.depot", "Dockerfile.web.railway"])(
    "%s > bakes EXPO_PUBLIC_API_URL's bare https host in and refuses anything else",
    (name) => {
      const dockerfile = read(name);
      expect(dockerfile).toContain('share_api_host="${EXPO_PUBLIC_API_URL#https://}"');
      expect(dockerfile).toContain('""|*[!A-Za-z0-9.-]*) echo "Invalid EXPO_PUBLIC_API_URL for the share proxy');
      expect(dockerfile).toContain('| sed "s/\\${SHARE_API_HOST}/${share_api_host}/g"');
      // A leftover variable would stop nginx from booting; the build fails first.
      expect(dockerfile).toContain("! grep -q 'SHARE_API_HOST' /tmp/nginx.conf.template");
    },
  );
});

describe("smart link routes in the app", () => {
  it("quest > goes to the quest with every query parameter kept", () => {
    expect(
      questSmartLinkHref({ questId: "6716f0a1b2c3d4e5f6a7b8c9", ref: "K7M2QX", utm_source: "line" }),
    ).toBe("/quest/6716f0a1b2c3d4e5f6a7b8c9?ref=K7M2QX&utm_source=line");
    expect(questSmartLinkHref({ questId: "6716f0a1b2c3d4e5f6a7b8c9" })).toBe(
      "/quest/6716f0a1b2c3d4e5f6a7b8c9",
    );
  });

  it("shop > goes to the shop page, query and repeated params kept and encoded", () => {
    expect(shopSmartLinkHref({ shop: "6716f0a1b2c3d4e5f6a7b8ca", ref: "K7M2QX", tag: ["a b", "c&d"] })).toBe(
      "/shop/6716f0a1b2c3d4e5f6a7b8ca?ref=K7M2QX&tag=a%20b&tag=c%26d",
    );
  });

  it("missing or junk ids > land on home with the ref kept", () => {
    expect(questSmartLinkHref({ ref: "K7M2QX" })).toBe("/?ref=K7M2QX");
    expect(shopSmartLinkHref({ shop: "///", ref: "K7M2QX" })).toBe("/?ref=K7M2QX");
  });

  it("ids are normalised, never passed through raw", () => {
    expect(questSmartLinkHref({ questId: "../../wallet" })).toBe("/quest/wallet");
    expect(shopSmartLinkHref({ shop: "<script>" })).toBe("/shop/script");
  });

  it("invite > captures the path code as a ?ref= link and goes home with it", () => {
    expect(inviteSmartLink({ code: "k7m2qx", utm_source: "line" })).toEqual({
      captureUrl: "/?ref=k7m2qx",
      href: "/?ref=k7m2qx&utm_source=line",
      homeHref: "/?utm_source=line",
    });
  });

  it("invite > the path code wins over a ref the link also carried", () => {
    expect(inviteSmartLink({ code: "K7M2QX", ref: "ZZZZZZ" })).toEqual({
      captureUrl: "/?ref=K7M2QX",
      href: "/?ref=K7M2QX",
      homeHref: "/",
    });
  });

  it("invite > no usable code → nothing to capture, straight home", () => {
    expect(inviteSmartLink({ code: "<>" })).toEqual({ captureUrl: null, href: "/", homeHref: "/" });
    expect(inviteSmartLink({})).toEqual({ captureUrl: null, href: "/", homeHref: "/" });
  });
});
