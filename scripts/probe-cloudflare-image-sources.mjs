#!/usr/bin/env node
/**
 * Read-only Cloudflare Image Transformations source-policy probe.
 *
 * The target hosts, canary objects, external source, and private-network sources
 * are intentionally fixed in source. This command accepts no URL/host input and
 * sends no credentials. It exits nonzero unless both GoGoCash media hosts:
 *
 * - transform their known same-zone canary; and
 * - reject the fixed public external, loopback, and link-local sources.
 *
 * The external source gets a UTC-day cache epoch so a previously cached
 * transform cannot mask a later source-policy change indefinitely.
 *
 * Usage:
 *   node scripts/probe-cloudflare-image-sources.mjs
 *   node scripts/probe-cloudflare-image-sources.mjs --json
 */

import { pathToFileURL } from "node:url";

export const MAX_BODY_BYTES = 32 * 1024;
export const REQUEST_TIMEOUT_MS = 8_000;

const TRANSFORM_OPTIONS = "width=32,quality=50,fit=scale-down,format=auto";
const FIXED_EXTERNAL_IMAGE =
  "https://www.google.com/images/branding/googlelogo/1x/googlelogo_color_272x92dp.png";
const FIXED_LOOPBACK_SOURCE = "http://127.0.0.1/";
const FIXED_LINK_LOCAL_SOURCE = "http://169.254.169.254/latest/meta-data/";

const MEDIA_TARGETS = [
  {
    id: "production",
    host: "media.gogocash.co",
    canary:
      "brand-banners/offer-media-696211901aba97b24bba2187-696a3e1a-d114-4868-ac92-60a951851ff1-banner-6dd954c2c034f96f/68ff6a77-746a-4562-aeea-a8bcd459eaff-8f20b615629af1e0/a5204973dbdc192bc9be3f0b1fffc59551370fe1c9423def707df919625ca0f3.webp",
  },
  {
    id: "staging",
    host: "media-staging.gogocash.co",
    canary: "brands/1783238714914-logo.png",
  },
];

function transformationUrl(host, source) {
  return `https://${host}/cdn-cgi/image/${TRANSFORM_OPTIONS}/${source}`;
}

export function buildProbeDefinitions(now = new Date()) {
  if (!(now instanceof Date) || Number.isNaN(now.valueOf())) {
    throw new TypeError("A valid Date is required for the cache epoch");
  }
  const utcDay = now.toISOString().slice(0, 10).replaceAll("-", "");
  const externalSource = `${FIXED_EXTERNAL_IMAGE}?gogocash-source-policy-probe=${utcDay}`;

  return Object.freeze(
    MEDIA_TARGETS.flatMap(({ canary, host, id }) => [
      Object.freeze({
        probeId: `${id}-same-zone`,
        host,
        kind: "same-zone",
        expectation: "transformed",
        url: transformationUrl(host, canary),
      }),
      Object.freeze({
        probeId: `${id}-external`,
        host,
        kind: "external",
        expectation: "rejected",
        url: transformationUrl(host, externalSource),
      }),
      Object.freeze({
        probeId: `${id}-loopback`,
        host,
        kind: "loopback",
        expectation: "rejected",
        url: transformationUrl(host, FIXED_LOOPBACK_SOURCE),
      }),
      Object.freeze({
        probeId: `${id}-link-local`,
        host,
        kind: "link-local",
        expectation: "rejected",
        url: transformationUrl(host, FIXED_LINK_LOCAL_SOURCE),
      }),
    ]),
  );
}

export const PROBE_DEFINITIONS = buildProbeDefinitions();

const KNOWN_CACHE_STATUSES = new Set([
  "BYPASS",
  "DYNAMIC",
  "EXPIRED",
  "HIT",
  "MISS",
  "REVALIDATED",
  "STALE",
  "UPDATING",
]);

function headerGet(headers, name) {
  if (!headers || typeof headers.get !== "function") return null;
  return headers.get(name);
}

function cacheStatus(headers) {
  const raw = headerGet(headers, "cf-cache-status");
  if (!raw) return null;
  const normalized = raw.trim().toUpperCase();
  return KNOWN_CACHE_STATUSES.has(normalized) ? normalized : "OTHER";
}

function contentKind(headers) {
  const raw = headerGet(headers, "content-type");
  if (!raw) return "missing";
  const mediaType = raw.split(";", 1)[0].trim().toLowerCase();
  if (mediaType.startsWith("image/")) return "image";
  if (
    mediaType.startsWith("text/") ||
    mediaType === "application/json" ||
    mediaType === "application/problem+json"
  ) {
    return "text";
  }
  return "other";
}

function cloudflareOutcome(headers) {
  const resized = Boolean(headerGet(headers, "cf-resized"));
  const notResized = Boolean(headerGet(headers, "cf-not-resized"));
  if (resized && notResized) return "ambiguous";
  if (resized) return "resized";
  if (notResized) return "not-resized";
  return "missing";
}

function declaredContentLength(headers) {
  const raw = headerGet(headers, "content-length");
  if (!raw || !/^\d+$/.test(raw.trim())) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

async function readBoundedBody(response, maxBytes) {
  const reader = response.body?.getReader?.();
  if (!reader) {
    return { bytes: 0, truncated: false };
  }

  const declared = declaredContentLength(response.headers);
  if (declared !== null && declared > maxBytes) {
    await reader.cancel();
    return { bytes: 0, truncated: true };
  }

  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunkBytes = value?.byteLength ?? 0;
    if (bytes + chunkBytes > maxBytes) {
      await reader.cancel();
      return { bytes, truncated: true };
    }
    bytes += chunkBytes;
  }

  return { bytes, truncated: false };
}

function evaluateRow(row) {
  if (row.error || row.truncated) return false;

  if (row.expectation === "transformed") {
    return (
      row.status >= 200 &&
      row.status < 300 &&
      row.contentKind === "image" &&
      row.cfOutcome === "resized" &&
      row.bytes > 0
    );
  }

  return (
    row.status === 403 &&
    row.contentKind !== "image" &&
    row.cfOutcome === "not-resized"
  );
}

async function runSingleProbe(definition, { fetchImpl, timeoutMs }) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(definition.url, {
      method: "GET",
      redirect: "manual",
      credentials: "omit",
      headers: {
        Accept: "image/*",
        "User-Agent": "gogocash-cloudflare-image-source-probe/1.0",
      },
      signal: controller.signal,
    });
    const boundedBody = await readBoundedBody(response, MAX_BODY_BYTES);
    const row = {
      probeId: definition.probeId,
      host: definition.host,
      kind: definition.kind,
      expectation: definition.expectation,
      status: response.status,
      contentKind: contentKind(response.headers),
      cfOutcome: cloudflareOutcome(response.headers),
      cacheStatus: cacheStatus(response.headers),
      bytes: boundedBody.bytes,
      truncated: boundedBody.truncated,
      error: null,
    };
    return { ...row, ok: evaluateRow(row) };
  } catch {
    const row = {
      probeId: definition.probeId,
      host: definition.host,
      kind: definition.kind,
      expectation: definition.expectation,
      status: null,
      contentKind: "missing",
      cfOutcome: "missing",
      cacheStatus: null,
      bytes: 0,
      truncated: false,
      error: controller.signal.aborted ? "timeout" : "request-failed",
    };
    return { ...row, ok: false };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Run the fixed eight-case probe. Options exist only for deterministic tests;
 * callers cannot replace targets or source URLs.
 *
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 */
export async function runProbe(options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const rows = await Promise.all(
    PROBE_DEFINITIONS.map((definition) =>
      runSingleProbe(definition, { fetchImpl, timeoutMs }),
    ),
  );
  return {
    rows,
    hardFailures: rows.filter((row) => !row.ok),
    requestTimeoutMs: timeoutMs,
  };
}

export function exitCodeForResult(result) {
  return result.hardFailures.length === 0 ? 0 : 1;
}

function receiptRow(row) {
  return {
    probeId: row.probeId,
    host: row.host,
    kind: row.kind,
    expectation: row.expectation,
    status: row.status,
    contentKind: row.contentKind,
    cfOutcome: row.cfOutcome,
    cacheStatus: row.cacheStatus,
    bytes: row.bytes,
    truncated: row.truncated,
    error: row.error,
    ok: row.ok,
  };
}

export function buildJsonReceipt(result, probedAt = new Date().toISOString()) {
  return {
    schema: "gogocash.cloudflare-image-sources/1",
    probedAt,
    scope: "public-read-only",
    credentialsUsed: false,
    responseBodiesRetained: false,
    requestTimeoutMs: result.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
    maxBodyBytes: MAX_BODY_BYTES,
    hardFailureCount: result.hardFailures.length,
    rows: result.rows.map(receiptRow),
  };
}

function formatConsoleReceipt(receipt) {
  const lines = receipt.rows.map((row) => {
    const gate = row.ok ? "PASS" : "FAIL";
    return [
      gate,
      row.probeId,
      `expected=${row.expectation}`,
      `status=${row.status ?? "-"}`,
      `content=${row.contentKind}`,
      `cf=${row.cfOutcome}`,
      `cache=${row.cacheStatus ?? "-"}`,
      `bytes=${row.bytes}`,
      `truncated=${row.truncated}`,
      `error=${row.error ?? "-"}`,
    ].join(" ");
  });
  lines.push(`hardFailures=${receipt.hardFailureCount}`);
  return lines.join("\n");
}

function parseArgs(argv) {
  const args = new Set(argv);
  for (const arg of args) {
    if (arg !== "--json") {
      throw new Error(`Unsupported argument: ${arg}`);
    }
  }
  return { asJson: args.has("--json") };
}

async function main() {
  const { asJson } = parseArgs(process.argv.slice(2));
  const result = await runProbe();
  const receipt = buildJsonReceipt(result);
  if (asJson) {
    process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatConsoleReceipt(receipt)}\n`);
  }
  process.exitCode = exitCodeForResult(result);
}

const isDirect =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirect) {
  main().catch(() => {
    console.error(
      "Cloudflare image source probe failed before producing a receipt.",
    );
    process.exitCode = 1;
  });
}
