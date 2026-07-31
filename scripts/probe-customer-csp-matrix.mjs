#!/usr/bin/env node
/**
 * Customer web CSP Report-Only matrix probe (#1247).
 *
 * Captures browser-side `securitypolicyviolation` events only — no report-uri.
 * URLs are redacted to origin+pathname before any receipt is written.
 *
 * Usage:
 *   node scripts/probe-customer-csp-matrix.mjs
 *   node scripts/probe-customer-csp-matrix.mjs --host https://preview.gogocash.co --runs 2 --json
 *
 * Browsers: chromium, firefox, webkit (Playwright). Physical LINE / Telegram /
 * MiniPay clients and completed OTP/social flows remain operator-gated.
 */

import { pathToFileURL } from "node:url";

export const DEFAULT_HOST = "https://preview.gogocash.co";
export const DEFAULT_MATRIX_PATHS = Object.freeze(["/", "/login", "/privacy"]);
export const DEFAULT_BROWSERS = Object.freeze(["chromium", "firefox", "webkit"]);
export const DEFAULT_RUNS = 2;
export const SETTLE_MS = 4_000;
export const NAV_TIMEOUT_MS = 45_000;

const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * @param {unknown} value
 * @returns {string}
 */
export function redactUri(value) {
  if (value == null) return "empty";
  const raw = String(value).trim();
  if (!raw) return "empty";
  if (raw === "inline" || raw === "eval" || raw === "wasm-eval") return raw;
  if (raw.startsWith("data:")) return "data:";
  if (raw.startsWith("blob:")) return "blob:";

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return "unparseable";
  }

  // Collapse versioned third-party loader trees to origin so receipts stay
  // stable across Google/gapi cache-busted path segments.
  if (
    parsed.hostname === "apis.google.com" ||
    parsed.hostname.endsWith(".googleapis.com")
  ) {
    return parsed.origin;
  }

  const parts = parsed.pathname.split("/").map((segment) => {
    if (!segment) return segment;
    if (OBJECT_ID_RE.test(segment) || UUID_RE.test(segment)) return ":id";
    if (/^\d{6,}$/.test(segment)) return ":id";
    return segment;
  });

  return `${parsed.origin}${parts.join("/")}`;
}

/**
 * @param {Record<string, unknown>} event
 * @param {{ browser: string, flow: string }} ctx
 */
export function classifyViolation(event, ctx) {
  return Object.freeze({
    browser: ctx.browser,
    flow: ctx.flow,
    disposition: String(event.disposition ?? "report"),
    violatedDirective: String(event.violatedDirective ?? "unknown"),
    effectiveDirective: String(event.effectiveDirective ?? "unknown"),
    blockedURI: redactUri(event.blockedURI),
    documentURI: redactUri(event.documentURI),
    sourceFile: redactUri(event.sourceFile),
  });
}

/**
 * @param {Array<ReturnType<typeof classifyViolation>>} violations
 */
export function summarizeViolations(violations) {
  /** @type {Map<string, { count: number, browser: string, flow: string, disposition: string, violatedDirective: string, effectiveDirective: string, blockedURI: string, documentURI: string, sourceFile: string }>} */
  const map = new Map();
  for (const row of violations) {
    const key = [
      row.browser,
      row.flow,
      row.disposition,
      row.violatedDirective,
      row.effectiveDirective,
      row.blockedURI,
      row.documentURI,
      row.sourceFile,
    ].join("\t");
    const existing = map.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      map.set(key, { ...row, count: 1 });
    }
  }
  const buckets = [...map.values()].sort((a, b) => b.count - a.count);
  return Object.freeze({
    total: violations.length,
    unique: buckets.length,
    buckets: Object.freeze(buckets),
  });
}

/**
 * @param {{
 *   host: string,
 *   commit: string | null,
 *   runs: Array<{ run: number, browsers: Record<string, { violations: Array<ReturnType<typeof classifyViolation>>, paths?: string[] }> }>,
 *   timestamp?: string,
 * }} input
 */
export function buildMatrixReceipt(input) {
  const all = [];
  for (const run of input.runs) {
    for (const browserResult of Object.values(run.browsers)) {
      all.push(...(browserResult.violations ?? []));
    }
  }
  const summary = summarizeViolations(all);
  return Object.freeze({
    schema: "gogocash.csp-matrix/1",
    host: input.host,
    commit: input.commit,
    timestamp: input.timestamp ?? new Date().toISOString(),
    runs: input.runs.length,
    browsers: DEFAULT_BROWSERS.slice(),
    paths: DEFAULT_MATRIX_PATHS.slice(),
    unexplainedViolationCount: summary.total,
    summary,
    runsDetail: input.runs,
  });
}

/** @param {ReturnType<typeof buildMatrixReceipt>} receipt */
export function exitCodeForReceipt(receipt) {
  return receipt.unexplainedViolationCount === 0 ? 0 : 1;
}

/**
 * @param {string} host
 * @param {string} path
 */
function absoluteUrl(host, path) {
  return new URL(path, host.endsWith("/") ? host : `${host}/`).toString();
}

/**
 * @param {import('playwright').BrowserType} browserType
 * @param {string} browserName
 * @param {string} host
 * @param {readonly string[]} paths
 */
async function collectBrowserViolations(browserType, browserName, host, paths) {
  const browser = await browserType.launch({ headless: true });
  /** @type {Array<ReturnType<typeof classifyViolation>>} */
  const violations = [];
  try {
    for (const path of paths) {
      const context = await browser.newContext();
      const page = await context.newPage();
      const flow = `unauth:${path === "/" ? "home" : path.replace(/^\//, "")}`;

      await page.addInitScript(() => {
        /** @type {Array<Record<string, unknown>>} */
        // @ts-expect-error injected
        window.__cspViolations = [];
        document.addEventListener("securitypolicyviolation", (event) => {
          // @ts-expect-error injected
          window.__cspViolations.push({
            violatedDirective: event.violatedDirective,
            effectiveDirective: event.effectiveDirective,
            blockedURI: event.blockedURI,
            documentURI: event.documentURI,
            sourceFile: event.sourceFile,
            disposition: event.disposition,
          });
        });
      });

      await page.goto(absoluteUrl(host, path), {
        waitUntil: "networkidle",
        timeout: NAV_TIMEOUT_MS,
      });
      await page.waitForTimeout(SETTLE_MS);

      const raw = await page.evaluate(() => {
        // @ts-expect-error injected
        return window.__cspViolations ?? [];
      });
      for (const event of raw) {
        violations.push(classifyViolation(event, { browser: browserName, flow }));
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
  return violations;
}

/**
 * @param {{
 *   host?: string,
 *   browsers?: readonly string[],
 *   paths?: readonly string[],
 *   runs?: number,
 *   playwright?: { chromium: import('playwright').BrowserType, firefox: import('playwright').BrowserType, webkit: import('playwright').BrowserType },
 * }} [options]
 */
export async function runMatrix(options = {}) {
  const host = options.host ?? DEFAULT_HOST;
  const browsers = options.browsers ?? DEFAULT_BROWSERS;
  const paths = options.paths ?? DEFAULT_MATRIX_PATHS;
  const runs = options.runs ?? DEFAULT_RUNS;

  const playwright =
    options.playwright ?? (await import("playwright")).default ?? (await import("playwright"));

  // Support both `import('playwright')` shapes.
  const pw = playwright.chromium ? playwright : (await import("playwright"));

  let commit = null;
  try {
    const manifestRes = await fetch(absoluteUrl(host, "/env-manifest.json"), {
      signal: AbortSignal.timeout(10_000),
    });
    if (manifestRes.ok) {
      const manifest = await manifestRes.json();
      commit = typeof manifest.commit === "string" ? manifest.commit : null;
    }
  } catch {
    commit = null;
  }

  /** @type {Array<{ run: number, browsers: Record<string, { violations: Array<ReturnType<typeof classifyViolation>>, paths: string[] }> }>} */
  const runDetails = [];

  for (let run = 1; run <= runs; run += 1) {
    /** @type {Record<string, { violations: Array<ReturnType<typeof classifyViolation>>, paths: string[] }>} */
    const browserResults = {};
    for (const browserName of browsers) {
      const type = pw[browserName];
      if (!type?.launch) {
        throw new Error(`Playwright browser type unavailable: ${browserName}`);
      }
      const violations = await collectBrowserViolations(
        type,
        browserName,
        host,
        paths,
      );
      browserResults[browserName] = {
        violations,
        paths: paths.slice(),
      };
    }
    runDetails.push({ run, browsers: browserResults });
  }

  return buildMatrixReceipt({ host, commit, runs: runDetails });
}

function parseArgs(argv) {
  let host = DEFAULT_HOST;
  let runs = DEFAULT_RUNS;
  let json = false;
  const browsers = [...DEFAULT_BROWSERS];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") json = true;
    else if (arg === "--host") host = argv[++i] ?? host;
    else if (arg === "--runs") runs = Number(argv[++i] ?? runs);
    else if (arg === "--browsers") {
      browsers.splice(0, browsers.length, ...(argv[++i] ?? "").split(",").filter(Boolean));
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/probe-customer-csp-matrix.mjs [--host URL] [--runs N] [--browsers chromium,firefox,webkit] [--json]",
      );
      process.exit(0);
    }
  }
  if (!Number.isInteger(runs) || runs < 1) {
    throw new Error("--runs must be a positive integer");
  }
  return { host, runs, json, browsers };
}

async function main() {
  const { host, runs, json, browsers } = parseArgs(process.argv.slice(2));
  const receipt = await runMatrix({ host, runs, browsers });
  if (json) {
    console.log(JSON.stringify(receipt, null, 2));
  } else {
    console.log(
      `[csp-matrix] host=${receipt.host} commit=${receipt.commit ?? "unknown"} runs=${receipt.runs}`,
    );
    console.log(
      `[csp-matrix] unexplained=${receipt.unexplainedViolationCount} unique=${receipt.summary.unique}`,
    );
    for (const bucket of receipt.summary.buckets) {
      console.log(
        `[csp-matrix] ${bucket.count}× ${bucket.browser} ${bucket.flow} ${bucket.violatedDirective} blocked=${bucket.blockedURI} doc=${bucket.documentURI}`,
      );
    }
    if (receipt.unexplainedViolationCount === 0) {
      console.log("[csp-matrix] CLEAN — no Report-Only violations observed");
    }
  }
  process.exitCode = exitCodeForReceipt(receipt);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error("[csp-matrix]", error instanceof Error ? error.message : error);
    process.exitCode = 2;
  });
}
