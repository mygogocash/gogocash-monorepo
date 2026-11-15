/**
 * The S0.20 Worker (Neon move, Stage 0, #6354). One Durable Object owns the one
 * container (wrangler.jsonc: `basic`, Asia-Pacific only).
 *
 * - Every minute (BEAT_CRON) the Durable Object starts the container if it is
 *   not running, asks it for its heartbeat, and stores the minute, the boot id
 *   and start time of the process that answered, and where it runs.
 * - After each new boot, and every six hours (PROBE_CRON), the container runs
 *   the #6339 TCP probe against the two Neon hosts (set at deploy time with
 *   `--var`; host names only) and the numbers are stored under their labels.
 * - GET /results, /results/beats and /results/probes read what is stored. They
 *   never start the container or run a probe.
 *
 * The container gets no variables from here and holds no credential.
 */
import { DurableObject } from "cloudflare:workers";

import {
  BEAT_CRON,
  CONTAINER_PORT,
  INACTIVITY_TIMEOUT_MS,
  MINUTE_MS,
  PROBE_CRON,
  PROBE_TIMEOUT_MS,
  READY_TIMEOUT_MS,
  minuteOf,
  parseWindow,
  probeTargets,
  route,
  summarizeBeats,
  summarizeProbes,
} from "./logic.js";

const INSTANCE = "s0-20";
// Neon's region is AWS ap-southeast-1 (Singapore). Best effort: Cloudflare
// places the Durable Object near this hint, not necessarily in it.
const LOCATION_HINT = "apac-se";
const RETRY_GAP_MS = 500;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const describe = (error) =>
  `${error?.name ?? "Error"}: ${error?.message ?? String(error)}`.slice(0, 200);

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS beats (
    minute INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    ok INTEGER NOT NULL,
    started_now INTEGER NOT NULL,
    boot_id TEXT,
    started_at TEXT,
    location TEXT,
    region TEXT,
    country TEXT,
    total_mem INTEGER,
    error TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS probes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    reason TEXT NOT NULL,
    boot_id TEXT,
    location TEXT,
    region TEXT,
    country TEXT,
    results TEXT,
    error TEXT
  )`,
];

export class ProbeContainer extends DurableObject {
  constructor(ctx, environment) {
    super(ctx, environment);
    ctx.blockConcurrencyWhile(async () => {
      for (const statement of SCHEMA) ctx.storage.sql.exec(statement);
      // A Durable Object that restarts starts without an inactivity timeout.
      if (ctx.container?.running) {
        await ctx.container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);
      }
    });
  }

  /** Starts the container when it is not running; true when this call started it. */
  async #ensureRunning() {
    const container = this.ctx.container;
    if (!container) throw new Error("no container is configured for this Durable Object");
    if (container.running) return false;
    container.start({ enableInternet: true });
    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);
    return true;
  }

  /** One request to the container, retried until it listens or the deadline passes. */
  async #call(path, init, deadlineMs) {
    const port = this.ctx.container.getTcpPort(CONTAINER_PORT);
    const deadline = Date.now() + deadlineMs;
    for (;;) {
      let res;
      try {
        res = await port.fetch(`http://container${path}`, init);
      } catch (error) {
        // Not listening yet, or the instance went away: retry until the deadline.
        if (Date.now() + RETRY_GAP_MS >= deadline) throw error;
        await sleep(RETRY_GAP_MS);
        continue;
      }
      const body = await res.json().catch(() => ({}));
      if (res.ok) return body;
      const error = new Error(`container answered ${res.status}: ${body.error ?? ""}`);
      if (res.status < 500 || Date.now() + RETRY_GAP_MS >= deadline) throw error;
      await sleep(RETRY_GAP_MS);
    }
  }

  #probedBoot(bootId) {
    return (
      this.ctx.storage.sql
        .exec("SELECT 1 FROM probes WHERE boot_id = ? AND reason = 'boot' LIMIT 1", bootId)
        .toArray().length > 0
    );
  }

  /** Step 2 of the Plan: one heartbeat for the minute of `scheduledTime`. */
  async beat(scheduledTime) {
    const row = {
      minute: minuteOf(scheduledTime),
      at: Date.now(),
      ok: 0,
      started_now: 0,
      boot_id: null,
      started_at: null,
      location: null,
      region: null,
      country: null,
      total_mem: null,
      error: null,
    };
    try {
      row.started_now = (await this.#ensureRunning()) ? 1 : 0;
      const hb = await this.#call("/heartbeat", undefined, READY_TIMEOUT_MS);
      Object.assign(row, {
        ok: 1,
        boot_id: hb.boot_id,
        started_at: hb.started_at,
        location: hb.location,
        region: hb.region,
        country: hb.country,
        total_mem: hb.memory?.total_bytes ?? null,
      });
    } catch (error) {
      row.error = describe(error);
    }
    // A failed retry of a minute never replaces an answered one.
    const verb = row.ok ? "INSERT OR REPLACE" : "INSERT OR IGNORE";
    this.ctx.storage.sql.exec(
      `${verb} INTO beats (minute, at, ok, started_now, boot_id, started_at, location, region, country, total_mem, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      row.minute,
      row.at,
      row.ok,
      row.started_now,
      row.boot_id,
      row.started_at,
      row.location,
      row.region,
      row.country,
      row.total_mem,
      row.error,
    );
    console.log(JSON.stringify({ event: "beat", ...row }));
    if (row.ok && !this.#probedBoot(row.boot_id)) {
      await this.probe(scheduledTime, "boot", row.boot_id);
    }
    return { ok: row.ok, boot_id: row.boot_id, error: row.error };
  }

  /** Step 1 of the Plan: one probe run of both Neon hosts from the container. */
  async probe(scheduledTime, reason, bootId = null) {
    const row = {
      at: Date.now(),
      reason,
      boot_id: bootId,
      location: null,
      region: null,
      country: null,
      results: null,
      error: null,
    };
    try {
      const targets = probeTargets(this.env);
      await this.#ensureRunning();
      const out = await this.#call(
        "/probe",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ targets }),
        },
        PROBE_TIMEOUT_MS,
      );
      Object.assign(row, {
        boot_id: out.boot_id ?? bootId,
        location: out.location,
        region: out.region,
        country: out.country,
        results: JSON.stringify(out.results),
      });
    } catch (error) {
      row.error = describe(error);
    }
    this.ctx.storage.sql.exec(
      `INSERT INTO probes (at, reason, boot_id, location, region, country, results, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      row.at,
      row.reason,
      row.boot_id,
      row.location,
      row.region,
      row.country,
      row.results,
      row.error,
    );
    console.log(JSON.stringify({ event: "probe", scheduled: scheduledTime, ...row }));
    return { error: row.error };
  }

  beatRows() {
    return this.ctx.storage.sql.exec("SELECT * FROM beats ORDER BY minute").toArray();
  }

  probeRuns() {
    return this.ctx.storage.sql
      .exec("SELECT * FROM probes ORDER BY at, id")
      .toArray()
      .map((r) => ({
        ...r,
        at: new Date(r.at).toISOString(),
        results: r.results ? JSON.parse(r.results) : [],
      }));
  }

  results(window) {
    const beats = this.beatRows();
    const runs = this.probeRuns();
    return {
      generated_at: new Date().toISOString(),
      window: {
        from: new Date(window.from).toISOString(),
        to: new Date(window.to).toISOString(),
        minutes: (window.to - window.from) / MINUTE_MS + 1,
      },
      beats: summarizeBeats(beats, window),
      probes: summarizeProbes(runs.filter((r) => {
        const at = Date.parse(r.at);
        return at >= window.from && at < window.to + MINUTE_MS;
      })),
    };
  }

  firstMinute() {
    const row = this.ctx.storage.sql.exec("SELECT MIN(minute) AS first FROM beats").one();
    return row.first ?? null;
  }
}

const stubFor = (bindings) =>
  bindings.PROBE_CONTAINER.getByName(INSTANCE, { locationHint: LOCATION_HINT });

const json = (body, status = 200) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

export default {
  async scheduled(controller, bindings) {
    const stub = stubFor(bindings);
    if (controller.cron === BEAT_CRON) {
      await stub.beat(controller.scheduledTime);
    } else if (controller.cron === PROBE_CRON) {
      await stub.probe(controller.scheduledTime, "schedule");
    } else {
      console.error(JSON.stringify({ event: "unknown_cron", cron: controller.cron }));
    }
  },

  async fetch(request, bindings) {
    const url = new URL(request.url);
    const found = route(request.method, url.pathname);
    if (found.status === 404) return json({ error: "not found" }, 404);
    if (found.status === 405) return json({ error: "method not allowed" }, 405);
    const stub = stubFor(bindings);
    if (found.kind === "beats") return json(await stub.beatRows());
    if (found.kind === "probes") return json(await stub.probeRuns());
    let window;
    try {
      window = parseWindow(url.searchParams.get("from"), url.searchParams.get("to"), {
        first: await stub.firstMinute(),
        now: Date.now(),
      });
    } catch (error) {
      return json({ error: error.message }, 400);
    }
    return json(await stub.results(window));
  },
};
