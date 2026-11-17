/**
 * freeze-runner: the MongoDB step of the freeze (#6427).
 *
 * On the one member of the set, replSetStepDown makes every write fail, root
 * included. The step-down lasts as long as the hold, and replSetFreeze is
 * sent in the next command, so the member cannot elect itself in between.
 * This process renews the freeze until it is stopped. replSetFreeze lives in
 * the mongod process: a new topologyVersion.processId, or an uptime that went
 * backwards, means the hold is gone. The pid can stay the same when the start
 * command execs mongod. The run says so and exits. It does not freeze the
 * new process.
 *
 * Stop this process before --abort. A renewal after abort puts the hold back.
 * --abort on a member that is already primary still waits until a write works.
 *
 * The URI is FREEZE_MONGO_URI, or the file FREEZE_MONGO_URI_FILE names.
 * It is never a command-line argument, and it is never printed. Every run
 * except --dry-run requires --confirm-target=<host>, and that value must be
 * one of the URI's hosts. The replica set name is not enough: every
 * environment here uses rs0. --dry-run opens no connection. Output is
 * counts, states and error codes.
 *
 * The probe write is a deleteOne of a fresh id on freeze_probe.proof, on a
 * direct connection. That id is not in the collection, so the delete changes
 * nothing and does not create the database. The read, after the hold is in
 * place, lists the copy's collections and reads one document from each on a
 * replica-set connection with readPreference=secondaryPreferred, which is how
 * the API reads during the freeze. Zero collections is not ok.
 *
 * FREEZE_HOLD_SECONDS (default 3600, minimum 15, maximum 3600) is how long
 * each freeze lasts. The default is the longest hold, so a stall, a killed
 * process or a closed terminal does not let writes return during the copy.
 * --abort lifts it at once. The process renews the hold every 2s and says
 * the margin. If a renewal does not land before the margin runs out, the
 * run alarms and exits. SIGHUP, SIGINT and SIGTERM say that the hold will
 * lapse and writes return.
 *
 *   node scripts/migration/freeze-runner.mjs --confirm-target=<host>
 *   node scripts/migration/freeze-runner.mjs --abort --confirm-target=<host>
 *   node scripts/migration/freeze-runner.mjs --dry-run
 */
import { createRequire } from "node:module";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const { MongoClient, ObjectId } = createRequire(
  path.join(REPO_ROOT, "apps/api/package.json"),
)("mongodb");

const READ_DB = "freeze_probe";
const SKIP_DB = new Set(["admin", "local", "config", READ_DB]);
export const READ_PREFERENCE = "secondaryPreferred";
export const DEFAULT_HOLD_SECONDS = 3600;
export const MIN_HOLD_SECONDS = 15;
export const MAX_HOLD_SECONDS = 3600;
const RENEW_MS = 2_000;
const ALARM_LEAD_MS = 4_000;
const PROBE_MS = 8_000;
const PRIMARY_WAIT_MS = 60_000;
const SIGNAL_EXIT = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

/**
 * A refused write during the step-down. Unauthorized and NoSuchTransaction
 * are the user's role or a transaction, not the freeze.
 */
const STEP_DOWN_REFUSALS = new Set([
  "NotWritablePrimary",
  "NotPrimaryNoSecondaryOk",
  "NotPrimaryOrSecondary",
  "PrimarySteppedDown",
  "InterruptedDueToReplStateChange",
]);

const NEEDED_ACTIONS = [
  "find",
  "remove",
  "listCollections",
  "replSetStateChange",
  "serverStatus",
];

const DRY_LINES = [
  "dry-run: step-down: not run",
  "dry-run: hold: not run",
  "dry-run: renew hold: not run",
  "dry-run: prove write: not run",
  "dry-run: prove read: not run",
  "dry-run: release hold: not run",
  "dry-run: no change",
];

function coded(codeName) {
  const error = new Error(codeName);
  error.codeName = codeName;
  return error;
}

export function refusedByStepDown(codeName) {
  return STEP_DOWN_REFUSALS.has(codeName);
}

function nestedRefusal(error) {
  let current = error;
  for (let depth = 0; current && depth < 4; depth += 1) {
    const codeName = typeof current.codeName === "string" ? current.codeName : "";
    if (refusedByStepDown(codeName)) return codeName;
    if (current.code === 10107) return "NotWritablePrimary";
    current = current.cause;
  }
  return null;
}

function serverCodeName(error) {
  let current = error;
  for (let depth = 0; current && depth < 4; depth += 1) {
    const codeName = typeof current.codeName === "string" ? current.codeName : "";
    if (/^[A-Za-z][A-Za-z0-9]+$/.test(codeName)) return codeName;
    current = current.cause;
  }
  return null;
}

export function classify(error) {
  // A refused write can be wrapped. The server's code is on the cause.
  // Take that, and do not read the message. The runner's own errors set
  // codeName too, so they do not print as Error.
  const refused = nestedRefusal(error);
  if (refused) return { codeName: refused, refusal: true, transient: false };
  const server = serverCodeName(error);
  if (server) return { codeName: server, refusal: false, transient: false };
  const name = typeof error?.name === "string" ? error.name : "Error";
  const transient =
    name === "MongoServerSelectionError" ||
    name === "MongoNetworkError" ||
    name === "MongoNetworkTimeoutError" ||
    name === "MongoPoolClearedError" ||
    name === "MongoNotConnectedError";
  if (transient) return { codeName: name, refusal: false, transient: true };
  const codeName = /^[A-Za-z][A-Za-z0-9]+$/.test(name) ? name : "Error";
  return { codeName, refusal: false, transient: false };
}

function transientName(codeName) {
  return (
    codeName === "MongoServerSelectionError" ||
    codeName === "MongoNetworkError" ||
    codeName === "MongoNetworkTimeoutError" ||
    codeName === "MongoPoolClearedError" ||
    codeName === "MongoNotConnectedError"
  );
}

function say(io, line) {
  io.stdout.write(`${line}\n`);
}

function signalExit(signal) {
  return SIGNAL_EXIT[signal?.name] ?? 130;
}

function signalStop(signal) {
  return { code: signalExit(signal), release: false, signal: true };
}

async function sleep(ms, signal) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (signal?.stopped) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export function parseArgs(argv) {
  let dry = false;
  let abort = false;
  let confirm;
  let sawConfirm = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = String(argv[index]);
    if (arg === "--dry-run") {
      dry = true;
      continue;
    }
    if (arg === "--abort") {
      abort = true;
      continue;
    }
    if (arg === "--confirm-target") {
      const value = argv[index + 1];
      if (value === undefined || String(value).startsWith("--")) throw coded("ConfirmTarget");
      confirm = String(value);
      sawConfirm = true;
      index += 1;
      continue;
    }
    if (arg.startsWith("--confirm-target=")) {
      confirm = arg.slice("--confirm-target=".length);
      sawConfirm = true;
      continue;
    }
    throw coded("UnknownArgument");
  }
  if (dry && abort) throw coded("UnknownArgument");
  return { dry, abort, confirm: sawConfirm ? confirm : undefined };
}

/**
 * The URI from the environment or from a file. A command-line value is refused.
 * The returned string is for the driver only.
 */
export function readUri(env, argv) {
  if (argv.some((arg) => /mongodb(?:\+srv)?:\/\//i.test(String(arg)))) {
    throw coded("UriArgument");
  }
  let uri = "";
  if (typeof env.FREEZE_MONGO_URI === "string" && env.FREEZE_MONGO_URI.trim()) {
    uri = env.FREEZE_MONGO_URI.trim();
  } else if (
    typeof env.FREEZE_MONGO_URI_FILE === "string" &&
    env.FREEZE_MONGO_URI_FILE.trim()
  ) {
    try {
      uri = readFileSync(env.FREEZE_MONGO_URI_FILE, "utf8").trim();
    } catch {
      throw coded("UriUnreadable");
    }
  }
  if (!/^mongodb(?:\+srv)?:\/\//.test(uri)) throw coded("UriMissing");
  return uri;
}

/** Hosts, without userinfo, and the replica set name when the URI carries one. */
export function uriTargets(uri) {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:[^?]*)(?:\?(.*))?$/i.exec(
    String(uri).trim(),
  );
  if (!match) return null;
  const hostPart = match[1].slice(match[1].lastIndexOf("@") + 1);
  const hosts = hostPart
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  const params = new URLSearchParams(match[2] ?? "");
  const replicaSet = params.get("replicaSet") ?? params.get("replicaset") ?? "";
  return { hosts, replicaSet };
}

export function confirmMatches(uri, confirm) {
  const value = String(confirm ?? "").trim();
  if (!value) return false;
  const target = uriTargets(uri);
  if (!target) return false;
  const host = value.toLowerCase();
  if (target.hosts.length === 1 && target.hosts[0] === host) return true;
  if (target.hosts.length > 1 && target.hosts.join(",") === host) return true;
  return false;
}

export function holdSeconds(env) {
  const raw = env.FREEZE_HOLD_SECONDS;
  if (raw === undefined || raw === "") return DEFAULT_HOLD_SECONDS;
  if (!/^[1-9][0-9]*$/.test(String(raw))) throw coded("BadHold");
  const seconds = Number(raw);
  if (seconds < MIN_HOLD_SECONDS || seconds > MAX_HOLD_SECONDS) throw coded("BadHold");
  return seconds;
}

/** Renew well inside the hold, and alarm this long before the hold ends. */
export function renewalPlan(hold) {
  const renewMs = Math.min(RENEW_MS, Math.floor((hold * 1000) / 3));
  const marginMs = hold * 1000 - renewMs;
  const alarmAfterMs = hold * 1000 - ALARM_LEAD_MS;
  if (renewMs < 1_000 || alarmAfterMs <= renewMs || marginMs <= ALARM_LEAD_MS) {
    throw coded("BadHold");
  }
  return { renewMs, marginMs, alarmAfterMs };
}

function holdClock(hold) {
  const plan = renewalPlan(hold);
  return {
    hold,
    renewMs: plan.renewMs,
    marginMs: plan.marginMs,
    alarmAfterMs: plan.alarmAfterMs,
    lastRenewedAt: 0,
    nextRenewAt: 0,
    markRenewed(now = Date.now()) {
      this.lastRenewedAt = now;
      this.nextRenewAt = now + plan.renewMs;
    },
    lapsed(now = Date.now()) {
      return this.lastRenewedAt > 0 && now - this.lastRenewedAt >= plan.alarmAfterMs;
    },
    due(now = Date.now()) {
      return this.lastRenewedAt > 0 && now >= this.nextRenewAt;
    },
  };
}

/** The step-down lasts the whole hold, so the freeze cannot miss it. */
export function stepDownSeconds(hold) {
  return hold;
}

/**
 * maxTimeMS stays under mongod 8.3.7's 60s RSTL fassert. A forced step-down
 * that waits out that limit aborts the process (fassert 7152000).
 */
export const STEP_DOWN_MAX_TIME_MS = 10_000;

export function stepDownCommand(hold) {
  return {
    replSetStepDown: stepDownSeconds(hold),
    secondaryCatchUpPeriodSecs: 0,
    force: true,
    maxTimeMS: STEP_DOWN_MAX_TIME_MS,
  };
}

/**
 * A replica-set URI with secondaryPreferred and no direct connection.
 * Credentials stay in the string for the driver and are never printed.
 */
export function apiReadUri(uri, setName) {
  const match = /^(mongodb(?:\+srv)?:\/\/)([^?]*)(?:\?(.*))?$/i.exec(String(uri).trim());
  if (!match || typeof setName !== "string" || !setName) throw coded("UriMissing");
  const params = new URLSearchParams(match[3] ?? "");
  params.delete("directConnection");
  params.set("replicaSet", setName);
  params.set("readPreference", READ_PREFERENCE);
  return `${match[1]}${match[2]}?${params.toString()}`;
}

export function memberCounts(hello) {
  const hosts = Array.isArray(hello?.hosts) ? hello.hosts.length : 0;
  const passives = Array.isArray(hello?.passives) ? hello.passives.length : 0;
  const arbiters = Array.isArray(hello?.arbiters) ? hello.arbiters.length : 0;
  return {
    hosts,
    passives,
    arbiters,
    one: hosts === 1 && passives === 0 && arbiters === 0,
  };
}

export function freezeLost(state) {
  const counts = memberCounts(state);
  if (!counts.one) {
    return `NOT FROZEN: the set has ${counts.hosts} electable member(s), ${counts.passives} passive(s) and ${counts.arbiters} arbiter(s)`;
  }
  if (state?.isWritablePrimary === true || typeof state?.primary === "string") {
    return "NOT FROZEN: a member is primary";
  }
  return "";
}

export function userCanFreeze(status) {
  const users = status?.authInfo?.authenticatedUsers;
  if (!Array.isArray(users)) return { ok: false, missing: ["connectionStatus"] };
  if (users.length === 0) return { ok: true, missing: [] };
  const roles = status?.authInfo?.authenticatedUserRoles ?? [];
  if (roles.some((role) => role?.role === "root" && role?.db === "admin")) {
    return { ok: true, missing: [] };
  }
  const privs = status?.authInfo?.authenticatedUserPrivileges;
  if (!Array.isArray(privs)) return { ok: false, missing: ["privileges"] };
  const actions = new Set();
  for (const priv of privs) {
    for (const action of priv?.actions ?? []) actions.add(action);
  }
  const missing = NEEDED_ACTIONS.filter((action) => !actions.has(action));
  return { ok: missing.length === 0, missing };
}

async function connect(uri, options = {}) {
  const { direct = true, readPreference, selectMs = 5_000 } = options;
  const client = new MongoClient(uri, {
    directConnection: direct,
    serverSelectionTimeoutMS: selectMs,
    socketTimeoutMS: 20_000,
    ...(readPreference ? { readPreference } : {}),
  });
  await client.connect();
  return client;
}

async function connectApi(uri, setName) {
  const client = new MongoClient(apiReadUri(uri, setName), {
    directConnection: false,
    readPreference: READ_PREFERENCE,
    serverSelectionTimeoutMS: 8_000,
    socketTimeoutMS: 20_000,
    appName: "freeze-runner-api-read",
  });
  await client.connect();
  return client;
}

function retryable(error) {
  const kind = classify(error);
  return kind.transient || kind.codeName === "MaxTimeMSExpired";
}

async function hello(client, maxTimeMS = 0) {
  const command = { hello: 1 };
  if (maxTimeMS > 0) command.maxTimeMS = maxTimeMS;
  return client.db("admin").command(command);
}

async function stepDown(client, hold) {
  try {
    await client.db("admin").command(stepDownCommand(hold));
  } catch (error) {
    const kind = classify(error);
    if (!kind.transient && !kind.refusal) throw error;
  }
  const deadline = Date.now() + 5_000;
  let sawWritablePrimary = false;
  for (;;) {
    try {
      const state = await hello(client);
      if (state.isWritablePrimary !== true) return;
      sawWritablePrimary = true;
    } catch (error) {
      if (!retryable(error)) throw error;
    }
    if (Date.now() > deadline) {
      // A lost reply is not proof the member is still primary.
      throw coded(sawWritablePrimary ? "StillPrimary" : "StepDownUnconfirmed");
    }
    await sleep(50);
  }
}

async function freezeFor(client, seconds) {
  await client.db("admin").command({ replSetFreeze: seconds, maxTimeMS: 2_000 });
}

async function restoreWrites(client) {
  try {
    await client.db("admin").command({ replSetFreeze: 0 });
  } catch (error) {
    if (classify(error).codeName !== "NotSecondary") throw error;
  }
  let state = null;
  try {
    state = await hello(client);
  } catch (error) {
    if (!retryable(error)) throw error;
  }
  if (state?.isWritablePrimary === true) return;
  try {
    await client.db("admin").command({ replSetStepUp: 1 });
  } catch (error) {
    const kind = classify(error);
    if (kind.codeName === "NotSecondary" || kind.transient) return;
    throw error;
  }
}

/**
 * hello can say primary while fsyncLock still blocks the write. A timeout is
 * not a writable member. A server answer such as Unauthorized is: the member
 * took the command.
 */
function writeShowsWritable(result) {
  if (result.ok) return true;
  if (result.codeName === "MaxTimeMSExpired") return false;
  if (transientName(result.codeName)) return false;
  if (refusedByStepDown(result.codeName)) return false;
  return true;
}

async function memberWritable(client) {
  const deadline = Date.now() + 5_000;
  for (;;) {
    let state = null;
    try {
      state = await hello(client);
    } catch (error) {
      if (!retryable(error)) throw error;
    }
    if (state?.isWritablePrimary === true) {
      const write = await oneWrite(client);
      if (writeShowsWritable(write)) return true;
      // A lock that never answers is not a step-up race. Do not keep waiting.
      if (write.codeName === "MaxTimeMSExpired" || transientName(write.codeName)) return false;
    }
    if (Date.now() > deadline) return false;
    await sleep(100);
  }
}

function codeAfterRelease(code, writable) {
  if (writable) return code;
  return code === 0 ? 1 : code;
}

async function releaseFresh(uri, io) {
  const client = await connect(uri);
  try {
    await restoreWrites(client);
    if (await memberWritable(client)) {
      say(io, "step: release hold: ok");
      return true;
    }
    say(io, "step: release hold: not writable");
    return false;
  } catch (error) {
    say(io, `step: release hold: error (${classify(error).codeName})`);
    return false;
  } finally {
    await client.close().catch(() => {});
  }
}

async function finish(uri, held, result, io, signal) {
  if (result.signal) {
    say(
      io,
      `step: ${signal?.name || "signal"}: the hold will lapse and writes will return`,
    );
    return { code: result.code, held };
  }
  if (result.release && held) {
    const writable = await releaseFresh(uri, io);
    return { code: codeAfterRelease(result.code, writable), held: false };
  }
  return { code: result.code, held };
}

/** Delete an id that is not there. It changes nothing. No retry: abort must already have seen a primary. */
async function oneWrite(client) {
  try {
    await client
      .db(READ_DB)
      .collection("proof")
      .deleteOne({ _id: new ObjectId() }, { maxTimeMS: 3_000 });
    return { ok: true, codeName: "ok" };
  } catch (error) {
    return { ok: false, codeName: classify(error).codeName };
  }
}

async function waitForPrimary(client, limitMs) {
  const started = Date.now();
  for (;;) {
    try {
      const state = await hello(client);
      if (state.isWritablePrimary === true) {
        return { ok: true, waitedMs: Date.now() - started };
      }
    } catch (error) {
      if (!retryable(error)) throw error;
    }
    if (Date.now() - started > limitMs) {
      return { ok: false, waitedMs: Date.now() - started };
    }
    await sleep(100);
  }
}

function processHex(value) {
  if (value && typeof value.toHexString === "function") return value.toHexString();
  if (typeof value === "string" && /^[a-f0-9]{24}$/i.test(value)) return value.toLowerCase();
  return "";
}

async function memberMark(client) {
  const status = await client.db("admin").command({ serverStatus: 1 });
  const state = await hello(client);
  const processId = processHex(state?.topologyVersion?.processId);
  if (typeof status.pid !== "number" || typeof status.uptime !== "number" || !processId) {
    throw coded("NoMemberMark");
  }
  return { pid: status.pid, uptime: status.uptime, processId };
}

/** A new mongod process, even one that kept the pid, dropped the freeze. */
export function restarted(before, after) {
  if (!before || !after) return false;
  if (typeof before.processId !== "string" || typeof after.processId !== "string") return false;
  if (typeof before.uptime !== "number" || typeof after.uptime !== "number") return false;
  if (after.processId !== before.processId) return true;
  return after.uptime + 1 < before.uptime;
}

async function sampleMark(client, io) {
  try {
    return await memberMark(client);
  } catch (error) {
    say(io, `step: member: error (${classify(error).codeName})`);
    return null;
  }
}

async function maintain(uri, conn, clock, mark, io, signal) {
  if (signal?.stopped) return signalStop(signal);
  if (clock.lapsed()) {
    say(io, "LAPSED: the hold was not renewed within its margin; writes can return");
    return { code: 2, release: true, signal: false };
  }
  let after = await sampleMark(conn.client, io);
  if (!after) {
    const fresh = await connect(uri, { selectMs: 2_000 }).catch((error) => {
      say(io, `step: member: error (${classify(error).codeName})`);
      return null;
    });
    if (fresh) {
      const previous = conn.client;
      conn.client = fresh;
      if (previous !== fresh) await previous.close().catch(() => {});
      after = await sampleMark(conn.client, io);
    }
  }
  if (after && restarted(mark, after)) {
    say(io, "RESTART: the member restarted and the freeze is lost");
    return { code: 2, release: false, signal: false };
  }
  if (signal?.stopped) return signalStop(signal);
  if (clock.lapsed()) {
    say(io, "LAPSED: the hold was not renewed within its margin; writes can return");
    return { code: 2, release: true, signal: false };
  }
  let state = null;
  try {
    state = await hello(conn.client, 2_000);
  } catch (error) {
    say(io, `step: hello: error (${classify(error).codeName})`);
  }
  if (clock.lapsed()) {
    say(io, "LAPSED: the hold was not renewed within its margin; writes can return");
    return { code: 2, release: true, signal: false };
  }
  if (state) {
    const lost = freezeLost(state);
    if (lost) {
      say(io, lost);
      return { code: 2, release: true, signal: false };
    }
  }
  if (!clock.due()) return null;
  try {
    await freezeFor(conn.client, clock.hold);
    clock.markRenewed();
    say(io, "step: hold renewed");
  } catch (error) {
    say(io, `step: hold renew: error (${classify(error).codeName})`);
    if (clock.lapsed()) {
      say(io, "LAPSED: the hold was not renewed within its margin; writes can return");
      return { code: 2, release: true, signal: false };
    }
  }
  return null;
}

async function proveWrite(client, uri, conn, clock, mark, io, signal) {
  const deadline = Date.now() + PROBE_MS;
  let last = { ok: false, codeName: "Error" };
  while (Date.now() < deadline) {
    const lost = await maintain(uri, conn, clock, mark, io, signal);
    if (lost) return { stopped: lost };
    last = await oneWrite(client);
    if (last.ok || refusedByStepDown(last.codeName)) return last;
    if (!transientName(last.codeName)) return last;
    await sleep(200, signal);
  }
  return last;
}

async function userDatabaseNames(client) {
  const listed = await client.db("admin").command({
    listDatabases: 1,
    nameOnly: true,
    maxTimeMS: 3_000,
  });
  return (listed.databases ?? [])
    .map((db) => db.name)
    .filter((name) => typeof name === "string" && !SKIP_DB.has(name));
}

async function readCollections(client, names, renew) {
  let collections = 0;
  let documents = 0;
  for (const name of names) {
    if (renew) {
      const stopped = await renew();
      if (stopped) return { stopped };
    }
    const cols = await client.db(name).listCollections({}, { nameOnly: true }).toArray();
    for (const col of cols) {
      if (typeof col.name !== "string" || col.name.startsWith("system.")) continue;
      if (renew) {
        const stopped = await renew();
        if (stopped) return { stopped };
      }
      collections += 1;
      const doc = await client
        .db(name)
        .collection(col.name)
        .findOne({}, { maxTimeMS: 3_000 });
      if (doc) documents += 1;
    }
  }
  return { collections, documents };
}

async function proveRead(uri, setName, conn, clock, mark, io, signal) {
  const lost = await maintain(uri, conn, clock, mark, io, signal);
  if (lost) return { stopped: lost };
  let api = null;
  try {
    api = await connectApi(uri, setName);
    const renew = () => maintain(uri, conn, clock, mark, io, signal);
    const names = await userDatabaseNames(conn.client);
    const direct = await readCollections(conn.client, names, renew);
    if (direct.stopped) return { stopped: direct.stopped, api };
    const viaApi = await readCollections(api, names, renew);
    if (viaApi.stopped) return { stopped: viaApi.stopped, api };
    if (
      direct.collections !== viaApi.collections ||
      direct.documents !== viaApi.documents
    ) {
      return {
        ok: false,
        empty: false,
        codeName: "ReadMismatch",
        collections: 0,
        documents: 0,
        api,
      };
    }
    if (viaApi.collections === 0) {
      return {
        ok: false,
        empty: true,
        codeName: "NoCollections",
        collections: viaApi.collections,
        documents: viaApi.documents,
        api,
      };
    }
    return {
      ok: true,
      empty: false,
      codeName: "ok",
      collections: viaApi.collections,
      documents: viaApi.documents,
      api,
    };
  } catch (error) {
    return {
      ok: false,
      empty: false,
      codeName: classify(error).codeName,
      collections: 0,
      documents: 0,
      api,
    };
  }
}

async function watch(uri, conn, clock, mark, io, signal) {
  while (!signal?.stopped) {
    const lost = await maintain(uri, conn, clock, mark, io, signal);
    if (lost) return lost;
    await sleep(200, signal);
  }
  return signalStop(signal);
}

async function runAbort(client, io) {
  await restoreWrites(client);
  const primary = await waitForPrimary(client, PRIMARY_WAIT_MS);
  if (!primary.ok) {
    say(io, "step: release hold: not writable");
    say(io, "step: primary: not ready");
    return 1;
  }
  say(io, `step: primary: ready in ${primary.waitedMs} ms`);
  const write = await oneWrite(client);
  if (!write.ok) {
    say(io, `step: prove write: error (${write.codeName})`);
    if (writeShowsWritable(write)) {
      say(io, "step: release hold: ok");
    } else {
      say(io, "step: release hold: not writable");
    }
    return 1;
  }
  say(io, "step: prove write: ok");
  say(io, "step: release hold: ok");
  say(io, "step: writes restored");
  return 0;
}

function runDry(io) {
  for (const line of DRY_LINES) say(io, line);
  return 0;
}

async function runFreeze(uri, hold, io, signal) {
  if (signal?.stopped) {
    say(io, `step: ${signal.name}: stopped before the hold; writes stay available`);
    return signalExit(signal);
  }
  const conn = { client: await connect(uri) };
  const clock = holdClock(hold);
  let held = false;
  let stepped = false;
  try {
    const auth = userCanFreeze(
      await conn.client.db("admin").command({ connectionStatus: 1, showPrivileges: true }),
    );
    if (!auth.ok) {
      say(io, `step: auth: the URI user cannot run the freeze (${auth.missing.join(", ")})`);
      return 1;
    }
    say(io, "step: auth: ok");
    const state = await hello(conn.client);
    const counts = memberCounts(state);
    if (!counts.one) {
      say(io, refusedMembers(counts));
      return 1;
    }
    say(io, "step: members: 1");
    const setName = typeof state.setName === "string" ? state.setName : "";
    if (!setName) throw coded("NoSetName");
    // The command can land after its reply is lost. Any later exit releases.
    stepped = true;
    await stepDown(conn.client, hold);
    say(io, "step: step-down: ok");
    try {
      await freezeFor(conn.client, hold);
    } catch (error) {
      const kind = classify(error);
      if (!kind.transient) {
        say(io, `step: hold: error (${kind.codeName})`);
        return codeAfterRelease(1, await releaseFresh(uri, io));
      }
      await conn.client.close().catch(() => {});
      conn.client = await connect(uri);
      await freezeFor(conn.client, hold);
    }
    held = true;
    clock.markRenewed();
    say(
      io,
      `step: hold: ok (${hold}s, renew every ${clock.renewMs / 1000}s, margin ${clock.marginMs / 1000}s)`,
    );
    const mark = await memberMark(conn.client);
    const proof = await connect(uri);
    let write;
    try {
      write = await proveWrite(proof, uri, conn, clock, mark, io, signal);
    } finally {
      await proof.close().catch(() => {});
    }
    if (write.stopped) {
      const done = await finish(uri, held, write.stopped, io, signal);
      held = done.held;
      return done.code;
    }
    if (!write.ok && refusedByStepDown(write.codeName)) {
      say(io, `step: prove write: refused (${write.codeName})`);
    } else {
      const word = write.ok ? "ok" : `error (${write.codeName ?? "Error"})`;
      say(io, `step: prove write: ${word}`);
      held = false;
      return codeAfterRelease(1, await releaseFresh(uri, io));
    }
    const read = await proveRead(uri, setName, conn, clock, mark, io, signal);
    let closing = null;
    const closeRead = () => {
      if (!read.api) return closing ?? Promise.resolve();
      const client = read.api;
      read.api = null;
      closing = client.close().catch(() => {});
      return closing;
    };
    try {
      if (read.stopped) {
        const done = await finish(uri, held, read.stopped, io, signal);
        held = done.held;
        return done.code;
      }
      if (!read.ok) {
        say(
          io,
          read.empty
            ? "step: prove read: no collections"
            : `step: prove read: error (${read.codeName})`,
        );
        held = false;
        return codeAfterRelease(1, await releaseFresh(uri, io));
      }
      const kept = await maintain(uri, conn, clock, mark, io, signal);
      if (kept) {
        const done = await finish(uri, held, kept, io, signal);
        held = done.held;
        return done.code;
      }
      say(
        io,
        `step: prove read: ok (collections: ${read.collections}, documents: ${read.documents})`,
      );
      say(io, "step: frozen");
      // The replica-set client's close waits out its server selection. That
      // wait must not sit inside the lease the frozen line has to be true for.
      const pendingClose = closeRead();
      const watched = await watch(uri, conn, clock, mark, io, signal);
      await pendingClose;
      const done = await finish(uri, held, watched, io, signal);
      held = done.held;
      return done.code;
    } finally {
      await closeRead();
    }
  } catch (error) {
    if (held || stepped) {
      held = false;
      stepped = false;
      try {
        await releaseFresh(uri, io);
      } catch (releaseError) {
        say(io, `step: release hold: error (${classify(releaseError).codeName})`);
      }
    }
    throw error;
  } finally {
    await conn.client.close().catch(() => {});
  }
}

function refusedMembers(counts) {
  return `step: refused: the replica set has ${counts.hosts} electable member(s), ${counts.passives} passive(s) and ${counts.arbiters} arbiter(s); this runner holds only a one-member set`;
}

async function guarded(uri, io, run) {
  const client = await connect(uri);
  try {
    const auth = userCanFreeze(
      await client.db("admin").command({ connectionStatus: 1, showPrivileges: true }),
    );
    if (!auth.ok) {
      say(io, `step: auth: the URI user cannot run the freeze (${auth.missing.join(", ")})`);
      return 1;
    }
    const state = await hello(client);
    const counts = memberCounts(state);
    if (!counts.one) {
      say(io, refusedMembers(counts));
      return 1;
    }
    return await run(client);
  } finally {
    await client.close().catch(() => {});
  }
}

export async function main(argv, env, io, signal = { stopped: false }) {
  const args = parseArgs(argv);
  const uri = readUri(env, argv);
  const hold = holdSeconds(env);
  if (args.dry) return runDry(io);
  if (!confirmMatches(uri, args.confirm)) throw coded("ConfirmTarget");
  if (signal.stopped) {
    say(io, `step: ${signal.name}: stopped before the hold; writes stay available`);
    return signalExit(signal);
  }
  if (args.abort) return guarded(uri, io, (client) => runAbort(client, io));
  return runFreeze(uri, hold, io, signal);
}

const here = fileURLToPath(import.meta.url);

function sameInvokedFile(invoked, modulePath) {
  try {
    return realpathSync(invoked) === realpathSync(modulePath);
  } catch {
    return false;
  }
}

if (process.argv[1] && sameInvokedFile(process.argv[1], here)) {
  const signal = { stopped: false, name: "" };
  const stop = (name) => {
    signal.stopped = true;
    signal.name = name;
  };
  process.on("SIGHUP", () => stop("SIGHUP"));
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
  main(process.argv.slice(2), process.env, {
    stdout: process.stdout,
    stderr: process.stderr,
  }, signal)
    .then((code) => {
      process.exit(code);
    })
    .catch((error) => {
      const codeName = classify(error).codeName;
      if (codeName === "ConfirmTarget") {
        process.stderr.write(
          "freeze-runner: --confirm-target must match the URI host\n",
        );
      }
      process.stderr.write(`freeze-runner: failed: ${codeName}\n`);
      process.exit(1);
    });
}
