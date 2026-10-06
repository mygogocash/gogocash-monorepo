/**
 * A disposable single-node replica set for the bridge's real-engine tests
 * (#3020 S3, #3018, #3020 S5), with no node:test hooks, so the soak CLI can
 * open one too. test/rs0/harness.ts shares one per suite file.
 *
 * - SYNC_BRIDGE_TEST_MONGOD names a mongod binary (8.0.28 locally:
 *   ~/Developer/gogocash-worktrees/mongodb/mongodb-macos-aarch64--8.0.28/bin/mongod).
 *   It is started as `mongod --replSet rs0 --dbpath <mkdtemp> --port
 *   <random> --bind_ip 127.0.0.1`, rs0 is initiated through the driver, and
 *   close() kills the process and removes the directory.
 * - Otherwise SYNC_BRIDGE_TEST_MONGO_URI names a loopback replica set (for
 *   example the e2e rs0). With SYNC_BRIDGE_TEST_MONGO_INITIATE=1 a set that
 *   reports NotYetInitialized is initiated first.
 *
 * Collections are created with changeStreamPreAndPostImages enabled unless a
 * caller asks otherwise. Documents are synthetic; nothing here prints a value.
 *
 * openAuthRs0() opens one with access control on, for the bridge_cdc privilege
 * test (#3020, #3015) and the reverse fence / Unauthorized (13) proofs
 * (#3018): the binary above started with --auth and a random keyFile, or
 * SYNC_BRIDGE_TEST_AUTH_MONGO_URI, a loopback mongod started with --replSet
 * rs0, --auth and a keyFile that holds no user yet. Over the localhost
 * exception it initiates rs0 when needed and creates a break-glass root user
 * with a random password; every later client authenticates with SCRAM.
 * AUTH_URI mode writes the break-glass password to a 0600 temp file after the
 * one-shot localhost exception: node:test isolates each file in its own
 * process, so an in-memory cache cannot reconnect later files. Each lease
 * still closes its own clients so the file can exit. MONGOD mode still
 * spawns a fresh mongod per call. Passwords and the keyFile stay in this
 * process and its temporary directory; nothing prints them, and mongod's
 * own output is never read.
 */

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MongoClient, MongoServerError, type Db, type Document, type MongoClientOptions } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";

export const MONGOD = process.env.SYNC_BRIDGE_TEST_MONGOD;
export const URI = process.env.SYNC_BRIDGE_TEST_MONGO_URI;
export const AUTH_URI = process.env.SYNC_BRIDGE_TEST_AUTH_MONGO_URI;
const INITIATE = process.env.SYNC_BRIDGE_TEST_MONGO_INITIATE === "1";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
/** NotYetInitialized. */
const NOT_YET_INITIALIZED = 94;

export interface Rs0 {
  readonly client: MongoClient;
  /** A fresh database for one test; dropped by close(). */
  database(prefix: string): Db;
  /** Creates `name`, with changeStreamPreAndPostImages unless `images` is false. */
  createCollection(db: Db, name: string, options?: { readonly images?: boolean }): Promise<void>;
  /** Sets preAndPostImages.expireAfterSeconds; the suite restores the original value. */
  setImageExpiry(value: number | "off"): Promise<void>;
  close(): Promise<void>;
}

interface Process {
  readonly child: ChildProcess;
  readonly dir: string;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address !== null && typeof address === "object") resolve(address.port);
        else reject(new Error("no port"));
      });
    });
  });
}

/**
 * Starts mongod as a fresh rs0 member. With `auth`, access control is on and
 * members authenticate with a random keyFile (mode 0600) in the temporary
 * directory.
 */
async function startMongod(binary: string, options: { readonly auth?: boolean } = {}): Promise<{ process: Process; uri: string; host: string }> {
  const dir = mkdtempSync(join(tmpdir(), "sync-bridge-rs0-"));
  const port = await freePort();
  const auth: string[] = [];
  if (options.auth === true) {
    // mongod accepts only the standard base64 alphabet in a keyFile.
    const keyFile = join(dir, "keyfile");
    writeFileSync(keyFile, randomBytes(48).toString("base64"), { mode: 0o600 });
    auth.push("--auth", "--keyFile", keyFile);
  }
  const child = spawn(
    binary,
    [
      "--replSet",
      "rs0",
      "--dbpath",
      dir,
      "--port",
      String(port),
      "--bind_ip",
      "127.0.0.1",
      "--logpath",
      join(dir, "mongod.log"),
      "--wiredTigerCacheSizeGB",
      "0.25",
      // On an idle set the postBatchResumeToken only moves past the last
      // event when the oplog advances; the no-op writer does that every 10 s
      // by default. 1 s keeps the PBRT-close test short.
      "--setParameter",
      "periodicNoopIntervalSecs=1",
      ...auth,
    ],
    { stdio: "ignore" },
  );
  // A crashed test run must not leave the server, or its keyFile, behind.
  process.once("exit", () => {
    child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });
  const host = `127.0.0.1:${port}`;
  return { process: { child, dir }, uri: `mongodb://${host}/?directConnection=true`, host };
}

async function stopMongod({ child, dir }: Process): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    await exited;
    clearTimeout(timer);
  }
  rmSync(dir, { recursive: true, force: true });
}

/** Waits for a writable primary, initiating rs0 first when asked. */
async function ensurePrimary(client: MongoClient, host: string, initiate: boolean): Promise<void> {
  const admin = client.db("admin");
  try {
    await admin.command({ replSetGetStatus: 1 });
  } catch (error) {
    if (!(error instanceof MongoServerError) || error.code !== NOT_YET_INITIALIZED || !initiate) throw error;
    await admin.command({ replSetInitiate: { _id: "rs0", members: [{ _id: 0, host }] } });
  }
  await awaitWritablePrimary(client);
}

/**
 * Awaitable hello: the server answers when its topology changes, so this
 * waits for the election without a client-side sleep. hello needs no
 * authentication, so it also runs over the localhost exception.
 */
async function awaitWritablePrimary(client: MongoClient): Promise<void> {
  const admin = client.db("admin");
  const deadline = Date.now() + 60_000;
  let topologyVersion: Document | undefined;
  while (Date.now() < deadline) {
    // promoteLongs off: topologyVersion.counter must go back as an int64.
    const hello = await admin.command(
      topologyVersion ? { hello: 1, topologyVersion, maxAwaitTimeMS: 1000 } : { hello: 1 },
      { promoteLongs: false },
    );
    if (hello.isWritablePrimary === true) return;
    topologyVersion = hello.topologyVersion as Document | undefined;
  }
  assert.fail("the replica set did not elect a primary in time");
}

function assertLoopback(uri: string): string {
  const client = new MongoClient(uri);
  const hosts = client.options.hosts;
  const first = hosts[0];
  assert.ok(first !== undefined && hosts.every((h) => h.socketPath === undefined && LOOPBACK.has(h.host ?? "")),
    "SYNC_BRIDGE_TEST_MONGO_URI must name loopback hosts only");
  return `${first.host}:${first.port}`;
}

/** Opens the replica set the environment names; throws when it names none. */
export async function openRs0(): Promise<Rs0> {
  if (!MONGOD && !URI) throw new Error("neither SYNC_BRIDGE_TEST_MONGOD nor SYNC_BRIDGE_TEST_MONGO_URI is set");
  let owned: Process | null = null;
  let uri: string;
  let host: string;
  if (MONGOD) {
    const started = await startMongod(MONGOD);
    owned = started.process;
    uri = started.uri;
    host = started.host;
  } else {
    uri = URI!;
    host = assertLoopback(uri);
  }
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 30_000 });
  try {
    await client.connect();
    await ensurePrimary(client, host, owned !== null || INITIATE);
  } catch (error) {
    await client.close();
    if (owned) await stopMongod(owned);
    throw error;
  }

  const admin = client.db("admin");
  const original = (await admin.command({ getClusterParameter: "changeStreamOptions" })) as Document;
  const originalExpiry: unknown = original.clusterParameters?.[0]?.preAndPostImages?.expireAfterSeconds ?? "off";
  let expiryChanged = false;
  const created = new Set<string>();
  let seq = 0;

  const setExpiry = (value: unknown) =>
    admin.command({ setClusterParameter: { changeStreamOptions: { preAndPostImages: { expireAfterSeconds: value } } } });

  return {
    client,
    database(prefix) {
      seq += 1;
      const name = `sb_${prefix}_${process.pid}_${seq}`;
      created.add(name);
      return client.db(name);
    },
    async createCollection(db, name, options = {}) {
      await db.createCollection(name, options.images === false ? {} : { changeStreamPreAndPostImages: { enabled: true } });
    },
    async setImageExpiry(value) {
      expiryChanged = true;
      await setExpiry(value);
    },
    async close() {
      try {
        for (const name of created) await client.db(name).dropDatabase();
        if (expiryChanged) await setExpiry(originalExpiry);
      } finally {
        await client.close();
        if (owned) await stopMongod(owned);
      }
    },
  };
}

/** Unauthorized. */
const UNAUTHORIZED = 13;
const BREAKGLASS = "sb_breakglass";

const randomPassword = (): string => randomBytes(24).toString("base64url");

export interface AuthRs0 {
  /** The break-glass root client: roles, users, data and server settings. */
  readonly admin: MongoClient;
  /** A fresh database name for one test file; close() drops the database. */
  databaseName(prefix: string): string;
  /**
   * Creates a user holding `role` (defined in admin) with a random name and
   * password, and returns a client authenticated as that user.
   */
  connectAsRole(role: string, options?: MongoClientOptions): Promise<MongoClient>;
  close(): Promise<void>;
}

/**
 * Refuses, before anything is written, a server without access control, where
 * every command passes and the role checks would prove nothing. On mongod
 * 8.0.28 the localhost exception lets a client without credentials run
 * hello, replSetInitiate and the first createUser, but not getCmdLineOpts, so
 * Unauthorized here means access control is on. The reply, which holds the
 * server's options, is never read.
 */
async function assertAccessControl(boot: MongoClient): Promise<void> {
  try {
    await boot.db("admin").command({ getCmdLineOpts: 1 });
  } catch (error) {
    if (error instanceof MongoServerError && error.code === UNAUTHORIZED) return;
    throw error;
  }
  assert.fail("the mongod does not enforce access control; start it with --auth and a keyFile");
}

/**
 * Break-glass bootstrap over the localhost exception: initiate rs0 when
 * needed, create the root user, return an authenticated admin client and
 * the password so AUTH_URI can reconnect after this lease closes.
 * `connect` / `connectAs` own client lifetime for the caller.
 */
async function bootstrapBreakglass(
  connect: (options: MongoClientOptions) => Promise<MongoClient>,
  connectAs: (username: string, password: string, options?: MongoClientOptions) => Promise<MongoClient>,
  host: string,
): Promise<{ readonly admin: MongoClient; readonly password: string }> {
  // The localhost exception: until the first user exists, a loopback
  // client needs no credentials; it initiates the set and creates that user.
  const boot = await connect({});
  await assertAccessControl(boot);
  const hello = await boot.db("admin").command({ hello: 1 });
  if (typeof hello.setName !== "string") {
    await boot.db("admin").command({ replSetInitiate: { _id: "rs0", members: [{ _id: 0, host }] } });
  }
  await awaitWritablePrimary(boot);
  const password = randomPassword();
  try {
    await boot.db("admin").command({ createUser: BREAKGLASS, pwd: password, roles: [{ role: "root", db: "admin" }] });
  } catch (error) {
    if (error instanceof MongoServerError && error.code === UNAUTHORIZED) {
      throw new Error("the auth-enabled mongod already holds a user, so the localhost exception is closed; start a fresh one");
    }
    throw error;
  }
  await boot.close();
  return { admin: await connectAs(BREAKGLASS, password), password };
}

/**
 * One lease on an auth-enabled rs0. close() drops databases this lease
 * created and closes every client it opened, including admin. AUTH_URI
 * reconnects with the cached break-glass password; MONGOD teardown also
 * stops that mongod.
 */
function authRs0Lease(
  admin: MongoClient,
  connectAs: (username: string, password: string, options?: MongoClientOptions) => Promise<MongoClient>,
  teardown: () => Promise<void>,
): AuthRs0 {
  const roleClients: MongoClient[] = [];
  const created = new Set<string>();
  let seq = 0;
  return {
    admin,
    databaseName(prefix) {
      seq += 1;
      const name = `sb_${prefix}_${process.pid}_${seq}`;
      created.add(name);
      return name;
    },
    async connectAsRole(role, options = {}) {
      const username = `sb_${role}_${randomBytes(3).toString("hex")}`;
      const password = randomPassword();
      await admin.db("admin").command({ createUser: username, pwd: password, roles: [{ role, db: "admin" }] });
      const client = await connectAs(username, password, options);
      roleClients.push(client);
      return client;
    },
    async close() {
      try {
        for (const name of created) await admin.db(name).dropDatabase();
      } finally {
        await Promise.allSettled(roleClients.map((client) => client.close()));
        await teardown();
      }
    },
  };
}

/** AUTH_URI break-glass password; the localhost exception allows only one createUser. */
let cachedUriPassword: string | null = null;

/** 0600 file so later node:test worker processes can reconnect after the first user exists. */
function authUriPasswordPath(uri: string): string {
  const key = createHash("sha256").update(uri).digest("hex").slice(0, 16);
  return join(tmpdir(), `sync-bridge-auth-rs0-${key}`);
}

function loadUriPassword(uri: string): string | null {
  if (cachedUriPassword !== null) return cachedUriPassword;
  try {
    const password = readFileSync(authUriPasswordPath(uri), "utf8");
    if (password.length === 0) return null;
    cachedUriPassword = password;
    return password;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function storeUriPassword(uri: string, password: string): void {
  cachedUriPassword = password;
  writeFileSync(authUriPasswordPath(uri), password, { mode: 0o600 });
}

function authClients(uri: string): {
  connect(options: MongoClientOptions): Promise<MongoClient>;
  connectAs(username: string, password: string, options?: MongoClientOptions): Promise<MongoClient>;
  closeAll(): Promise<void>;
} {
  const clients: MongoClient[] = [];
  const connect = async (options: MongoClientOptions): Promise<MongoClient> => {
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 30_000, ...options });
    clients.push(client);
    await client.connect();
    return client;
  };
  return {
    connect,
    connectAs: (username, password, options = {}) => connect({ ...options, auth: { username, password }, authSource: "admin" }),
    closeAll: async () => {
      await Promise.allSettled(clients.map((client) => client.close()));
    },
  };
}

/**
 * Opens the auth-enabled replica set the environment names: the
 * SYNC_BRIDGE_TEST_MONGOD binary started with --auth, else
 * SYNC_BRIDGE_TEST_AUTH_MONGO_URI. Throws when it names neither.
 * AUTH_URI caches the break-glass password; MONGOD is fresh per call.
 */
export async function openAuthRs0(): Promise<AuthRs0> {
  if (!MONGOD && !AUTH_URI) throw new Error("neither SYNC_BRIDGE_TEST_MONGOD nor SYNC_BRIDGE_TEST_AUTH_MONGO_URI is set");

  if (MONGOD) {
    const started = await startMongod(MONGOD, { auth: true });
    const pool = authClients(started.uri);
    try {
      const { admin } = await bootstrapBreakglass(pool.connect, pool.connectAs, started.host);
      return authRs0Lease(admin, pool.connectAs, async () => {
        await pool.closeAll();
        await stopMongod(started.process);
      });
    } catch (error) {
      await pool.closeAll();
      await stopMongod(started.process);
      throw error;
    }
  }

  const uri = AUTH_URI!;
  const host = assertLoopback(uri);
  // assert.ok, not assert.equal: a failed equal reports the actual value.
  assert.ok(new MongoClient(uri).options.credentials === undefined, "SYNC_BRIDGE_TEST_AUTH_MONGO_URI must carry no credentials");
  const pool = authClients(uri);
  try {
    const stored = loadUriPassword(uri);
    let admin: MongoClient;
    if (stored !== null) {
      admin = await pool.connectAs(BREAKGLASS, stored);
    } else {
      try {
        const bootstrapped = await bootstrapBreakglass(pool.connect, pool.connectAs, host);
        storeUriPassword(uri, bootstrapped.password);
        admin = bootstrapped.admin;
      } catch (error) {
        const closed =
          error instanceof Error && error.message.includes("localhost exception is closed");
        const raced = closed ? loadUriPassword(uri) : null;
        if (raced === null) throw error;
        admin = await pool.connectAs(BREAKGLASS, raced);
      }
    }
    return authRs0Lease(admin, pool.connectAs, pool.closeAll);
  } catch (error) {
    await pool.closeAll();
    throw error;
  }
}

/** The operationTime of a write: a stream opened at it sees that write (inclusive). */
export function operationTimeOf(reply: Document): OplogTs {
  const time = reply.operationTime as { t: number; i: number } | undefined;
  assert.ok(time, "the reply carries an operationTime");
  return { t: time.t, i: time.i };
}

let markerSeq = 0;

/** Inserts a marker document outside any session; returns its operationTime and _id. */
export async function marker(db: Db): Promise<{ at: OplogTs; id: string }> {
  markerSeq += 1;
  const id = `marker-${markerSeq}`;
  const reply = await db.command({ insert: "_markers", documents: [{ _id: id }] });
  return { at: operationTimeOf(reply), id };
}
