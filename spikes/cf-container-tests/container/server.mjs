#!/usr/bin/env node
/**
 * The S0.20 container (Neon move, Stage 0, #6354). Node built-ins and the
 * #6339 probe only; it holds no credential and logs in to nothing.
 *
 *   GET  /heartbeat  this process's boot id and start time, where Cloudflare
 *                    placed it (CLOUDFLARE_LOCATION, _REGION, _COUNTRY_A2, set
 *                    by the runtime), and its memory.
 *   POST /probe      {"targets":[{"label":"pooled","target":"host:5432"}, ...]}
 *                    runs the #6339 TCP probe on each target and returns the
 *                    numbers under the label. Host names are not returned.
 *
 * Only the Worker's Durable Object can reach this port. On SIGTERM (Cloudflare
 * stops an instance that way) it logs one line and exits.
 */
import { randomBytes } from "node:crypto";
import http from "node:http";
import os from "node:os";
import { pathToFileURL } from "node:url";

import { parseTarget, probeHost } from "./neon-tcp-probe.mjs";

const MAX_BODY_BYTES = 4096;
const MAX_TARGETS = 4;
const LABEL_RE = /^[a-z][a-z0-9-]{0,31}$/;

const log = (line) => console.log(JSON.stringify(line));

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/** The request body, or null when it is over the limit (the rest is drained). */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) tooLarge = true;
      else chunks.push(chunk);
    });
    req.on("end", () => resolve(tooLarge ? null : Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** Each target as {label, host, port}; throws a TypeError that repeats nothing. */
function parseRequest(text) {
  const refuse = () => {
    throw new TypeError("refused: expected 1 to 4 targets of {label, host:port}");
  };
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return refuse();
  }
  const targets = body?.targets;
  if (!Array.isArray(targets) || targets.length === 0 || targets.length > MAX_TARGETS) {
    return refuse();
  }
  return targets.map((t) => {
    if (typeof t?.label !== "string" || !LABEL_RE.test(t.label)) return refuse();
    try {
      return { label: t.label, ...parseTarget(t.target) };
    } catch {
      return refuse();
    }
  });
}

/**
 * The HTTP server. `env` and `probeOptions` exist so tests can run it without
 * Cloudflare and with a short probe; the container always uses the defaults.
 */
export function createApp({ env = process.env, probeOptions } = {}) {
  const startedAt = new Date().toISOString();
  const bootId = randomBytes(8).toString("hex");
  const where = () => ({
    location: env.CLOUDFLARE_LOCATION ?? null,
    region: env.CLOUDFLARE_REGION ?? null,
    country: env.CLOUDFLARE_COUNTRY_A2 ?? null,
  });
  let probing = false;

  const heartbeat = () => ({
    boot_id: bootId,
    started_at: startedAt,
    uptime_s: Math.round(process.uptime()),
    ...where(),
    memory: { rss_bytes: process.memoryUsage().rss, total_bytes: os.totalmem() },
    cpus: os.availableParallelism(),
  });

  async function probe(req, res) {
    const text = await readBody(req);
    if (text === null) return send(res, 413, { error: "body too large" });
    let targets;
    try {
      targets = parseRequest(text);
    } catch (error) {
      return send(res, 400, { error: error.message });
    }
    if (probing) return send(res, 409, { error: "a probe is already running" });
    probing = true;
    try {
      const results = [];
      for (const { label, host, port } of targets) {
        try {
          const { host: _host, ...numbers } = await probeHost({ host, port }, probeOptions);
          results.push({ label, ...numbers });
        } catch (error) {
          results.push({ label, port, error: error.code ?? "ERROR" });
        }
      }
      return send(res, 200, { boot_id: bootId, started_at: startedAt, ...where(), results });
    } finally {
      probing = false;
    }
  }

  const routes = { "/heartbeat": "GET", "/probe": "POST" };
  const server = http.createServer((req, res) => {
    const path = new URL(req.url, "http://container").pathname;
    const method = routes[path];
    if (!method) return send(res, 404, { error: "not found" });
    if (req.method !== method) return send(res, 405, { error: "method not allowed" });
    if (path === "/heartbeat") return send(res, 200, heartbeat());
    return probe(req, res).catch(() => send(res, 500, { error: "probe failed" }));
  });
  server.bootId = bootId;
  server.startedAt = startedAt;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = createApp();
  const port = Number(process.env.PORT ?? 8080);
  app.listen(port, () => {
    log({
      event: "listening",
      port: app.address().port,
      boot_id: app.bootId,
      started_at: app.startedAt,
      location: process.env.CLOUDFLARE_LOCATION ?? null,
    });
  });
  process.once("SIGTERM", () => {
    log({ event: "sigterm", boot_id: app.bootId, uptime_s: Math.round(process.uptime()) });
    app.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}
