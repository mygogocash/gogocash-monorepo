/**
 * Test stand-ins for the Cloudflare runtime (#6354). test/worker.test.mjs maps
 * the `cloudflare:workers` import to this file, so `DurableObject` here is the
 * base class src/worker.js extends. Storage is a real SQLite (node:sqlite) in
 * memory; the container is a fake whose HTTP answers each test supplies.
 */
import { DatabaseSync } from "node:sqlite";

export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}

function cursor(rows) {
  return {
    toArray: () => rows,
    one: () => {
      if (rows.length !== 1) throw new Error(`expected one row, got ${rows.length}`);
      return rows[0];
    },
  };
}

function fakeStorage() {
  const db = new DatabaseSync(":memory:");
  return {
    sql: {
      exec(query, ...bindings) {
        const statement = db.prepare(query);
        if (/^\s*SELECT/i.test(query)) {
          return cursor(statement.all(...bindings).map((row) => ({ ...row })));
        }
        statement.run(...bindings);
        return cursor([]);
      },
    },
  };
}

/** A container whose port answers with `handler(path, init)`. */
export function fakeContainer(handler, { running = false } = {}) {
  const container = {
    running,
    starts: [],
    destroyed: [],
    timeouts: [],
    requests: [],
    start(options) {
      if (container.running) throw new Error("the container is already running");
      container.running = true;
      container.starts.push(options);
    },
    async setInactivityTimeout(ms) {
      container.timeouts.push(ms);
    },
    async destroy(reason) {
      container.running = false;
      container.destroyed.push(reason);
    },
    getTcpPort() {
      return {
        fetch: (url, init = {}) => {
          const path = new URL(url).pathname;
          container.requests.push({ path, init });
          return handler(path, init);
        },
      };
    },
  };
  return container;
}

/** A Durable Object state with real SQLite storage and the given container. */
export function fakeState(container) {
  const pending = [];
  return {
    storage: fakeStorage(),
    container,
    blockConcurrencyWhile(fn) {
      const p = fn();
      pending.push(p);
      return p;
    },
    ready: () => Promise.all(pending),
  };
}

export const heartbeat = (bootId = "boot-a") =>
  Response.json({
    boot_id: bootId,
    started_at: "2026-11-20T00:00:00.000Z",
    location: "sin01",
    region: "APAC",
    country: "SG",
    memory: { total_bytes: 1073741824, rss_bytes: 50000000 },
  });

export const probeAnswer = (bootId = "boot-a") =>
  Response.json({
    boot_id: bootId,
    location: "sin01",
    region: "APAC",
    country: "SG",
    results: [
      { label: "pooled", port: 5432, family: "IPv4", samples: 280, failures: 0, p50_ms: 3.5, p95_ms: 4.2, max_ms: 12 },
      { label: "direct", port: 5432, family: "IPv4", samples: 280, failures: 0, p50_ms: 3.6, p95_ms: 4.4, max_ms: 9 },
    ],
  });

/** A promise with its resolve function, to hold an answer back. */
export function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Lets pending promise callbacks run. */
export const tick = () => new Promise((resolve) => setImmediate(resolve));
