#!/usr/bin/env node
/**
 * Starts a throwaway PostgreSQL 18 on localhost, runs the suite against it,
 * and removes it (#6341).
 *
 * The server has TLS with a self-signed certificate and password sign-in
 * (SCRAM), like Neon, so the channel binding case means something. The
 * password is random, lives in a private temporary folder for the life of
 * the run, and is never printed. Nothing outside that folder is touched.
 *
 *   PG18_BIN   the folder with `initdb` and `postgres` of PostgreSQL 18.
 *              Default: Homebrew's `postgresql@18`.
 *
 * Usage: npm run test:local
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import pg from "pg";

const BIN = process.env.PG18_BIN ?? "/opt/homebrew/opt/postgresql@18/bin";
const USER = "spike";

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const quiet = { stdio: ["ignore", "ignore", "inherit"] };

async function main() {
  const version = execFileSync(path.join(BIN, "postgres"), ["--version"], {
    encoding: "utf8",
  }).trim();
  if (!/\) 18\./.test(version)) {
    throw new Error(`PG18_BIN holds "${version}", not PostgreSQL 18`);
  }

  const dir = mkdtempSync(path.join(os.tmpdir(), "neon-library-test-"));
  let server;
  let suite;
  // A child that cannot start must end the run through `finally`, not as an
  // uncaught error that skips the clean-up.
  const failed = (child, what) =>
    new Promise((_, reject) =>
      child.once("error", () => reject(new Error(`could not start ${what}`))),
    );
  const cleanUp = () => {
    for (const [child, signal] of [
      [suite, "SIGKILL"],
      // SIGQUIT is PostgreSQL's immediate shutdown: the postmaster takes its
      // backends down with it. A SIGKILL would leave them behind.
      [server, "SIGQUIT"],
    ]) {
      try {
        child?.kill(signal);
      } catch {
        // Already gone.
      }
    }
    try {
      // The server may still be writing for a moment after the signal.
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    } catch {
      // Nothing more can be done here; the folder is in the temp directory.
    }
  };
  /** Resolves when a child has ended, or after `ms`. */
  const ended = (child, ms) =>
    !child || child.exitCode !== null || child.signalCode !== null
      ? Promise.resolve()
      : new Promise((resolve) => {
          const timer = setTimeout(resolve, ms);
          child.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
        });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.once(signal, () => {
      cleanUp();
      process.exit(130);
    });
  }

  try {
    const password = randomBytes(18).toString("hex");
    const passwordFile = path.join(dir, "pw");
    writeFileSync(passwordFile, `${password}\n`, { mode: 0o600 });
    const data = path.join(dir, "data");
    execFileSync(
      path.join(BIN, "initdb"),
      [
        "-D",
        data,
        "-U",
        USER,
        `--pwfile=${passwordFile}`,
        "--auth=scram-sha-256",
        "-E",
        "UTF8",
        "--locale=C",
      ],
      quiet,
    );
    const key = path.join(dir, "server.key");
    const certificate = path.join(dir, "server.crt");
    execFileSync(
      "openssl",
      [
        "req",
        "-new",
        "-x509",
        "-days",
        "2",
        "-nodes",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=DNS:localhost",
        "-keyout",
        key,
        "-out",
        certificate,
      ],
      { stdio: "ignore" },
    );
    chmodSync(key, 0o600);

    const port = await freePort();
    server = spawn(
      path.join(BIN, "postgres"),
      [
        "-D",
        data,
        "-p",
        String(port),
        "-c",
        "listen_addresses=localhost",
        "-c",
        "unix_socket_directories=",
        "-c",
        "ssl=on",
        "-c",
        `ssl_cert_file=${certificate}`,
        "-c",
        `ssl_key_file=${key}`,
        "-c",
        "fsync=off",
        "-c",
        `log_directory=${dir}`,
        "-c",
        "logging_collector=on",
      ],
      quiet,
    );

    // A server that cannot start, or that ends before it is ready (a bad
    // setting, a port taken), ends the wait below at once.
    let serverGone = null;
    server.once("error", () => {
      serverGone = "could not start postgres";
    });
    server.once("exit", (code, signal) => {
      serverGone ??= `postgres ended before it was ready (code ${code}, signal ${signal})`;
    });

    // The address is built field by field, so no line of this file holds a
    // user and a password together.
    const url = new URL("postgres://localhost/postgres");
    url.port = String(port);
    url.username = USER;
    url.password = password;
    url.searchParams.set("sslmode", "verify-full");
    url.searchParams.set("sslrootcert", certificate);

    const deadline = Date.now() + 30_000;
    for (;;) {
      const client = new pg.Client({ connectionString: url.href });
      try {
        await client.connect();
        await client.end();
        break;
      } catch (error) {
        await client.end().catch(() => {});
        if (serverGone) throw new Error(serverGone);
        if (Date.now() > deadline) {
          throw new Error(
            `the local server did not start: ${error.code ?? error.constructor.name}`,
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }

    // `--test-isolation=none` runs the test file in this one child, so a
    // kill of the child ends the suite itself and not only a runner.
    suite = spawn(
      process.execPath,
      [
        "--test",
        "--test-isolation=none",
        "run.test.mjs",
        "prisma-native.test.mjs",
      ],
      {
        cwd: import.meta.dirname,
        env: {
          ...process.env,
          NEON_LIBRARY_TEST_URL: url.href,
          NEON_LIBRARY_TEST_CONFIRM_HOST: url.hostname,
        },
        stdio: "inherit",
      },
    );
    const code = await Promise.race([
      new Promise((resolve) => suite.once("exit", resolve)),
      failed(suite, "the suite"),
    ]);
    process.exitCode = code ?? 1;
  } finally {
    // Ask the server to stop, wait for it to end, then remove its folder:
    // removing the folder under a running server can fail or leave files.
    try {
      suite?.kill("SIGKILL");
      server?.kill("SIGQUIT");
    } catch {
      // Already gone.
    }
    await ended(server, 5_000);
    cleanUp();
  }
}

main().catch((error) => {
  process.stderr.write(`[neon-library-test] ${error.message}\n`);
  process.exitCode = 1;
});
