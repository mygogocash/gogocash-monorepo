#!/usr/bin/env node
/**
 * Summarize an EAS Android build log for #1131 measurement gates.
 *
 * Usage:
 *   node scripts/deployment/eas-build-log-summary.mjs <eas-build-id>
 *   EAS_BUILD_JSON=/path/to/build.json node scripts/deployment/eas-build-log-summary.mjs
 *
 * Decodes brotli NDJSON from logFiles[0], groups by phase, and greps for
 * actionable tasks / FROM-CACHE / configuration cache / ABI cmake markers.
 */
import { brotliDecompressSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const buildId = process.argv[2];
const jsonPath = process.env.EAS_BUILD_JSON;
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function loadBuild() {
  if (jsonPath) {
    return JSON.parse(readFileSync(jsonPath, "utf8"));
  }
  if (!buildId) {
    console.error(
      "Usage: node scripts/deployment/eas-build-log-summary.mjs <eas-build-id>",
    );
    process.exit(2);
  }
  const { execFileSync } = await import("node:child_process");
  const raw = execFileSync("npx", ["eas-cli", "build:view", buildId, "--json"], {
    encoding: "utf8",
    cwd: resolve(repoRoot, "apps/app"),
  });
  const start = raw.indexOf("{");
  if (start < 0) {
    throw new Error(`eas build:view returned no JSON for ${buildId}`);
  }
  return JSON.parse(raw.slice(start));
}

function parseNdjson(buffer) {
  const text = buffer.toString("utf8");
  const events = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      // ignore non-JSON noise
    }
  }
  return events;
}

function summarize(events) {
  const phaseMs = new Map();
  let lastTs = null;
  let lastPhase = null;
  const messages = [];

  for (const event of events) {
    const ts = Date.parse(event.timestamp ?? event.time ?? "");
    const phase = event.phase ?? lastPhase ?? "UNKNOWN";
    const msg = typeof event.msg === "string" ? event.msg : "";
    if (msg) messages.push(msg);
    if (Number.isFinite(ts) && lastTs != null && lastPhase) {
      phaseMs.set(lastPhase, (phaseMs.get(lastPhase) ?? 0) + (ts - lastTs));
    }
    if (Number.isFinite(ts)) lastTs = ts;
    lastPhase = phase;
  }

  const joined = messages.join("\n");
  const actionable = joined.match(
    /(\d+)\s+actionable tasks?:\s*(\d+)\s+executed(?:,\s*(\d+)\s+from cache)?/i,
  );
  const fromCache = [...joined.matchAll(/FROM-CACHE/gi)].length;
  const configCache = /configuration cache/i.test(joined);
  const abis = [
    ...new Set(
      [...joined.matchAll(/\[(arm64-v8a|armeabi-v7a|x86|x86_64)\]/g)].map(
        (m) => m[1],
      ),
    ),
  ].sort();

  const phasesMinutes = {};
  let totalMs = 0;
  for (const [phase, ms] of [...phaseMs.entries()].sort((a, b) => b[1] - a[1])) {
    phasesMinutes[phase] = Number((ms / 60000).toFixed(2));
    totalMs += ms;
  }

  return {
    phasesMinutes,
    totalWallMinutes: Number((totalMs / 60000).toFixed(2)),
    actionableMatch: actionable?.[0] ?? null,
    actionable: actionable
      ? {
          total: Number(actionable[1]),
          executed: Number(actionable[2]),
          fromCache: actionable[3] ? Number(actionable[3]) : null,
        }
      : null,
    fromCacheMentions: fromCache,
    configurationCacheMentioned: configCache,
    abis,
  };
}

const build = await loadBuild();
const logUrl = build?.logFiles?.[0] ?? build?.logs?.url;
if (!logUrl) {
  console.error("No logFiles[0] on build JSON");
  process.exit(1);
}

const res = await fetch(logUrl, {
  headers: { "accept-encoding": "br, gzip, deflate" },
});
if (!res.ok) {
  console.error(`Failed to fetch log: ${res.status}`);
  process.exit(1);
}
const raw = Buffer.from(await res.arrayBuffer());
let decoded;
try {
  decoded = brotliDecompressSync(raw);
} catch {
  // Some CDNs already decode; fall back to raw bytes.
  decoded = raw;
}

const summary = {
  buildId: build.id ?? buildId ?? null,
  status: build.status ?? null,
  platform: build.platform ?? null,
  profile: build.buildProfile ?? build.resourceClass ?? null,
  appBuildVersion: build.appBuildVersion ?? null,
  metrics: build.metrics ?? null,
  measuredAt: new Date().toISOString(),
  ...summarize(parseNdjson(decoded)),
};

const out = process.env.EAS_BUILD_SUMMARY_OUT;
if (out) {
  writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
}
console.log(JSON.stringify(summary, null, 2));
