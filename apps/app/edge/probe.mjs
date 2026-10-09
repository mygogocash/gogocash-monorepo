#!/usr/bin/env node
// Customer web contract probe (migration track F exit: "a positive CSP-header
// probe per route" and contract probes on the throwaway host).
//
//   node apps/app/edge/probe.mjs https://<origin> [--json]
//
// Read-only: GET requests that send no data, never to /ingest (that would
// post analytics). Checks the origin against ./contract.mjs, so it works the
// same against the Railway nginx image and the Cloudflare Worker. Exit 0 when
// every check passes, 1 otherwise.

import {
  APP_CSP,
  AUTH_HELPER_CSP,
  EXACT_FILES,
  HSTS,
  IMMUTABLE,
  NOSNIFF,
  REDIRECTS,
  REFERRER_POLICY,
} from "./contract.mjs";

/** SPA routes that must answer with the document and its enforced CSP. */
export const DOCUMENT_PATHS = [
  "/",
  "/brands",
  "/discover",
  "/privacy-notice",
  "/terms-of-service",
];

/** Cache-Control directives as a set: nginx and Cloudflare order them differently. */
export function sameDirectives(actual, expected) {
  const norm = (value) =>
    value
      .toLowerCase()
      .split(",")
      .map((d) => d.trim())
      .filter(Boolean)
      .sort()
      .join(",");
  return norm(actual) === norm(expected);
}

/** The SPA shell is the failure mode a hard 404 exists to prevent. */
export function isSpaShell(body) {
  return body.includes('<div id="root"');
}

/**
 * @param {string} origin
 * @param {(input: URL, init?: RequestInit) => Promise<Response>} [fetchImpl]
 */
export async function probe(origin, fetchImpl = fetch) {
  const base = new URL(origin);
  const results = [];
  const record = (name, ok, detail = "") => results.push({ name, ok, detail });
  const get = (path) =>
    fetchImpl(new URL(path, base), {
      redirect: "manual",
      headers: { "User-Agent": "gogocash-edge-probe" },
    });
  const header = (res, name) => res.headers.get(name) ?? "";

  let indexHtml = "";
  for (const path of DOCUMENT_PATHS) {
    const res = await get(path);
    const body = await res.text();
    if (path === "/") indexHtml = body;
    record(
      `document ${path}: 200 html`,
      res.status === 200 && header(res, "content-type").startsWith("text/html"),
      `${res.status} ${header(res, "content-type")}`,
    );
    record(
      `document ${path}: enforced CSP`,
      header(res, "content-security-policy") === APP_CSP,
      header(res, "content-security-policy").slice(0, 60),
    );
    record(
      `document ${path}: HSTS, nosniff, referrer`,
      header(res, "strict-transport-security") === HSTS &&
        header(res, "x-content-type-options") === NOSNIFF &&
        header(res, "referrer-policy") === REFERRER_POLICY,
    );
  }

  for (const [path, spec] of Object.entries(EXACT_FILES)) {
    const res = await get(path);
    const body = await res.text();
    if (res.status === 200) {
      record(
        `file ${path}: type`,
        header(res, "content-type") === spec.contentType,
        header(res, "content-type"),
      );
      record(
        `file ${path}: cache`,
        sameDirectives(header(res, "cache-control"), spec.cacheControl),
        header(res, "cache-control"),
      );
    } else {
      // A missing file must be a hard 404, never the SPA shell.
      record(
        `file ${path}: hard 404 when missing`,
        res.status === 404 && !isSpaShell(body),
        String(res.status),
      );
    }
    record(
      `file ${path}: nosniff`,
      header(res, "x-content-type-options") === NOSNIFF,
    );
  }

  const aasa = await get("/.well-known/apple-app-site-association");
  await aasa.arrayBuffer();
  record(
    "AASA served as JSON",
    aasa.status === 200 && header(aasa, "content-type") === "application/json",
    `${aasa.status} ${header(aasa, "content-type")}`,
  );

  for (const [from, to] of Object.entries(REDIRECTS)) {
    const res = await get(from);
    await res.arrayBuffer();
    record(
      `redirect ${from}`,
      res.status === 301 && header(res, "location") === to,
      `${res.status} ${header(res, "location")}`,
    );
  }

  for (const path of ["/index.js.map", "/.well-known/gogocash-probe-missing"]) {
    const res = await get(path);
    const body = await res.text();
    record(
      `hard 404 ${path}`,
      res.status === 404 && !isSpaShell(body),
      String(res.status),
    );
  }

  const asset = /(?:src|href)="(\/_expo\/static\/[^"]+\.js)"/.exec(
    indexHtml,
  )?.[1];
  if (!asset) {
    record(
      "immutable bundle found in index.html",
      false,
      "no /_expo/static script in the document",
    );
  } else {
    const res = await get(asset);
    await res.arrayBuffer();
    record(
      `immutable ${asset}: cache`,
      res.status === 200 &&
        sameDirectives(header(res, "cache-control"), IMMUTABLE.cacheControl),
      header(res, "cache-control"),
    );
    const map = await get(`${asset}.map`);
    await map.arrayBuffer();
    record(
      `source map ${asset}.map: 404`,
      map.status === 404,
      String(map.status),
    );
  }

  const auth = await get("/__/auth/iframe");
  await auth.arrayBuffer();
  record(
    "Firebase helper: frame-only CSP, no-store",
    header(auth, "content-security-policy") === AUTH_HELPER_CSP &&
      header(auth, "cache-control").includes("no-store"),
    `${auth.status} ${header(auth, "cache-control")}`,
  );

  return {
    origin: base.origin,
    passed: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [origin, flag] = process.argv.slice(2);
  if (!origin) {
    console.error(
      "usage: node apps/app/edge/probe.mjs https://<origin> [--json]",
    );
    process.exit(2);
  }
  const report = await probe(origin);
  if (flag === "--json") console.log(JSON.stringify(report, null, 2));
  else {
    for (const r of report.results)
      console.log(
        `${r.ok ? "PASS" : "FAIL"} ${r.name}${r.ok || !r.detail ? "" : ` — ${r.detail}`}`,
      );
    console.log(
      `${report.passed} passed, ${report.failed} failed: ${report.origin}`,
    );
  }
  process.exitCode = report.failed ? 1 : 0;
}
