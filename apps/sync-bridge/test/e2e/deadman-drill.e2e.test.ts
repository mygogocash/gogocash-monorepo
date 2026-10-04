// The dead-man drill on the real engines (#3018; plan §7.5 "SIGSTOP the
// bridge; a page must arrive within 10 minutes", §14.2-B ops). A stage child
// runs the bridge's real composition on rs0 and Postgres 17 (or a file-backed
// PGlite) with its real dead-man and pager, pointed at a loopback HTTPS stub
// (../support/https-stub.ts) whose test CA it trusts through
// NODE_EXTRA_CA_CERTS. The drill is the plan's scaled down 30 times: the
// bridge pings at most every 2 s (60 s), the stub pages after 15 s without a
// ping, and that page must come within 20 s (10 minutes) of the SIGSTOP.
//
// - SIGSTOP: the stub's missed-heartbeat page comes inside the scaled bound
//   and nothing pings while the bridge is stopped; after SIGCONT the pings
//   resume.
// - A halt (a document the D2 codec refuses) pages once with the value-free
//   body {source, kind, code, ns, at}, and the dead-man stays silent after it.
// - Neither the stub's records nor the bridge's output hold a URL path
//   secret, the stub's host:port or a document value.
// - The control: a "stop" that leaves the bridge running, so the dead-man
//   keeps beating, fails the drill.
// - Certificates are checked: a child that does not trust the stub's CA
//   never reaches it, and reports the failed ping.
//
// Run with --test-concurrency=1 (npm run test:e2e). Synthetic data only.

import assert from "node:assert/strict";

import type { Document } from "mongodb";

import { startHttpsStub, type HttpsStub, type StubEvent } from "../support/https-stub.ts";
import { assertExit, openScenario, type ChildProcessHandle, type Scenario } from "./harness.ts";
import { e2eTest } from "./e2e-test.ts";

/** Plan §7.5, scaled down. */
const SCALE = 30;
/** The dead-man pings at most once per 60 s: 2 s here. */
const PING_INTERVAL_MS = 60_000 / SCALE;
/** A page must arrive within 10 minutes of the SIGSTOP: 20 s here. */
const PAGE_BOUND_MS = 600_000 / SCALE;
/**
 * The stub's window without a ping (a provider's period plus grace). It sits
 * inside the bound with room for a ping already on the wire at the stop and
 * the stub's 100 ms check, and far above the healthy gap of about 2 s, so a
 * loaded machine does not page a healthy bridge.
 */
const STUB_WINDOW_MS = 15_000;
/** A ping whose request was on the wire when the SIGSTOP landed may still be read after it. */
const ON_THE_WIRE_MS = 2_000;
/** Generous: the child starts node, the driver and PGlite on a loaded machine. */
const FIRST_PINGS_MS = 90_000;
const CHILD_TIMEOUT_MS = 300_000;

/** Document values the halt carries; none may reach a log. */
const POISON_HEX = "d1a1d1a1d1a1d1a1d1a1d1a1";
const POISON_NONCE = "drill-nonce-sentinel-7f3e";
const POISON_ADDRESS = "0xdrill-address-sentinel";
const CLOSER_VALUE = "drill-closer-sentinel-b20c";

/**
 * A siwenonces document in the contract's column order whose _id is a 24-hex
 * string: the contract keys the table by ObjectId hex, so the D2 codec refuses
 * it as id-ambiguous (Mongo keeps the string and the ObjectId apart; the row
 * key could not).
 */
function ambiguousNonce(): Document {
  const createdAt = new Date(1_759_000_000_000);
  return { _id: POISON_HEX, __v: 0, address: POISON_ADDRESS, createdAt, nonce: POISON_NONCE, updatedAt: new Date(createdAt.getTime() + 1) };
}

const pingsSince = (stub: HttpsStub, from: number) => stub.events.filter((event) => event.kind === "ping" && event.at >= from);
const tlsRefusedSince = (stub: HttpsStub, from: number) => stub.events.filter((event) => event.kind === "tls-refused" && event.at >= from);

/** Polls until `ready()`, failing with `what` after `timeoutMs`. */
async function waitUntil(ready: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!ready()) {
    assert.ok(performance.now() < deadline, `${what} within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Starts the bridge on the stub and waits until it beats steadily, with no missed-heartbeat page. */
async function startBeating(scenario: Scenario, stub: HttpsStub): Promise<ChildProcessHandle> {
  const startedAt = performance.now();
  const child = scenario.start(["run"], { env: stub.childEnv(PING_INTERVAL_MS), timeoutMs: CHILD_TIMEOUT_MS });
  await waitUntil(() => pingsSince(stub, startedAt).length >= 4, FIRST_PINGS_MS, "the bridge pings the stub 4 times");
  assert.deepEqual(
    stub.events.filter((event) => event.kind !== "ping").map((event) => event.kind),
    [],
    "a healthy bridge is never paged as missed",
  );
  return child;
}

interface StopVerdict {
  /** From the stop to the stub's missed-heartbeat page, or null when none came inside the bound. */
  readonly pageAfterMs: number | null;
  /** Pings the stub read while the bridge was meant to be stopped, past the ones already on the wire. */
  readonly pingsWhileStopped: number;
  readonly problems: readonly string[];
}

/**
 * The drill's judgement: `stop()` must silence the dead-man, so the stub pages
 * a missed heartbeat within the bound and reads no ping in between.
 */
async function stopAndWatch(stub: HttpsStub, stop: () => void): Promise<StopVerdict> {
  const stoppedAt = performance.now();
  stop();
  const missed = await stub.waitFor("missed", stoppedAt, PAGE_BOUND_MS);
  const until = missed?.at ?? performance.now();
  const pingsWhileStopped = stub.events.filter(
    (event) => event.kind === "ping" && event.at > stoppedAt + ON_THE_WIRE_MS && event.at <= until,
  ).length;
  const problems: string[] = [];
  if (missed === null) problems.push(`no missed-heartbeat page within ${PAGE_BOUND_MS} ms of the stop`);
  if (pingsWhileStopped > 0) problems.push(`${pingsWhileStopped} pings while stopped`);
  return { pageAfterMs: missed === null ? null : missed.at - stoppedAt, pingsWhileStopped, problems };
}

/** No forbidden string in any text; the message names the text, never the string. */
function assertValueFree(texts: Readonly<Record<string, string>>, forbidden: readonly string[]): void {
  for (const [where, text] of Object.entries(texts)) {
    forbidden.forEach((value, index) => assert.ok(!text.includes(value), `${where} holds forbidden string #${index}`));
  }
}

e2eTest("the dead-man drill: SIGSTOP pages within the scaled 10 minutes, SIGCONT resumes the pings, a halt pages value-free and stays silent", async (rs) => {
  const stub = await startHttpsStub({ windowMs: STUB_WINDOW_MS });
  const scenario = await openScenario(rs, "deadman_drill");
  let child: ChildProcessHandle | null = null;
  try {
    child = await startBeating(scenario, stub);

    // SIGSTOP: the provider pages within the bound, and nothing pings meanwhile.
    const stop = await stopAndWatch(stub, () => child!.signal("SIGSTOP"));
    assert.deepEqual(stop.problems, [], "the drill");
    assert.ok(stop.pageAfterMs !== null && stop.pageAfterMs <= PAGE_BOUND_MS);

    // SIGCONT: the next caught-up batch beats again, and keeps beating.
    const continuedAt = performance.now();
    child.signal("SIGCONT");
    const recovered = await stub.waitFor("recovered", continuedAt, 60_000);
    assert.ok(recovered !== null, "the pings resume after SIGCONT");
    await waitUntil(() => pingsSince(stub, recovered.at).length >= 3, 60_000, "the resumed bridge pings 3 times");
    assert.equal(stub.events.filter((event) => event.kind === "missed" && event.at > recovered.at).length, 0, "no page after the recovery");

    // A halt: one value-free page, then silence.
    const haltFrom = performance.now();
    const db = scenario.db;
    await db.collection("siwenonces").insertOne(ambiguousNonce());
    // Closes the halting group at once instead of at the server's periodic no-op.
    await db.collection<{ _id: string; s: string }>("docs").insertOne({ _id: "closer", s: CLOSER_VALUE });
    const page = await stub.waitFor("page", haltFrom, 60_000);
    const result = await child.done;
    child = null;
    assertExit(result, 4, "the halt");
    assert.ok(page !== null && page.page !== null && page.page !== undefined, "the halt paged with a JSON body");
    const body = page.page;
    assert.deepEqual(Object.keys(body).sort(), ["at", "code", "kind", "ns", "source"], "the page body is exactly the value-free shape");
    assert.equal(body.source, "sync-bridge");
    assert.equal(body.kind, "halt");
    assert.equal(body.code, "id-ambiguous");
    assert.equal(body.ns, `${db.databaseName}.siwenonces`);
    assert.ok(typeof body.at === "string" && Math.abs(Date.parse(body.at) - Date.now()) < 300_000, "the page carries a current ISO time");
    assert.equal(stub.events.filter((event) => event.kind === "page").length, 1, "one page for the halt");

    // Silence: the dead-man stopped before the mark, so the stub pages a
    // missed heartbeat one window after the last ping, and no ping follows.
    const lastPing = pingsSince(stub, 0).at(-1)!;
    assert.ok(lastPing.at < page.at, "the last ping came before the halt page");
    const silent: StubEvent | null = await stub.waitFor("missed", page.at, STUB_WINDOW_MS + 5_000);
    assert.ok(silent !== null, "the stub pages the silence after the halt");
    assert.equal(pingsSince(stub, page.at).length, 0, "no ping after the halt");

    assertValueFree(
      { "the bridge's output": result.output, "the stub's log": stub.log.join("\n"), "the stub's records": JSON.stringify(stub.events) },
      [...stub.forbidden, POISON_HEX, POISON_NONCE, POISON_ADDRESS, CLOSER_VALUE],
    );
  } finally {
    child?.kill();
    await child?.done;
    await scenario.close();
    await stub.close();
  }
});

e2eTest("control: a stop that leaves the dead-man beating fails the drill", async (rs) => {
  const stub = await startHttpsStub({ windowMs: STUB_WINDOW_MS });
  const scenario = await openScenario(rs, "deadman_drill_control");
  let child: ChildProcessHandle | null = null;
  try {
    child = await startBeating(scenario, stub);
    // No signal: the bridge keeps running and its dead-man keeps beating.
    const verdict = await stopAndWatch(stub, () => undefined);
    assert.equal(verdict.pageAfterMs, null, "no missed-heartbeat page while the dead-man beats");
    assert.ok(verdict.pingsWhileStopped >= 3, `the dead-man kept beating (${verdict.pingsWhileStopped} pings)`);
    assert.deepEqual(
      verdict.problems.map((problem) => problem.replace(/^\d+ /, "<n> ")),
      [`no missed-heartbeat page within ${PAGE_BOUND_MS} ms of the stop`, "<n> pings while stopped"],
      "the drill fails",
    );
  } finally {
    child?.kill();
    await child?.done;
    await scenario.close();
    await stub.close();
  }
});

e2eTest("the stub's certificate is checked: a child that does not trust its CA never reaches it and reports the failed ping", async (rs) => {
  const stub = await startHttpsStub({ windowMs: STUB_WINDOW_MS });
  const scenario = await openScenario(rs, "deadman_drill_untrusted");
  let child: ChildProcessHandle | null = null;
  try {
    const untrusted: Record<string, string> = { ...stub.childEnv(PING_INTERVAL_MS) };
    delete untrusted.NODE_EXTRA_CA_CERTS;
    const startedAt = performance.now();
    child = scenario.start(["run"], { env: untrusted, timeoutMs: CHILD_TIMEOUT_MS });
    // Two attempts, or a ping that got through: whichever comes first.
    await waitUntil(
      () => tlsRefusedSince(stub, startedAt).length >= 2 || pingsSince(stub, startedAt).length > 0,
      FIRST_PINGS_MS,
      "the child tries to ping the stub twice",
    );
    child.kill();
    const result = await child.done;
    child = null;
    assert.equal(pingsSince(stub, startedAt).length, 0, "no ping reaches a stub whose CA the child does not trust");
    assert.ok(tlsRefusedSince(stub, startedAt).length >= 2, "the child broke off the TLS handshake");
    assert.match(result.output, /dead-man ping failed: /, "the child reports the failed ping");
  } finally {
    child?.kill();
    await child?.done;
    await scenario.close();
    await stub.close();
  }
});
