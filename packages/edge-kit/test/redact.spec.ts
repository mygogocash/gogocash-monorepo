import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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

// Seeded fuzz parity with the API's sanitiser. The corpus is fixed by seed, so a
// failure names the seed and index that reproduce it.
const SEEDS = [1, 7, 42, 0xc0ffee];
const URLS_PER_SEED = 5_000;
const PREFIXES = ["", "/", "/x", "https://h.example.test", "?"];
const PIECES = [
  "?", "?", "&", "&", "=", "=", "#", "/", "%", "%3A", "%3a", ":", "a", "token",
  "b", "Z", "0", "9", "-", "_", ".", "~", "+", " ", "é", "😀", "/bot", "/BOT",
  "123", "[", "]", ";", ",",
];

// mulberry32: a small seeded PRNG, so the corpus is the same on every run.
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A prefix and 0 to 24 pieces: URLs that mix every delimiter the sanitiser reads. */
function seededUrls(seed: number): string[] {
  const next = mulberry32(seed);
  const pick = (items: readonly string[]): string => items[Math.floor(next() * items.length)] ?? "";
  return Array.from({ length: URLS_PER_SEED }, () => {
    let url = pick(PREFIXES);
    for (let count = Math.floor(next() * 25); count > 0; count--) url += pick(PIECES);
    return url;
  });
}

/** The first URL, in seed order, where f and g disagree, or null. */
function firstDifference(
  f: (url: string) => string,
  g: (url: string) => string,
): { seed: number; i: number; url: string } | null {
  for (const seed of SEEDS) {
    const urls = seededUrls(seed);
    for (let i = 0; i < urls.length; i++) {
      const url = urls[i] ?? "";
      if (f(url) !== g(url)) return { seed, i, url };
    }
  }
  return null;
}

/** The reference with one slip each: the kind of edit a later change could make. */
function slipped(url: string, slip: "last-question-mark" | "empty-query-bare" | "semicolon-pairs"): string {
  const separator = slip === "last-question-mark" ? url.lastIndexOf("?") : url.indexOf("?");
  if (separator === -1) return url;
  const path = url.slice(0, separator);
  const query = url.slice(separator + 1);
  if (!query) return slip === "empty-query-bare" ? `${path}?` : path;
  const pairs = slip === "semicolon-pairs" ? query.split(/[&;]/) : query.split("&");
  return `${path}?${pairs.map((pair) => `${pair.split("=", 1)[0]}=[redacted]`).join("&")}`;
}

describe("sanitiseLogUrl: seeded fuzz parity with apps/api", () => {
  it("agrees with the API's sanitiseLogUrl on 20,000 seeded URLs", () => {
    expect(firstDifference(sanitiseLogUrl, apiSanitiseLogUrl)).toBeNull();
  });

  it("finds each of three deliberate bugs", () => {
    for (const slip of ["last-question-mark", "empty-query-bare", "semicolon-pairs"] as const) {
      expect(firstDifference((url) => slipped(url, slip), apiSanitiseLogUrl), slip).not.toBeNull();
    }
  });

  it("redactUrl is sanitiseLogUrl off bot paths, and is idempotent", () => {
    const botPath = /\/bot\d+(?::|%3a)/i;
    for (const seed of SEEDS) {
      for (const url of seededUrls(seed)) {
        if (!botPath.test(url.split("?", 1)[0] ?? "")) {
          expect(redactUrl(url), url).toBe(sanitiseLogUrl(url));
        }
        expect(redactUrl(redactUrl(url)), url).toBe(redactUrl(url));
      }
    }
  });
});

// No-fork guard (S2b). Each Worker in the packages job's scope takes its
// sanitiser from edge-kit, so a copy of the logic anywhere in that scope fails
// here. The listing runs from the repository root, so a wrong working directory
// fails instead of passing.
describe("one URL sanitiser in the packages job's Workers", () => {
  const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
  const SCOPE = [
    "apps/admin-api/src",
    "apps/customer-api/src",
    "packages/admin-mcp/src",
    "packages/workers-kernel/src",
  ];
  // Two shapes of a re-implemented sanitiser: a split on "=" with a limit of
  // one, or a literal "=[redacted]" in a template.
  const COPY = /\.split\(\s*["'`]=["'`]\s*,\s*1\s*\)|=\[redacted\]/;

  it("no Worker source in scope re-implements the sanitiser", () => {
    const sources = execFileSync("git", ["ls-files", "--", ...SCOPE], { cwd: ROOT, encoding: "utf8" })
      .split("\n")
      .filter((path) => /\.(?:ts|mts|js|mjs)$/.test(path) && !/\.(?:spec|test)\.[cm]?[jt]s$/.test(path));
    expect(sources).toEqual(
      expect.arrayContaining(["packages/workers-kernel/src/http/url.ts", "apps/admin-api/src/admin/pipeline.ts"]),
    );
    const copies = sources.filter((path) => COPY.test(withoutComments(readFileSync(join(ROOT, path), "utf8"))));
    expect(copies).toEqual([]);
  });
});

/** Removes block comments, then line comments that start a line or follow whitespace (so https:// survives). */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
}
