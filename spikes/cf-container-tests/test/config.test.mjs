/**
 * Tests for wrangler.jsonc, the Worker source and the container image (#6354):
 * the schedule, the size and region, the bindings, and that nothing in them can
 * carry a database credential.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { BEAT_CRON, PROBE_CRON } from "../src/logic.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const spike = path.join(here, "..");
const repo = path.join(spike, "..", "..");
const read = (file) => readFileSync(path.join(spike, file), "utf8");

/** JSONC to JSON: drop whole-line comments and trailing commas (enough for this file). */
function parseJsonc(text) {
  const noComments = text
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
  return JSON.parse(noComments.replace(/,(\s*[}\]])/g, "$1"));
}

const config = parseJsonc(read("wrangler.jsonc"));
const worker = read("src/worker.js");

test("the Worker runs on the two schedules the code switches on", () => {
  assert.deepEqual(config.triggers.crons, [BEAT_CRON, PROBE_CRON]);
});

test("one container: default policy, basic (1/4 vCPU, 1 GiB), Asia-Pacific only, one instance", () => {
  assert.equal(config.containers.length, 1);
  const [c] = config.containers;
  assert.equal(c.class_name, "ProbeContainer");
  assert.equal(c.scheduling_policy, "default");
  assert.equal(c.instance_type, "basic");
  assert.deepEqual(c.constraints, { regions: ["APAC"] });
  assert.equal(c.max_instances, 1);
  assert.equal(c.image, "./container/Dockerfile");
});

test("the Durable Object that owns the container is bound and exported with SQLite storage", () => {
  assert.deepEqual(config.durable_objects.bindings, [
    { name: "PROBE_CONTAINER", class_name: "ProbeContainer" },
  ]);
  assert.deepEqual(config.exports, {
    ProbeContainer: { type: "durable-object", storage: "sqlite" },
  });
  assert.equal(config.migrations, undefined, "exports and migrations must not be set together");
  assert.match(worker, /export class ProbeContainer extends DurableObject/);
});

test("a workers.dev address for the read-only results, no preview URLs, no routes", () => {
  assert.equal(config.workers_dev, true);
  assert.equal(config.preview_urls, false);
  assert.equal(config.routes, undefined);
  assert.equal(config.route, undefined);
});

test("the public results have a rate limit of their own", () => {
  assert.deepEqual(config.ratelimits, [
    { name: "RESULTS_LIMITER", namespace_id: "6354", simple: { limit: 30, period: 60 } },
  ]);
});

test("the probe host names are not in the repo: they come at deploy time", () => {
  assert.equal(config.vars, undefined);
  const text = read("wrangler.jsonc") + worker;
  assert.ok(!/neon\.tech/i.test(text), "a Neon host name is committed");
});

test("nothing can carry a database credential into the Worker or the container", () => {
  const sources = [
    read("wrangler.jsonc"),
    worker,
    read("src/logic.js"),
    read("container/server.mjs"),
    read("container/Dockerfile"),
  ].join("\n");
  for (const pattern of [
    /postgres(ql)?:\/\//i,
    /mongodb(\+srv)?:\/\//i,
    /DATABASE_URL/,
    /MONGO_URI/,
    /NEON_[A-Z_]*URL/,
    /PGPASSWORD|PASSWORD\s*[:=]/i,
    /secrets_store|secret_store/i,
  ]) {
    assert.ok(!pattern.test(sources), `found ${pattern}`);
  }
  // The container gets no variables from the Worker: only the runtime's own.
  assert.ok(!/\benv\s*:/.test(worker), "the Worker passes variables to the container");
  assert.match(worker, /\.start\(\{ enableInternet: true \}\)/);
});

test("the container image is the API's pinned Node image, built-ins only, not root", () => {
  const dockerfile = read("container/Dockerfile");
  const api = readFileSync(path.join(repo, "apps", "api", "Dockerfile"), "utf8");
  const from = dockerfile.match(/^FROM (\S+)/m)[1];
  assert.match(from, /^node:[0-9.]+-alpine@sha256:[0-9a-f]{64}$/);
  assert.ok(api.includes(from), "not the image apps/api/Dockerfile pins");
  assert.match(dockerfile, /^USER node$/m);
  assert.ok(!/npm (ci|install)/.test(dockerfile), "the image installs packages");
  assert.match(dockerfile, /^COPY neon-tcp-probe\.mjs server\.mjs \.\/$/m);
});

test("the probe in the image is byte for byte the probe of #6339", () => {
  const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
  assert.equal(
    sha(path.join(spike, "container", "neon-tcp-probe.mjs")),
    sha(path.join(repo, "scripts", "migration", "neon-tcp-probe.mjs")),
  );
});

test("the server imports only Node built-ins and the probe", () => {
  const imports = [...read("container/server.mjs").matchAll(/^import .* from "([^"]+)";$/gm)].map(
    (m) => m[1],
  );
  for (const name of imports) {
    assert.ok(name.startsWith("node:") || name === "./neon-tcp-probe.mjs", `imports ${name}`);
  }
});
