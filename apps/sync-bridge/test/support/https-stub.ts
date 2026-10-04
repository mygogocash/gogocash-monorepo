// A loopback HTTPS stand-in for the dead-man provider and the paging webhook
// (#3018; plan §7.5 "SIGSTOP the bridge; a page must arrive within 10
// minutes" and the §14.2-B ops drills). A stage child reaches it through the
// bridge's real ops modules (src/ops/deadman.ts, src/ops/pager.ts) and the
// global fetch, and trusts its test CA through NODE_EXTRA_CA_CERTS
// (./tls-endpoint.ts): no certificate check is turned off. Every request is
// answered directly, never with a redirect.
//
// Like a dead-man provider, it arms on the first ping, records a missed
// heartbeat once `windowMs` passes without one, and a recovery at the next
// ping. The window is the provider's scaled down, so a drill takes seconds.
// Each route's path carries a random secret, as a provider's ping URL does.
//
// What it records is value-free: event kinds, monotonic times and a page's
// parsed body (which the bridge limits to {source, kind, code, ns, at});
// never a path, a host, a header or a raw body.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loopbackCertificates } from "./tls-endpoint.ts";

/** `refused`: a request off the stub's routes; `tls-refused`: a client that broke off the TLS handshake. */
export type StubEventKind = "ping" | "page" | "missed" | "recovered" | "refused" | "tls-refused";

export interface StubEvent {
  readonly kind: StubEventKind;
  /** When it was recorded: ms on this process's monotonic clock (performance.now()). */
  readonly at: number;
  /** A page's body, parsed; null when it was not a JSON object. */
  readonly page?: Readonly<Record<string, unknown>> | null;
}

export interface HttpsStub {
  /**
   * The stage child's environment for the stub: both URLs under the test-only
   * names, the dead-man's least interval and the CA file.
   */
  childEnv(deadmanIntervalMs: number): Record<string, string>;
  /** Everything recorded, in order. */
  readonly events: readonly StubEvent[];
  /** One value-free line per event. */
  readonly log: readonly string[];
  /** What no log may contain: both path secrets and the stub's host:port. */
  readonly forbidden: readonly string[];
  /** The first event of `kind` recorded at or after `from`, or null once `timeoutMs` has passed. */
  waitFor(kind: StubEventKind, from: number, timeoutMs: number): Promise<StubEvent | null>;
  close(): Promise<void>;
}

/**
 * No forbidden string (a stub's `forbidden`, a document value) in any of the
 * texts: a child's output, the stub's log or its records. The message names
 * the text and the string's index, never the string.
 */
export function assertValueFree(texts: Readonly<Record<string, string>>, forbidden: readonly string[]): void {
  for (const [where, text] of Object.entries(texts)) {
    forbidden.forEach((value, index) => assert.ok(!text.includes(value), `${where} holds forbidden string #${index}`));
  }
}

/** A page body larger than this is not read: the bridge's is about 120 bytes. */
const MAX_BODY = 4096;

export async function startHttpsStub(options: { readonly windowMs: number; readonly checkEveryMs?: number }): Promise<HttpsStub> {
  const { windowMs } = options;
  const certificates = loopbackCertificates();
  const dir = mkdtempSync(join(tmpdir(), "sync-bridge-stub-"));
  const caFile = join(dir, "ca.pem");
  writeFileSync(caFile, certificates.ca, { mode: 0o600 });

  const deadmanSecret = randomBytes(16).toString("hex");
  const pageSecret = randomBytes(16).toString("hex");
  const routes = new Map<string, "ping" | "page">([
    [`/ping/${deadmanSecret}`, "ping"],
    [`/page/${pageSecret}`, "page"],
  ]);

  const events: StubEvent[] = [];
  const log: string[] = [];
  const waiters = new Set<{ kind: StubEventKind; from: number; settle: (event: StubEvent | null) => void }>();
  const record = (event: StubEvent, line: string) => {
    events.push(event);
    log.push(line);
    for (const waiter of waiters) if (waiter.kind === event.kind && event.at >= waiter.from) waiter.settle(event);
  };

  let lastPing: number | null = null;
  let down = false;
  const check = () => {
    const now = performance.now();
    if (lastPing === null || down || now - lastPing <= windowMs) return;
    down = true;
    record({ kind: "missed", at: now }, `missed: no ping for ${Math.round(now - lastPing)} ms`);
  };
  const checker = setInterval(check, options.checkEveryMs ?? 100);
  checker.unref();

  const server: Server = createServer({ key: certificates.key, cert: certificates.cert }, (request, response) => {
    const route = request.method === "POST" ? routes.get(request.url ?? "") : undefined;
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
    });
    request.on("end", () => {
      const now = performance.now();
      if (route === undefined) {
        record({ kind: "refused", at: now }, "refused: not a stub route");
        response.writeHead(404).end();
        return;
      }
      if (route === "ping") {
        if (down) record({ kind: "recovered", at: now }, "recovered");
        down = false;
        lastPing = now;
        record({ kind: "ping", at: now }, "ping");
      } else {
        let page: Record<string, unknown> | null = null;
        try {
          const parsed: unknown = size <= MAX_BODY ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
          if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) page = parsed as Record<string, unknown>;
        } catch {
          page = null;
        }
        record({ kind: "page", at: now, page }, page === null ? "page: not a JSON object" : "page");
      }
      response.writeHead(200, { "content-type": "text/plain" }).end("OK");
    });
  });
  // A client that does not trust the test CA breaks off here. Only the fact is
  // recorded: the error could name the peer's address.
  server.on("tlsClientError", () => record({ kind: "tls-refused", at: performance.now() }, "tls-refused: the handshake failed"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // A stub that a failed setup never closes must not keep the test file alive
  // (it would hang until the job's timeout): while a test runs, its child and
  // its timers hold the event loop.
  server.unref();
  const { port } = server.address() as AddressInfo;
  const base = `https://127.0.0.1:${port}`;

  return {
    childEnv: (deadmanIntervalMs) => ({
      SYNC_BRIDGE_E2E_DEADMAN_URL: `${base}/ping/${deadmanSecret}`,
      SYNC_BRIDGE_E2E_PAGE_URL: `${base}/page/${pageSecret}`,
      SYNC_BRIDGE_E2E_DEADMAN_INTERVAL_MS: String(deadmanIntervalMs),
      NODE_EXTRA_CA_CERTS: caFile,
    }),
    events,
    log,
    forbidden: [deadmanSecret, pageSecret, `127.0.0.1:${port}`, `localhost:${port}`],
    waitFor(kind, from, timeoutMs) {
      const found = events.find((event) => event.kind === kind && event.at >= from);
      if (found !== undefined) return Promise.resolve(found);
      return new Promise((resolve) => {
        const waiter = {
          kind,
          from,
          settle: (event: StubEvent | null) => {
            clearTimeout(timer);
            waiters.delete(waiter);
            resolve(event);
          },
        };
        const timer = setTimeout(() => waiter.settle(null), timeoutMs);
        waiters.add(waiter);
      });
    },
    async close() {
      clearInterval(checker);
      for (const waiter of waiters) waiter.settle(null);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
