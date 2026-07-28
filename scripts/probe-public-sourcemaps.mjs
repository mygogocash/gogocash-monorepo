#!/usr/bin/env node
/**
 * Value-free production probe: public *.map must be HTTP 404, not the SPA shell.
 *
 * Usage:
 *   node scripts/probe-public-sourcemaps.mjs
 *   node scripts/probe-public-sourcemaps.mjs --json
 *
 * Exit 0 when hashed customer/admin asset maps 404 with non-SPA bodies.
 * Bare /index.js.map is recorded always; soft-warns (does not fail) until it
 * is a true 404 after the nginx harden redeploy.
 */

import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const CUSTOMER_HOSTS = [
  "https://gogocash.co",
  "https://app.gogocash.co",
];
const ADMIN_HOST = "https://admin.gogocash.co";
const EXPO_JS_RE = /\/_expo\/static\/js\/web\/[^"'\\\s>]+\.js/g;
const NEXT_CHUNK_RE = /\/_next\/static\/chunks\/[^"'\\\s>]+\.js/g;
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
  return idx >= 0 ? process.argv[idx + 1] : null;
})();

/** @typedef {{ host: string, path: string, status: number, contentType: string | null, spaShell: boolean, requestId: string | null, bytes: number, ok: boolean, soft?: boolean, note?: string }} ProbeRow */

export function isSpaShell(body, contentType) {
  // Nginx's stock 404 page is also text/html — do not treat content-type alone
  // as the Expo/Next SPA shell. Scan enough of the body for app markers (the
  // customer shell parks id="root" and /_expo scripts after a large <head>).
  void contentType;
  const sample = String(body || "").slice(0, 65536).toLowerCase();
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

function headerGet(headers, name) {
  if (!headers || typeof headers.get !== "function") return null;
  return headers.get(name);
}

/**
 * @param {string} url
 * @param {{ fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<{ status: number, contentType: string | null, body: string, requestId: string | null, bytes: number }>}
 */
export async function fetchProbe(url, opts = {}) {
  const fetchImpl = opts.fetchImpl || fetch;
  const res = await fetchImpl(url, {
    redirect: "follow",
    headers: {
      Accept: "*/*",
      "User-Agent": "gogocash-probe-public-sourcemaps/1.0",
    },
  });
  const buf = Buffer.from(await res.arrayBuffer());
  const body = buf.toString("utf8");
  return {
    status: res.status,
    contentType: headerGet(res.headers, "content-type"),
    body,
    requestId:
      headerGet(res.headers, "x-railway-request-id") ||
      headerGet(res.headers, "cf-ray") ||
      headerGet(res.headers, "x-request-id"),
    bytes: buf.byteLength,
  };
}

/**
 * @param {Awaited<ReturnType<typeof fetchProbe>>} result
 * @param {{ require404?: boolean, soft?: boolean, note?: string }} [policy]
 */
export function evaluateMapResponse(result, policy = {}) {
  const require404 = policy.require404 !== false;
  const spaShell = isSpaShell(result.body, result.contentType);
  const statusOk = result.status === 404;
  const ok = require404 ? statusOk && !spaShell : true;
  return {
    status: result.status,
    contentType: result.contentType,
    spaShell,
    requestId: result.requestId,
    bytes: result.bytes,
    ok,
    soft: Boolean(policy.soft),
    note: policy.note,
  };
}

/**
 * @param {{ fetchImpl?: typeof fetch, customerHosts?: string[], adminHost?: string }} [opts]
 * @returns {Promise<{ rows: ProbeRow[], hardFailures: ProbeRow[], softWarnings: ProbeRow[] }>}
 */
export async function runProbe(opts = {}) {
  const fetchImpl = opts.fetchImpl || fetch;
  const customerHosts = opts.customerHosts || CUSTOMER_HOSTS;
  const adminHost = opts.adminHost || ADMIN_HOST;
  /** @type {ProbeRow[]} */
  const rows = [];

  for (const host of customerHosts) {
    const home = await fetchProbe(`${host}/`, { fetchImpl });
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
        ok: false,
        note: "no /_expo/static/js/web/*.js discovered on homepage",
      });
      continue;
    }

    for (const jsPath of jsPaths) {
      const mapPath = mapPathForJs(jsPath);
      const result = await fetchProbe(`${host}${mapPath}`, { fetchImpl });
      const evaluated = evaluateMapResponse(result);
      rows.push({
        host,
        path: mapPath,
        ...evaluated,
      });
    }

    const bare = await fetchProbe(`${host}/index.js.map`, { fetchImpl });
    const bareEval = evaluateMapResponse(bare, {
      require404: false,
      soft: true,
      note:
        bare.status === 404 && !isSpaShell(bare.body, bare.contentType)
          ? "bare /index.js.map is hard 404 (nginx harden live)"
          : "bare /index.js.map still SPA-fallback or non-404 — expected until nginx *.map redeploy",
    });
    rows.push({
      host,
      path: "/index.js.map",
      ...bareEval,
      ok: true,
    });
  }

  const adminHome = await fetchProbe(`${adminHost}/`, { fetchImpl });
  let adminChunks = extractNextChunkPaths(adminHome.body).slice(0, 3);
  if (adminChunks.length === 0) {
    // Login wall may hide chunk URLs; still probe a representative hashed path
    // pattern that production historically 404s when maps are absent.
    adminChunks = ["/_next/static/chunks/main-app.js"];
  }
  for (const chunk of adminChunks) {
    const mapPath = mapPathForJs(chunk);
    const result = await fetchProbe(`${adminHost}${mapPath}`, { fetchImpl });
    const evaluated = evaluateMapResponse(result);
    rows.push({
      host: adminHost,
      path: mapPath,
      ...evaluated,
    });
  }

  const hardFailures = rows.filter((row) => !row.soft && !row.ok);
  const softWarnings = rows.filter(
    (row) =>
      row.soft &&
      (row.status !== 404 || row.spaShell) &&
      row.path === "/index.js.map",
  );

  return { rows, hardFailures, softWarnings };
}

function formatReceiptMarkdown(result) {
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
    "| Host | Path | Status | Content-Type | SPA shell? | Request id | Bytes | Gate |",
    "| --- | --- | ---: | --- | --- | --- | ---: | --- |",
  ];

  for (const row of result.rows) {
    const gate = row.soft
      ? row.status === 404 && !row.spaShell
        ? "soft-pass"
        : "soft-warn"
      : row.ok
        ? "pass"
        : "fail";
    lines.push(
      `| ${row.host} | \`${row.path}\` | ${row.status} | ${row.contentType || "—"} | ${row.spaShell ? "yes" : "no"} | ${row.requestId || "—"} | ${row.bytes} | ${gate} |`,
    );
  }

  lines.push("", "## Notes", "");
  for (const row of result.rows) {
    if (row.note) {
      lines.push(`- \`${row.host}${row.path}\`: ${row.note}`);
    }
  }
  if (result.hardFailures.length === 0) {
    lines.push(
      "- Hashed customer `/_expo/.../*.js.map` and admin `/_next/.../*.js.map` returned HTTP 404 with non-SPA bodies.",
    );
  } else {
    lines.push(
      `- Hard failures: ${result.hardFailures.length} (hashed asset maps must 404 without SPA shell).`,
    );
  }
  if (result.softWarnings.length > 0) {
    lines.push(
      `- Soft warnings: ${result.softWarnings.length} bare \`/index.js.map\` path(s) still need the nginx \`\\.map$\` → 404 redeploy.`,
    );
  } else {
    lines.push("- Bare `/index.js.map` is hard 404 on probed customer hosts.");
  }
  lines.push("");
  return lines.join("\n");
}

async function main() {
  const result = await runProbe();
  if (asJson) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    for (const row of result.rows) {
      const tag = row.soft ? "SOFT" : row.ok ? "PASS" : "FAIL";
      console.log(
        `${tag} ${row.status} ${row.host}${row.path} spa=${row.spaShell} id=${row.requestId || "-"}`,
      );
      if (row.note) console.log(`  note: ${row.note}`);
    }
    console.log(
      `\nhardFailures=${result.hardFailures.length} softWarnings=${result.softWarnings.length}`,
    );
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
