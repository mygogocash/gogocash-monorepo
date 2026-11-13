import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { JSON_LD_SCRIPT, LINE_AUTH_RETURN_SCRIPT } from "@mobile/web/indexHtmlInline";

import RootDocument from "../../app/+html";
import { installedExpoBootstrapScript } from "../test-support/expoStaticHtml";

// app/+html.tsx reads the server document through expo-router/html, whose real
// entry loads React Navigation and react-native, which Node cannot. With no
// server document the render holds only what app/+html.tsx itself writes;
// Expo's own nodes add no inline script but the hydrate flag pinned below.
vi.mock("expo-router/html", () => ({ useServerDocumentContext: () => ({}) }));

const nginx = readFileSync(
  path.resolve(__dirname, "../../nginx.conf.template"),
  "utf8",
);

const indexHtml = readFileSync(
  path.resolve(__dirname, "../../public/index.html"),
  "utf8",
);

/**
 * The `'sha256-…'` CSP source for every inline `<script>` in `index.html`.
 *
 * A CSP hash source pins the exact text content of the element, so this hashes
 * the bytes between each opening `<script>` (WITHOUT a `src`, i.e. inline) and
 * its closing tag — the same computation a browser runs. The hash lives in
 * `nginx.conf.template` while the script lives in `index.html`; nothing else
 * couples them, so editing an inline script silently invalidates its pin. The
 * tests below recompute from source and fail on that drift (#1264).
 */
function inlineScriptHashes(html: string): string[] {
  return inlineScripts(html).map(cspHash);
}

/** The text of every inline `<script>` (one WITHOUT a `src`) in `html`. */
function inlineScripts(html: string): string[] {
  const inlineScript = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;
  return [...html.matchAll(inlineScript)].map((match) => match[1]);
}

function cspHash(script: string): string {
  return `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
}

const miniAppFramePolicy =
  "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org https://line.me https://*.line.me";
const heatmapFramePolicy =
  "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org https://line.me https://*.line.me https://us.posthog.com";

const requiredCompleteDirectives = [
  "default-src",
  "base-uri",
  "object-src",
  "script-src",
  "connect-src",
  "img-src",
  "style-src",
  "font-src",
  "frame-src",
  "worker-src",
  "manifest-src",
  "form-action",
  "frame-ancestors",
] as const;

function headerValues(name: string): string[] {
  const pattern = new RegExp(
    `add_header\\s+${name}\\s+"([^"]+)"\\s+always\\s*;`,
    "g",
  );
  return [...nginx.matchAll(pattern)].map((match) => match[1]);
}

/**
 * Split the template into `location` blocks with brace matching.
 *
 * `headerValues` above scans the raw file, so it cannot see WHERE a header
 * lives — and placement is the whole game here: nginx does NOT merge
 * `add_header` across levels, so a block that sets any header of its own
 * inherits none. A file-wide regex therefore reports a policy as present while
 * the location actually serving the document sends nothing.
 */
function parseLocationBlocks(
  conf: string,
): { selector: string; body: string }[] {
  const blocks: { selector: string; body: string }[] = [];
  // Anchored to the start of a line, and the selector may not span one: the
  // template's own comments contain the word "per-location", which an
  // unanchored match happily treats as a block opener and then swallows
  // everything up to the next brace.
  const opener = /^[ \t]*location\s+([^{\n]+?)\s*\{/gm;
  let match: RegExpExecArray | null;
  while ((match = opener.exec(conf)) !== null) {
    let depth = 1;
    let cursor = opener.lastIndex;
    while (cursor < conf.length && depth > 0) {
      if (conf[cursor] === "{") depth += 1;
      else if (conf[cursor] === "}") depth -= 1;
      cursor += 1;
    }
    blocks.push({
      selector: match[1].trim(),
      body: conf.slice(opener.lastIndex, cursor - 1),
    });
  }
  return blocks;
}

function locationBody(selector: string): string {
  const block = parseLocationBlocks(nginx).find(
    (candidate) => candidate.selector === selector,
  );
  if (!block) {
    throw new Error(`nginx.conf.template has no location "${selector}"`);
  }
  return block.body;
}

function parseDirectives(policy: string): Map<string, string[]> {
  return new Map(
    policy
      .split(";")
      .map((directive) => directive.trim())
      .filter(Boolean)
      .map((directive) => {
        const [name, ...sources] = directive.split(/\s+/);
        return [name, sources];
      }),
  );
}

describe("customer web CSP", () => {
  function completeEnforcedPolicy(): string {
    const complete = headerValues("Content-Security-Policy").find((policy) =>
      parseDirectives(policy).has("script-src"),
    );
    if (!complete) {
      throw new Error("missing complete enforced Content-Security-Policy");
    }
    return complete;
  }

  it("keeps every enforced policy's frame-ancestors on the approved allowlist", () => {
    // Asserted per-value, NOT as a count. Because nginx does not merge
    // add_header across levels, the correct configuration repeats frame
    // protection once per document-serving location — pinning the file to a
    // single occurrence would forbid protecting the second one (#1247).
    const enforcedPolicies = headerValues("Content-Security-Policy");
    const approvedFramePolicies = new Set([
      miniAppFramePolicy,
      heatmapFramePolicy,
    ]);
    expect(enforcedPolicies.length).toBeGreaterThan(0);
    for (const policy of enforcedPolicies) {
      const frameAncestors = parseDirectives(policy).get("frame-ancestors");
      expect(frameAncestors).toBeDefined();
      expect(
        approvedFramePolicies.has(`frame-ancestors ${frameAncestors!.join(" ")}`),
      ).toBe(true);
    }
  });

  it("ships one complete enforced policy on / and no Report-Only (#1247 canary)", () => {
    expect(headerValues("Content-Security-Policy-Report-Only")).toHaveLength(0);

    const complete = parseDirectives(completeEnforcedPolicy());
    expect([...complete.keys()]).toEqual(requiredCompleteDirectives);
    for (const directive of requiredCompleteDirectives) {
      expect(
        complete.get(directive),
        `${directive} must have a value`,
      ).not.toHaveLength(0);
    }

    expect(complete.get("frame-ancestors")?.join(" ")).toBe(
      heatmapFramePolicy.replace("frame-ancestors ", ""),
    );
    expect(complete.get("default-src")).toEqual(["'self'"]);
    expect(complete.get("base-uri")).toEqual(["'none'"]);
    expect(complete.get("object-src")).toEqual(["'none'"]);

    // Firebase auth handler stays frame-ancestors-only (different embed allowlist).
    const authPolicies = [
      ...locationBody("^~ /__/auth/").matchAll(
        /add_header\s+Content-Security-Policy\s+"([^"]+)"\s+always\s*;/g,
      ),
    ].map((match) => match[1]);
    expect(authPolicies).toHaveLength(1);
    expect([...parseDirectives(authPolicies[0]).keys()]).toEqual([
      "frame-ancestors",
    ]);
  });

  it("covers the current app, auth, analytics, font, and media origins explicitly", () => {
    const policy = completeEnforcedPolicy();
    const directives = parseDirectives(policy);

    expect(directives.get("script-src")).toEqual(
      expect.arrayContaining([
        "'self'",
        "https://www.googletagmanager.com",
        "https://www.google.com",
        "https://apis.google.com",
        "https://www.gstatic.com",
        "https://static.line-scdn.net",
        "https://telegram.org",
        "https://static.cloudflareinsights.com",
        "https://pagead2.googlesyndication.com",
        "https://partner.googleadservices.com",
      ]),
    );
    expect(directives.get("connect-src")).toEqual(
      expect.arrayContaining([
        "'self'",
        "https://api.gogocash.co",
        "https://api-preview.gogocash.co",
        "https://api-staging.gogocash.co",
        "https://api-staging.gogocash.co",
        "https://identitytoolkit.googleapis.com",
        "https://securetoken.googleapis.com",
        "https://apis.google.com",
        "https://oauth.telegram.org",
        "https://cloudflareinsights.com",
        "https://pagead2.googlesyndication.com",
        // AdSense's invalid-traffic endpoint. Pinned because the browser
        // blocked it in production until it was listed: pagead2 was allowed
        // but the sodar/getconfig call it makes was not, so every page load
        // logged a CSP violation.
        "https://ep1.adtrafficquality.google",
        "https://ep2.adtrafficquality.google",
      ]),
    );
    expect(directives.get("img-src")).toEqual(
      expect.arrayContaining([
        "'self'",
        "data:",
        "blob:",
        "https://api.gogocash.co",
        "https://api-preview.gogocash.co",
        "https://api-staging.gogocash.co",
        "https://media.gogocash.co",
        "https://media-staging.gogocash.co",
        "https://pub-c616887c1eed4e24b02759b6e995a101.r2.dev",
        "https://img.involve.asia",
        "https://pagead2.googlesyndication.com",
      ]),
    );
    expect(directives.get("style-src")).toEqual(
      expect.arrayContaining([
        "'self'",
        "'unsafe-inline'",
        "https://fonts.googleapis.com",
      ]),
    );
    expect(directives.get("font-src")).toEqual(
      expect.arrayContaining(["'self'", "data:", "https://fonts.gstatic.com"]),
    );
  });

  // #1264: script-src must drop 'unsafe-inline' (which nullifies script-injection
  // protection once enforced) and instead hash-pin the inline scripts that remain
  // in index.html. style-src keeps 'unsafe-inline' — that is #1247's call, since
  // React Native Web emits inline styles.
  //
  // #1247 Chromium Report-Only matrix (2026-07-31): Cloudflare edge also injects
  // two Google Tag Gateway first-party bootstrap inlines plus the Web Analytics
  // beacon. Those are not in index.html; they are pinned/owned separately so
  // index.html hash drift still fails while edge injections stay covered.
  const cloudflareGoogleTagGatewayHashes = [
    "'sha256-bzYlPWS8Wbg6OhFg1MF3/iYkHlGYB3BCBanckwg+Dhg='",
    "'sha256-4t9REsPgpm4eHHz71HnPz7Q1hUGmQ4o4loNpdsYAKKk='",
  ] as const;

  describe("script-src drops 'unsafe-inline' and hash-pins the inline scripts", () => {
    function scriptSrc(): string[] {
      return parseDirectives(completeEnforcedPolicy()).get("script-src") ?? [];
    }

    it("carries no 'unsafe-inline' in script-src", () => {
      expect(scriptSrc()).not.toContain("'unsafe-inline'");
    });

    it("still allows inline styles — style-src keeps 'unsafe-inline' (#1247)", () => {
      expect(parseDirectives(completeEnforcedPolicy()).get("style-src")).toContain(
        "'unsafe-inline'",
      );
    });

    it("pins every inline <script> hash from index.html", () => {
      const pinned = scriptSrc().filter((source) =>
        source.startsWith("'sha256-"),
      );
      const computed = inlineScriptHashes(indexHtml);

      // index.html still ships inline scripts (JSON-LD + the pre-hydration LINE
      // auth bootstrap); a zero here would make the pins trivially "match".
      expect(computed.length).toBeGreaterThan(0);
      // Every origin HTML inline must be pinned (edit an inline script → its
      // recomputed hash stops matching). Extra pins are allowed for Cloudflare
      // edge injections documented below.
      for (const hash of computed) {
        expect(pinned).toContain(hash);
      }
    });

    it("pins Cloudflare Google Tag Gateway first-party bootstrap hashes (#1247)", () => {
      const pinned = new Set(
        scriptSrc().filter((source) => source.startsWith("'sha256-")),
      );
      for (const hash of cloudflareGoogleTagGatewayHashes) {
        expect(pinned.has(hash)).toBe(true);
      }
    });

    it("allows the Cloudflare Web Analytics beacon origin (#1247)", () => {
      expect(scriptSrc()).toContain("https://static.cloudflareinsights.com");
    });

    // #4020: EXPO_WEB_OUTPUT=static renders every public page through
    // app/+html.tsx instead of public/index.html, and Expo ends each page with
    // a hydrate flag script. Both reach the browser under this same policy.
    describe("the static export (#4020)", () => {
      function renderedRootDocument(): string {
        // renderToString, as Expo's static export renders the root document.
        return renderToString(
          createElement(RootDocument, null, createElement("div", { id: "root" })),
        );
      }

      it("keeps public/index.html's inline scripts byte for byte in src/web/indexHtmlInline.ts", () => {
        // The single-page shell and the static root document must ship the
        // same bytes, or one of them runs a script its pin does not match.
        expect(inlineScripts(indexHtml)).toEqual([
          JSON_LD_SCRIPT,
          LINE_AUTH_RETURN_SCRIPT,
        ]);
      });

      it("pins every inline <script> app/+html.tsx renders", () => {
        const pinned = scriptSrc().filter((source) =>
          source.startsWith("'sha256-"),
        );
        const computed = inlineScriptHashes(renderedRootDocument());

        // The JSON-LD block and the LINE auth bootstrap today; zero would make
        // the pins match trivially.
        expect(computed.length).toBeGreaterThan(0);
        for (const hash of computed) {
          expect(pinned).toContain(hash);
        }
      });

      it("pins the hydrate flag script the installed Expo ends every static page with", () => {
        // Hashed from the installed toolchain, so an Expo bump that changes
        // the script fails here instead of in the browser, where a blocked
        // flag makes the client render over the server HTML.
        const bootstrap = installedExpoBootstrapScript();
        expect(bootstrap).toContain("__EXPO_ROUTER_HYDRATE__");
        expect(scriptSrc()).toContain(cspHash(bootstrap));
      });
    });
  });

  it("rejects dangerous catch-alls, insecure HTTP, eval, and unconfigured reporting", () => {
    const directives = parseDirectives(completeEnforcedPolicy());
    const sources = [...directives.values()].flat();

    expect(sources).not.toContain("*");
    expect(sources).not.toContain("'unsafe-eval'");
    expect(sources.some((source) => /^http:(?:$|\/\/)/.test(source))).toBe(
      false,
    );
    expect(directives.has("report-uri")).toBe(false);
    expect(directives.has("report-to")).toBe(false);
    expect(nginx).not.toMatch(/location\s+(?:=|\^~)?\s*\/csp-report\b/);
  });

  // #1247: every assertion above scans the raw file, so all of them pass while
  // the frame allowlist protects exactly one location. nginx does not merge
  // `add_header` across levels — a location that sets any header of its own
  // inherits none — so each document-serving location needs its own copy.
  //
  // `^~ /__/auth/` is the case that matters: it proxies the Firebase redirect
  // auth handler as a first-party HTML document (see
  // apps/app/src/auth/firebaseClient.ts), which makes it the most
  // clickjacking-sensitive page in the app. It already sets Cache-Control,
  // nosniff and HSTS, which is exactly what proves it inherits nothing.
  describe("frame-ancestors covers every document-serving location", () => {
    it.each([
      ["/", heatmapFramePolicy],
      ["^~ /__/auth/", miniAppFramePolicy],
    ])(
      "location %s enforces the frame allowlist itself",
      (selector, expectedPolicy) => {
        const body = locationBody(selector);
        const policies = [
          ...body.matchAll(
            /add_header\s+Content-Security-Policy\s+"([^"]+)"\s+always\s*;/g,
          ),
        ].map((match) => match[1]);

        expect(policies).toHaveLength(1);
        expect(parseDirectives(policies[0]).get("frame-ancestors")).toEqual(
          expectedPolicy.replace("frame-ancestors ", "").split(" "),
        );
      },
    );

    // Non-document locations are deliberately excluded rather than forgotten:
    // a 301, a hard 404, and analytics/asset proxies are not framed documents,
    // so a frame allowlist there would be noise, not defence.
    it("leaves redirect, 404, and proxy-only locations without a frame policy", () => {
      for (const selector of [
        "= /privacy-policy",
        "= /term-of-use",
        "~* \\.map$",
        "^~ /ingest/",
      ]) {
        expect(locationBody(selector)).not.toMatch(
          /add_header\s+Content-Security-Policy\s/,
        );
      }
    });
  });
});
