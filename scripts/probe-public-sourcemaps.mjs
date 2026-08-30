#!/usr/bin/env node
/**
 * Value-free production probe: public *.map must be HTTP 404, not the SPA shell.
 *
 * Usage:
 *   node scripts/probe-public-sourcemaps.mjs
 *   node scripts/probe-public-sourcemaps.mjs --json
 *
 * Exit 0 only when every sampled customer/admin asset map and bare
 * /index.js.map return HTTP 404 with non-SPA bodies.
 *
 * Admin custom domains sit behind Cloudflare Access. Set both
 * CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET so admin fetches present
 * CF-Access-Client-* headers. Values are never printed. An Access login 302
 * without those credentials skips admin map discovery (not a map-404 proof);
 * a half-configured token fails closed.
 */

import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const CUSTOMER_HOSTS = ["https://gogocash.co", "https://app.gogocash.co"];
const ADMIN_HOST = "https://admin.gogocash.co";
const EXPO_JS_RE = /\/_expo\/static\/js\/web\/[^"'\\\s>]+\.js/g;
const NEXT_CHUNK_RE = /\/_next\/static\/chunks\/[^"'\\\s>]+\.js/g;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BODY_BYTES = 512 * 1024;
const MAX_SAME_ORIGIN_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SPA_MARKERS = [
  'id="root"',
  "id='root'",
  "expo-root",
  "__NEXT_DATA__",
  "/_expo/static/js/",
  "/_next/static/chunks/",
];

const args = new Set(process.argv.slice(2));
const asJson = args.has("--json");
const receiptPath = (() => {
  const idx = process.argv.indexOf("--receipt");
  if (idx < 0) return null;
  const value = process.argv[idx + 1];
  // `--receipt` with nothing after it used to resolve undefined, skip the write
  // and still exit 0 — a CI job depending on the artifact passed with no file
  // and no error. `--receipt --json` wrote a file literally named `--json`.
  if (!value || value.startsWith("--")) {
    console.error("--receipt requires a file path");
    process.exit(1);
  }
  return value;
})();

/** @typedef {{ host: string, path: string, status: number, contentType: string | null, spaShell: boolean, requestId: string | null, bytes: number, truncated: boolean, error: string | null, ok: boolean, skipped?: boolean, note?: string }} ProbeRow */

export function isSpaShell(body, contentType) {
  // Nginx's stock 404 page is also text/html — do not treat content-type alone
  // as the Expo/Next SPA shell. Scan enough of the body for app markers (the
  // customer shell parks id="root" and /_expo scripts after a large <head>).
  void contentType;
  const sample = String(body || "")
    .slice(0, 65536)
    .toLowerCase();
  return SPA_MARKERS.some((marker) => sample.includes(marker.toLowerCase()));
}

export function extractExpoJsPaths(html) {
  const found = new Set();
  for (const match of String(html).matchAll(EXPO_JS_RE)) {
    found.add(match[0].split("?")[0]);
  }
  return [...found];
}

export function extractNextChunkPaths(html) {
  const found = new Set();
  for (const match of String(html).matchAll(NEXT_CHUNK_RE)) {
    found.add(match[0].split("?")[0]);
  }
  return [...found];
}

export function mapPathForJs(jsPath) {
  return `${jsPath}.map`;
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {Record<string, string>}
 */
export function accessHeadersFromEnv(env = {}) {
  const id = String(env.CF_ACCESS_CLIENT_ID ?? "").trim();
  const secret = String(env.CF_ACCESS_CLIENT_SECRET ?? "").trim();
  if (!id && !secret) return {};
  if (!id || !secret) {
    throw new Error(
      "CF Access service token is partially configured: set BOTH CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET",
    );
  }
  return {
    "CF-Access-Client-Id": id,
    "CF-Access-Client-Secret": secret,
  };
}

/**
 * @param {number} status
 * @param {string | null} location
 * @param {string} baseUrl
 */
export function isCloudflareAccessLoginRedirect(status, location, baseUrl) {
  if (!REDIRECT_STATUSES.has(status) || !location) return false;
  let next;
  try {
    next = new URL(location, baseUrl);
  } catch {
    return false;
  }
  const host = next.hostname.toLowerCase();
  if (
    host === "cloudflareaccess.com" ||
    host.endsWith(".cloudflareaccess.com")
  ) {
    return true;
  }
  return next.pathname.toLowerCase().includes("/cdn-cgi/access/login");
}

function headerGet(headers, name) {
  if (!headers || typeof headers.get !== "function") return null;
  return headers.get(name);
}

async function readBoundedBody(res, maxBytes) {
  const reader = res.body?.getReader?.();
  if (!reader) {
    const declaredLength = Number(headerGet(res.headers, "content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return { buffer: Buffer.alloc(0), truncated: true };
    }

    // Standards-compliant fetch responses expose a ReadableStream. This
    // fallback keeps lightweight test doubles compatible and still truncates
    // the retained data.
    const full = Buffer.from(await res.arrayBuffer());
    return {
      buffer: full.subarray(0, maxBytes),
      truncated: full.byteLength > maxBytes,
    };
  }

  const chunks = [];
  let bytes = 0;
  let truncated = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    const chunk = Buffer.from(value);
    const remaining = maxBytes - bytes;
    if (chunk.byteLength > remaining) {
      if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
      bytes += Math.max(remaining, 0);
      truncated = true;
      await reader.cancel();
      break;
    }

    chunks.push(chunk);
    bytes += chunk.byteLength;
  }

  return { buffer: Buffer.concat(chunks, bytes), truncated };
}

/**
 * @param {string} url
 * @param {{ fetchImpl?: typeof fetch, requestTimeoutMs?: number, maxResponseBodyBytes?: number, headers?: Record<string, string> }} [opts]
 * @returns {Promise<{ status: number, contentType: string | null, body: string, requestId: string | null, bytes: number, truncated: boolean, error: string | null }>}
 */
async function fetchProbe(url, opts = {}) {
  const fetchImpl = opts.fetchImpl || fetch;
  const requestTimeoutMs = opts.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const maxResponseBodyBytes =
    opts.maxResponseBodyBytes ?? MAX_RESPONSE_BODY_BYTES;
  const extraHeaders = opts.headers || {};
  const hasAccessHeaders = Boolean(
    extraHeaders["CF-Access-Client-Id"] &&
    extraHeaders["CF-Access-Client-Secret"],
  );
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), requestTimeoutMs);
  const initialUrl = new URL(url);
  let currentUrl = initialUrl;
  let redirectCount = 0;

  try {
    while (true) {
      const res = await fetchImpl(currentUrl.href, {
        redirect: "manual",
        credentials: "omit",
        signal: controller.signal,
        headers: {
          Accept: "*/*",
          "User-Agent": "gogocash-probe-public-sourcemaps/1.0",
          ...extraHeaders,
        },
      });
      const responseMetadata = {
        status: res.status,
        contentType: headerGet(res.headers, "content-type"),
        requestId:
          headerGet(res.headers, "x-railway-request-id") ||
          headerGet(res.headers, "cf-ray") ||
          headerGet(res.headers, "x-request-id"),
      };

      if (REDIRECT_STATUSES.has(res.status)) {
        const location = headerGet(res.headers, "location");
        let nextUrl = null;
        try {
          nextUrl = location ? new URL(location, currentUrl) : null;
        } catch {
          nextUrl = null;
        }
        const accessLogin = isCloudflareAccessLoginRedirect(
          res.status,
          location,
          currentUrl.href,
        );
        const allowed =
          nextUrl &&
          nextUrl.origin === initialUrl.origin &&
          !nextUrl.username &&
          !nextUrl.password &&
          redirectCount < MAX_SAME_ORIGIN_REDIRECTS &&
          !accessLogin;

        await res.body?.cancel?.();
        if (accessLogin && !hasAccessHeaders) {
          return {
            ...responseMetadata,
            body: "",
            bytes: 0,
            truncated: false,
            error: "access-login",
          };
        }
        if (!allowed) {
          return {
            ...responseMetadata,
            body: "",
            bytes: 0,
            truncated: false,
            error: "redirect-rejected",
          };
        }

        currentUrl = nextUrl;
        redirectCount += 1;
        continue;
      }

      const { buffer, truncated } = await readBoundedBody(
        res,
        maxResponseBodyBytes,
      );
      return {
        ...responseMetadata,
        body: buffer.toString("utf8"),
        bytes: buffer.byteLength,
        truncated,
        error: null,
      };
    }
  } catch (err) {
    const timedOut =
      controller.signal.aborted ||
      (err instanceof Error && err.name === "AbortError");
    return {
      status: 0,
      contentType: null,
      body: "",
      requestId: null,
      bytes: 0,
      truncated: false,
      error: timedOut ? "timeout" : "request-failed",
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * @param {Awaited<ReturnType<typeof fetchProbe>>} result
 * @param {{ note?: string }} [policy]
 */
export function evaluateMapResponse(result, policy = {}) {
  const spaShell = isSpaShell(result.body, result.contentType);
  return {
    status: result.status,
    contentType: result.contentType,
    spaShell,
    requestId: result.requestId,
    bytes: result.bytes,
    truncated: result.truncated ?? false,
    error: result.error ?? null,
    ok:
      result.status === 404 && !spaShell && !result.truncated && !result.error,
    note: policy.note,
  };
}

/**
 * @param {{ fetchImpl?: typeof fetch, customerHosts?: string[], adminHost?: string, requestTimeoutMs?: number }} [opts]
 * @returns {Promise<{ rows: ProbeRow[], hardFailures: ProbeRow[] }>}
 */
export async function runProbe(opts = {}) {
  const fetchImpl = opts.fetchImpl || fetch;
  const customerHosts = opts.customerHosts || CUSTOMER_HOSTS;
  const adminHost = opts.adminHost || ADMIN_HOST;
  const requestTimeoutMs = opts.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const accessHeaders = accessHeadersFromEnv(
    Object.prototype.hasOwnProperty.call(opts, "env") ? opts.env : process.env,
  );
  /** @type {ProbeRow[]} */
  const rows = [];

  for (const host of customerHosts) {
    const home = await fetchProbe(`${host}/`, {
      fetchImpl,
      requestTimeoutMs,
    });
    const jsPaths = extractExpoJsPaths(home.body).slice(0, 3);
    if (jsPaths.length === 0) {
      rows.push({
        host,
        path: "/",
        status: home.status,
        contentType: home.contentType,
        spaShell: isSpaShell(home.body, home.contentType),
        requestId: home.requestId,
        bytes: home.bytes,
        truncated: home.truncated,
        error: home.error,
        ok: false,
        note: "no /_expo/static/js/web/*.js discovered on homepage",
      });
      continue;
    }

    for (const jsPath of jsPaths) {
      const mapPath = mapPathForJs(jsPath);
      const result = await fetchProbe(`${host}${mapPath}`, {
        fetchImpl,
        requestTimeoutMs,
      });
      const evaluated = evaluateMapResponse(result);
      rows.push({
        host,
        path: mapPath,
        ...evaluated,
      });
    }

    const bare = await fetchProbe(`${host}/index.js.map`, {
      fetchImpl,
      requestTimeoutMs,
    });
    const bareEval = evaluateMapResponse(bare, {
      note: "bare /index.js.map must be a hard non-SPA 404",
    });
    rows.push({
      host,
      path: "/index.js.map",
      ...bareEval,
    });
  }

  const adminHome = await fetchProbe(`${adminHost}/`, {
    fetchImpl,
    requestTimeoutMs,
    headers: accessHeaders,
  });
  if (adminHome.error === "access-login") {
    rows.push({
      host: adminHost,
      path: "/",
      status: adminHome.status,
      contentType: adminHome.contentType,
      spaShell: false,
      requestId: adminHome.requestId,
      bytes: adminHome.bytes,
      truncated: adminHome.truncated,
      error: adminHome.error,
      ok: true,
      skipped: true,
      note: "Cloudflare Access login 302; skipped admin map discovery because CF-Access-Client credentials were not set",
    });
  } else {
    const adminChunks = extractNextChunkPaths(adminHome.body).slice(0, 3);
    if (adminChunks.length === 0) {
      rows.push({
        host: adminHost,
        path: "/",
        status: adminHome.status,
        contentType: adminHome.contentType,
        spaShell: isSpaShell(adminHome.body, adminHome.contentType),
        requestId: adminHome.requestId,
        bytes: adminHome.bytes,
        truncated: adminHome.truncated,
        error: adminHome.error,
        ok: false,
        note: "no /_next/static/chunks/*.js discovered on admin homepage",
      });
    }
    for (const chunk of adminChunks) {
      const mapPath = mapPathForJs(chunk);
      const result = await fetchProbe(`${adminHost}${mapPath}`, {
        fetchImpl,
        requestTimeoutMs,
        headers: accessHeaders,
      });
      const evaluated = evaluateMapResponse(result);
      rows.push({
        host: adminHost,
        path: mapPath,
        ...evaluated,
      });
    }
  }

  const hardFailures = rows.filter((row) => !row.ok);

  return { rows, hardFailures };
}

function markdownTableCell(value, fallback = "—") {
  const raw =
    value === null || value === undefined || value === ""
      ? fallback
      : String(value);
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/\\/g, "&#92;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/`/g, "&#96;")
    .replace(/\|/g, "\\|")
    .replace(/!/g, "&#33;")
    .replace(/\[/g, "&#91;")
    .replace(/\]/g, "&#93;")
    .replace(/\(/g, "&#40;")
    .replace(/\)/g, "&#41;");
}

export function formatReceiptMarkdown(result) {
  const now = new Date().toISOString();
  const lines = [
    "# Issue #1112 — public `*.map` 404 receipt",
    "",
    `- Probed at: \`${now}\``,
    "- Scope: customer Expo web + admin Next static chunks",
    "- Secrets: none collected",
    "- Stack traces: none",
    "",
    "## Results",
    "",
    "| Host | Path | Status | Content-Type | SPA shell? | Error | Truncated? | Request id | Bytes | Gate |",
    "| --- | --- | ---: | --- | --- | --- | --- | --- | ---: | --- |",
  ];

  for (const row of result.rows) {
    const gate = row.skipped ? "skip" : row.ok ? "pass" : "fail";
    lines.push(
      `| ${markdownTableCell(row.host)} | \`${markdownTableCell(row.path)}\` | ${markdownTableCell(row.status)} | ${markdownTableCell(row.contentType)} | ${row.spaShell ? "yes" : "no"} | ${markdownTableCell(row.error)} | ${row.truncated ? "yes" : "no"} | ${markdownTableCell(row.requestId)} | ${markdownTableCell(row.bytes)} | ${gate} |`,
    );
  }

  lines.push("", "## Notes", "");
  for (const row of result.rows) {
    if (row.note) {
      lines.push(
        `- \`${markdownTableCell(row.host)}${markdownTableCell(row.path)}\`: ${markdownTableCell(row.note)}`,
      );
    }
  }
  if (result.hardFailures.length === 0) {
    if (result.rows.some((row) => row.skipped)) {
      lines.push(
        "- Sampled customer asset maps plus bare `/index.js.map` returned HTTP 404 with non-SPA bodies. Admin map discovery was skipped behind Cloudflare Access without a service token — that is not a map-404 proof for admin.",
      );
    } else {
      lines.push(
        "- Sampled customer and admin asset maps plus bare customer `/index.js.map` paths returned HTTP 404 with non-SPA bodies.",
      );
    }
  } else {
    lines.push(
      `- Hard failures: ${result.hardFailures.length} (every sampled or bare map path must 404 without an SPA shell).`,
    );
  }
  lines.push(
    "- Bare `/index.js.map` is hard-gated on every probed customer host.",
  );
  lines.push("");
  return lines.join("\n");
}

async function main() {
  const result = await runProbe();
  if (asJson) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    for (const row of result.rows) {
      const tag = row.ok ? "PASS" : "FAIL";
      console.log(
        `${tag} ${row.status} ${row.host}${row.path} spa=${row.spaShell} error=${row.error || "-"} truncated=${row.truncated} id=${row.requestId || "-"}`,
      );
      if (row.note) console.log(`  note: ${row.note}`);
    }
    console.log(`\nhardFailures=${result.hardFailures.length}`);
  }

  if (receiptPath) {
    writeFileSync(receiptPath, formatReceiptMarkdown(result), "utf8");
    console.error(`wrote receipt ${receiptPath}`);
  }

  if (result.hardFailures.length > 0) {
    process.exitCode = 1;
  }
}

const isDirect =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirect) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
