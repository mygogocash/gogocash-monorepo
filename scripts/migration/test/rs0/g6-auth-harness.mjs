/**
 * An auth-enabled, throwaway single-node replica set for the G6 rs0 suite
 * (#3015, plan §2.1 G6).
 *
 * WHY. The G6 evidence is a negative write probe per principal that expects
 * MongoDB code 13 (Unauthorized). The repository's other local replica sets
 * (docker-compose.e2e.yml, the ops-run rs0 tier) run mongod without --auth, so
 * every write succeeds there and code 13 can never be observed. This harness
 * starts its own mongod with --auth and a keyFile, so it is gated on a mongod
 * binary (G6_MONGOD_BIN), not on a URI: the throwaway administrator password
 * exists only in this process's memory.
 *
 * WHAT IT DOES. A temporary directory under the OS temp dir holds the data
 * files, the log and a random keyFile (mode 0600). mongod listens on a free
 * loopback port only. Over the localhost exception it initiates the one-member
 * replica set rs0, waits for a writable primary, then creates the break-glass
 * administrator `g6_breakglass` (role root) with a random password, which closes
 * the localhost exception. Every later connection authenticates with SCRAM.
 *
 * WHAT IT NEVER DOES. It never prints a password, the keyFile or its contents, a
 * connection string, or mongod's own output; failures report an exit code or a
 * timeout only. stop() shuts mongod down and removes the directory; an
 * interrupted run (SIGINT, or the process exiting first) kills mongod and
 * removes the directory too.
 *
 * Runbook: docs/migration/g6-identities.md. Run with
 *   G6_MONGOD_BIN=<path to mongod 8.0.28> G6_REQUIRE_MONGO=1 npm run test:g6-rs0
 * Without G6_MONGOD_BIN the suite skips; with G6_REQUIRE_MONGO=1 a missing
 * binary is a failure, so a run that must prove code 13 cannot pass by skipping.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants, rmSync } from "node:fs";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { MongoClient } from "mongodb";

import { roleCommands } from "../../lib/g6-roles.mjs";

const MONGOD_BIN = process.env.G6_MONGOD_BIN;
const REQUIRED = process.env.G6_REQUIRE_MONGO === "1";

const LOOPBACK = "127.0.0.1";
const REPLICA_SET = "rs0";
const BREAKGLASS = "g6_breakglass";
const APP_NAME = "g6-rs0-harness";
const BOOT_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 20_000;

/**
 * Registers `body` as a G6 rs0 test: skipped without G6_MONGOD_BIN, unless
 * G6_REQUIRE_MONGO=1, in which case a missing binary fails the run.
 */
export function g6Rs0Test(name, body) {
  if (MONGOD_BIN) {
    test(name, { timeout: 180_000 }, body);
  } else if (REQUIRED) {
    test(name, () => {
      assert.fail("G6_REQUIRE_MONGO=1 but G6_MONGOD_BIN is not set.");
    });
  } else {
    test(name, { skip: "G6_MONGOD_BIN is not set" }, () => {});
  }
}

/** A free TCP port on the loopback interface, released before mongod binds it. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, LOOPBACK, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const randomSecret = (bytes) => randomBytes(bytes).toString("base64url");

/**
 * Starts mongod with --auth and a keyFile on a free loopback port, initiates
 * rs0 and creates the break-glass root user. Returns the port, a root client
 * (`admin`), helpers to connect and to create one user per role, `leaks(text)`
 * to assert no generated secret reached an output, and `stop()`.
 */
export async function startAuthRs0({ mongodBin }) {
  try {
    await access(mongodBin, constants.X_OK);
  } catch {
    throw new Error("G6_MONGOD_BIN does not name an executable mongod binary");
  }

  const dir = await mkdtemp(join(tmpdir(), "g6-rs0-"));
  const secrets = new Set();
  const clients = new Set();
  let child;
  let exited;
  let spawnFailed = false;
  let stopped = false;

  const running = () =>
    child !== undefined && !spawnFailed && child.exitCode === null && child.signalCode === null;
  // Synchronous last resort for an interrupted run: the async stop() cannot
  // finish once the process is exiting.
  const cleanupNow = () => {
    if (running()) child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  };
  const onSigint = () => {
    cleanupNow();
    process.off("exit", cleanupNow);
    // Re-raise so the default SIGINT behaviour (terminate) still applies.
    process.kill(process.pid, "SIGINT");
  };
  process.once("SIGINT", onSigint);
  process.on("exit", cleanupNow);

  const clientOptions = (auth) => ({
    directConnection: true,
    serverSelectionTimeoutMS: 10_000,
    appName: APP_NAME,
    ...(auth ? { auth, authSource: "admin" } : {}),
  });
  let port;
  const address = () => `mongodb://${LOOPBACK}:${port}/`;
  const track = async (client) => {
    clients.add(client);
    await client.connect();
    return client;
  };

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    process.off("SIGINT", onSigint);
    process.off("exit", cleanupNow);
    for (const client of clients) await client.close(true).catch(() => {});
    clients.clear();
    if (running()) {
      child.kill("SIGTERM");
      const escalate = setTimeout(() => {
        if (running()) child.kill("SIGKILL");
      }, STOP_TIMEOUT_MS);
      await exited;
      clearTimeout(escalate);
    }
    await rm(dir, { recursive: true, force: true });
    secrets.clear();
  };

  try {
    // mongod accepts only the standard base64 alphabet in a keyFile; the
    // base64url "-" and "_" make it exit with UnsupportedFormat.
    const key = randomBytes(48).toString("base64");
    secrets.add(key);
    const keyFile = join(dir, "keyfile");
    await writeFile(keyFile, key, { mode: 0o600 });

    port = await freePort();
    child = spawn(
      mongodBin,
      [
        "--replSet",
        REPLICA_SET,
        "--bind_ip",
        LOOPBACK,
        "--port",
        String(port),
        "--dbpath",
        dir,
        "--keyFile",
        keyFile,
        "--auth",
        "--logpath",
        join(dir, "mongod.log"),
      ],
      // mongod's own output is never forwarded: on a keyFile error its log
      // quotes the key, and the log file is removed with the directory.
      { stdio: "ignore" },
    );
    // A failed spawn emits "error" and may never emit "exit".
    exited = new Promise((resolve) => {
      child.once("exit", resolve);
      child.once("error", () => {
        spawnFailed = true;
        resolve();
      });
    });

    const boot = new MongoClient(address(), { ...clientOptions(), serverSelectionTimeoutMS: 2_000 });
    try {
      const deadline = Date.now() + BOOT_TIMEOUT_MS;
      const hello = async () => {
        for (;;) {
          if (!running()) {
            throw new Error(`mongod stopped before it was ready (exit ${child.exitCode ?? child.signalCode ?? "spawn error"})`);
          }
          if (Date.now() > deadline) throw new Error("mongod did not become ready in time");
          try {
            return await boot.db("admin").command({ hello: 1 });
          } catch {
            await sleep(250);
          }
        }
      };

      await hello();
      // The localhost exception allows the initiate and the first user only.
      await boot.db("admin").command({
        replSetInitiate: { _id: REPLICA_SET, members: [{ _id: 0, host: `${LOOPBACK}:${port}` }] },
      });
      while (!(await hello()).isWritablePrimary) await sleep(250);

      const password = randomSecret(24);
      secrets.add(password);
      await boot.db("admin").command({
        createUser: BREAKGLASS,
        pwd: password,
        roles: [{ role: "root", db: "admin" }],
      });
      await boot.close(true);

      const connectAs = async (user, userPassword) => {
        secrets.add(userPassword);
        return track(new MongoClient(address(), clientOptions({ username: user, password: userPassword })));
      };
      const admin = await connectAs(BREAKGLASS, password);

      return {
        port,
        admin,
        connectAs,
        /** A client with no credentials, for the negative controls. */
        connectAnonymous: () => track(new MongoClient(address(), clientOptions())),
        /**
         * Creates a user holding `roleName` (defined in admin unless `roleDb`
         * says otherwise) with a random user suffix and password, and returns
         * its name and an authenticated client. The password stays here.
         */
        async createRoleUser(roleName, roleDb = "admin") {
          const user = `g6u_${roleName}_${randomBytes(3).toString("hex")}`;
          const userPassword = randomSecret(24);
          secrets.add(userPassword);
          await admin.db("admin").command({
            createUser: user,
            pwd: userPassword,
            roles: [{ role: roleName, db: roleDb }],
          });
          return { user, client: await connectAs(user, userPassword) };
        },
        /** Whether `text` contains the keyFile contents or any generated password. */
        leaks: (text) => [...secrets].some((secret) => text.includes(secret)),
        stop,
      };
    } finally {
      await boot.close(true).catch(() => {});
    }
  } catch (error) {
    await stop();
    throw error;
  }
}

/**
 * Applies a `g6-roles/v1` plan the way the generated mongosh script does:
 * reads the roles defined in admin, then sends the generator's createRole or
 * updateRole document for each plan role. Returns `{ role, outcome }` per role,
 * outcome "created" or "updated".
 */
export async function applyRolePlan(admin, plan) {
  const adminDb = admin.db("admin");
  const { roles } = await adminDb.command({ rolesInfo: 1 });
  const existing = new Set(roles.map(({ role }) => role));
  const applied = [];
  for (const command of roleCommands(plan, existing)) {
    await adminDb.command(command);
    applied.push(
      "createRole" in command
        ? { role: command.createRole, outcome: "created" }
        : { role: command.updateRole, outcome: "updated" },
    );
  }
  return applied;
}
