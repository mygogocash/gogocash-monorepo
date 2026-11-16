/**
 * freeze-runner: the MongoDB step of the freeze (#6427).
 *
 * A step-down stops every write, root included (S0.12). On one member that
 * step-down ends when its seconds run out, because the member elects itself.
 * replSetFreeze keeps it from seeking election, and this process renews the
 * freeze until it is stopped. The freeze lives in the mongod process, so a
 * new pid means the hold is gone: the run says so and exits. It does not
 * freeze the new process.
 *
 * Stop this process before --abort. A renewal after abort puts the hold back.
 *
 * The URI is FREEZE_MONGO_URI, or the file FREEZE_MONGO_URI_FILE names.
 * It is never a command-line argument, and it is never printed. Output is
 * counts, states and error codes.
 *
 * The proof write and the full read use freeze_probe, with
 * directConnection and readPreference secondaryPreferred, which is how the
 * copy connects. The read exhausts that database's collections and keeps
 * nothing.
 *
 * FREEZE_HOLD_SECONDS (default 60, max 3600) is how long each freeze lasts.
 * The process renews it before it ends.
 *
 *   node scripts/migration/freeze-runner.mjs
 *   node scripts/migration/freeze-runner.mjs --abort
 *   node scripts/migration/freeze-runner.mjs --dry-run
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const { MongoClient } = createRequire(
  path.join(REPO_ROOT, "apps/api/package.json"),
)("mongodb");

const READ_DB = "freeze_probe";
const DEFAULT_HOLD_SECONDS = 60;
const MAX_HOLD_SECONDS = 3600;
const PROBE_MS = 8_000;
const PRIMARY_WAIT_MS = 60_000;

/** Refusal codes from the read-only drill. A selection error is not one. */
const REFUSALS = new Set([
  "Unauthorized",
  "NotWritablePrimary",
  "NotPrimaryNoSecondaryOk",
  "NotPrimaryOrSecondary",
  "PrimarySteppedDown",
  "InterruptedDueToReplStateChange",
  "NoSuchTransaction",
]);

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

function nestedRefusal(error) {
  let current = error;
  for (let depth = 0; current && depth < 4; depth += 1) {
    const codeName = typeof current.codeName === "string" ? current.codeName : "";
    if (REFUSALS.has(codeName)) return codeName;
    if (current.code === 10107) return "NotWritablePrimary";
    current = current.cause;
  }
  return null;
}

function classify(error) {
  // A refused write can be wrapped in a selection error. The server's code is
  // on the cause. Take that, and do not read the message.
  const refused = nestedRefusal(error);
  if (refused) return { codeName: refused, refusal: true, transient: false };
  const name = typeof error?.name === "string" ? error.name : "Error";
  const transient =
    name === "MongoServerSelectionError" ||
    name === "MongoNetworkError" ||
    name === "MongoPoolClearedError" ||
    name === "MongoNotConnectedError";
  if (transient) return { codeName: name, refusal: false, transient: true };
  const codeName = /^[A-Za-z0-9]+$/.test(name) ? name : "Error";
  return { codeName, refusal: false, transient: false };
}

function say(io, line) {
  io.stdout.write(`${line}\n`);
}

async function sleep(ms, signal) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (signal?.stopped) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * The URI from the environment or from a file. A command-line value is refused.
 * The returned string is for the driver only.
 */
export function readUri(env, argv) {
  if (
    argv.some((arg) => /mongodb(?:\+srv)?:\/\//i.test(String(arg)))
  ) {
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

export function holdSeconds(env) {
  const raw = env.FREEZE_HOLD_SECONDS;
  if (raw === undefined || raw === "") return DEFAULT_HOLD_SECONDS;
  if (!/^[1-9][0-9]*$/.test(String(raw))) throw coded("BadHold");
  const seconds = Number(raw);
  if (seconds > MAX_HOLD_SECONDS) throw coded("BadHold");
  return seconds;
}

async function connect(uri, readPreference) {
  const client = new MongoClient(uri, {
    directConnection: true,
    serverSelectionTimeoutMS: 5_000,
    socketTimeoutMS: 20_000,
    ...(readPreference ? { readPreference } : {}),
  });
  await client.connect();
  return client;
}

async function hello(client) {
  return client.db("admin").command({ hello: 1 });
}

async function stepDown(client) {
  try {
    await client.db("admin").command({
      replSetStepDown: 1,
      secondaryCatchUpPeriodSecs: 0,
      force: true,
    });
  } catch (error) {
    if (!classify(error).transient && !classify(error).refusal) throw error;
  }
  const deadline = Date.now() + 5_000;
  for (;;) {
    try {
      const state = await hello(client);
      if (state.isWritablePrimary !== true) return;
    } catch (error) {
      if (!classify(error).transient) throw error;
    }
    if (Date.now() > deadline) throw coded("StillPrimary");
    await sleep(50);
  }
}

async function freezeFor(client, seconds) {
  await client.db("admin").command({ replSetFreeze: seconds });
}

async function releaseHold(client) {
  try {
    await client.db("admin").command({ replSetFreeze: 0 });
  } catch (error) {
    if (classify(error).codeName !== "NotSecondary") throw error;
  }
}

async function releaseAndSay(client, io) {
  try {
    await releaseHold(client);
    say(io, "step: release hold: ok");
  } catch (error) {
    say(io, `step: release hold: error (${classify(error).codeName})`);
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
      if (!classify(error).transient) throw error;
    }
    if (Date.now() - started > limitMs) {
      return { ok: false, waitedMs: Date.now() - started };
    }
    await sleep(100);
  }
}

/** One insert. No retry: abort must already have seen a primary. */
async function oneWrite(client) {
  try {
    await client
      .db(READ_DB)
      .collection("proof")
      .insertOne({ probe: 1 }, { maxTimeMS: 3_000 });
    return { ok: true, codeName: "ok" };
  } catch (error) {
    return { ok: false, codeName: classify(error).codeName };
  }
}

async function proveWrite(client) {
  const deadline = Date.now() + PROBE_MS;
  let last = { ok: false, codeName: "Error" };
  while (Date.now() < deadline) {
    last = await oneWrite(client);
    if (last.ok || REFUSALS.has(last.codeName)) return last;
    await sleep(200);
  }
  return last;
}

async function readDatabase(client) {
  const db = client.db(READ_DB);
  const listed = await db.listCollections({}, { nameOnly: true }).toArray();
  const names = listed
    .map((col) => col.name)
    .filter((name) => typeof name === "string" && !name.startsWith("system."));
  let documents = 0;
  for (const name of names) {
    const cursor = db.collection(name).find(
      {},
      { readPreference: "secondaryPreferred" },
    );
    for await (const doc of cursor) {
      if (doc) documents += 1;
    }
  }
  return { collections: names.length, documents };
}

async function proveRead(client) {
  const deadline = Date.now() + PROBE_MS;
  let lastCode = "Error";
  while (Date.now() < deadline) {
    try {
      const read = await readDatabase(client);
      return { ok: true, codeName: "ok", ...read };
    } catch (error) {
      const kind = classify(error);
      lastCode = kind.codeName;
      if (kind.refusal) {
        return {
          ok: false,
          codeName: kind.codeName,
          collections: 0,
          documents: 0,
        };
      }
    }
    await sleep(200);
  }
  return { ok: false, codeName: lastCode, collections: 0, documents: 0 };
}

async function memberMark(client) {
  const status = await client.db("admin").command({ serverStatus: 1 });
  if (typeof status.pid !== "number" || typeof status.uptime !== "number") {
    throw coded("NoMemberMark");
  }
  return { pid: status.pid, uptime: status.uptime };
}

/** A new process, or an uptime that went backwards, dropped the freeze. */
export function restarted(before, after) {
  if (!before || !after) return false;
  if (typeof after.pid !== "number" || typeof after.uptime !== "number") {
    return false;
  }
  return after.pid !== before.pid || after.uptime + 1 < before.uptime;
}

async function sampleMark(client) {
  try {
    return await memberMark(client);
  } catch {
    // A restart surfaces as a server error, not a clean disconnect.
    return null;
  }
}

async function releaseFresh(uri, io) {
  const client = await connect(uri);
  try {
    await releaseAndSay(client, io);
  } finally {
    await client.close().catch(() => {});
  }
}

async function runFreeze(uri, hold, io, signal) {
  if (signal?.stopped) return 130;
  const writer = await connect(uri);
  let write;
  let held = false;
  try {
    await stepDown(writer);
    say(io, "step: step-down: ok");
    await freezeFor(writer, hold);
    held = true;
    say(io, `step: hold: ok (${hold}s)`);
    // The refused write marks this client's server unknown. Later reads and
    // the renewal use a new connection.
    write = await proveWrite(writer);
  } catch (error) {
    if (held) await releaseFresh(uri, io);
    throw error;
  } finally {
    await writer.close().catch(() => {});
  }
  if (!write || write.ok || !REFUSALS.has(write.codeName)) {
    const word = write?.ok ? "ok" : `error (${write?.codeName ?? "Error"})`;
    say(io, `step: prove write: ${word}`);
    await releaseFresh(uri, io);
    return 1;
  }
  say(io, `step: prove write: refused (${write.codeName})`);

  const reader = await connect(uri, "secondaryPreferred");
  let read;
  try {
    read = await proveRead(reader);
  } finally {
    await reader.close().catch(() => {});
  }
  if (!read.ok) {
    say(io, `step: prove read: error (${read.codeName})`);
    await releaseFresh(uri, io);
    return 1;
  }
  say(
    io,
    `step: prove read: ok (collections: ${read.collections}, documents: ${read.documents})`,
  );

  const watcher = await connect(uri);
  try {
    const mark = await memberMark(watcher);
    say(io, "step: frozen");
    return await watch(uri, watcher, hold, mark, io, signal);
  } finally {
    await watcher.close().catch(() => {});
  }
}

async function watch(uri, client, hold, mark, io, signal) {
  const renewMs = Math.min(2_000, Math.max(200, Math.floor((hold * 1000) / 3)));
  let nextRenew = Date.now() + renewMs;
  let current = client;
  let missed = 0;
  try {
    while (!signal?.stopped) {
      await sleep(200, signal);
      if (signal?.stopped) break;
      let after = await sampleMark(current);
      if (!after) {
        // The old connection can be stuck after a restart. A new one sees the pid.
        const fresh = await connect(uri).catch(() => null);
        if (fresh) {
          after = await sampleMark(fresh);
          await current.close().catch(() => {});
          current = fresh;
        }
      }
      if (!after) {
        missed += 1;
        if (missed >= 4) {
          say(io, "RESTART: the member restarted and the freeze is lost");
          return 2;
        }
        continue;
      }
      missed = 0;
      if (restarted(mark, after)) {
        say(io, "RESTART: the member restarted and the freeze is lost");
        return 2;
      }
      let state;
      try {
        state = await hello(current);
      } catch {
        continue;
      }
      if (state.isWritablePrimary === true) {
        say(io, "NOT FROZEN: the member is primary");
        return 2;
      }
      if (Date.now() >= nextRenew) {
        try {
          await freezeFor(current, hold);
          say(io, "step: hold renewed");
          nextRenew = Date.now() + renewMs;
        } catch {
          continue;
        }
      }
    }
    say(io, "step: watch stopped; the hold stays until it expires or abort runs");
    return 130;
  } finally {
    if (current !== client) await current.close().catch(() => {});
  }
}

async function runAbort(client, io) {
  await releaseHold(client);
  say(io, "step: release hold: ok");
  const primary = await waitForPrimary(client, PRIMARY_WAIT_MS);
  if (!primary.ok) {
    say(io, "step: primary: not ready");
    return 1;
  }
  say(io, `step: primary: ready in ${primary.waitedMs} ms`);
  const write = await oneWrite(client);
  if (!write.ok) {
    say(io, `step: prove write: error (${write.codeName})`);
    return 1;
  }
  say(io, "step: prove write: ok");
  say(io, "step: writes restored");
  return 0;
}

function runDry(io) {
  for (const line of DRY_LINES) say(io, line);
  return 0;
}

export async function main(argv, env, io, signal = { stopped: false }) {
  const unknown = argv.filter((arg) => arg !== "--dry-run" && arg !== "--abort");
  if (unknown.length > 0) throw coded("UnknownArgument");
  // Present and well formed. Dry-run stops here and opens no connection.
  const uri = readUri(env, argv);
  const hold = holdSeconds(env);
  if (argv.includes("--dry-run")) return runDry(io);
  if (signal.stopped) return 130;
  if (argv.includes("--abort")) {
    const client = await connect(uri);
    try {
      return await runAbort(client, io);
    } finally {
      await client.close().catch(() => {});
    }
  }
  return runFreeze(uri, hold, io, signal);
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(here)) {
  const signal = { stopped: false };
  const stop = () => {
    signal.stopped = true;
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  main(process.argv.slice(2), process.env, {
    stdout: process.stdout,
    stderr: process.stderr,
  }, signal)
    .then((code) => {
      process.exit(code);
    })
    .catch((error) => {
      process.stderr.write(`freeze-runner: failed: ${classify(error).codeName}\n`);
      process.exit(1);
    });
}
