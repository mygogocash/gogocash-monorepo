// The W1 S5 kit's only I/O module (design 2.8). Each default refuses under
// node --test, so a test that forgets to inject a fake fails loudly instead of
// reaching a real Keychain, database or Cloudflare account. Callers never print
// a child process's stdout or stderr. They report a code or an exit status.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

// The role diff is pure: it reads only the snapshot it is given (stdin) and the repo files it is pointed at.
export { main as roleDiff } from "../../../packages/db/src/cli/role-diff.ts";

const underTest = () => process.env.NODE_TEST_CONTEXT !== undefined;

/**
 * The value of one generic-password Keychain item, with its trailing newline.
 * Exit 44 is "item not found". Any other failure reports its exit status only.
 */
export function keychain({ service, account }) {
  if (underTest()) throw new Error("refusing the real keychain under node --test; inject it");
  try {
    return execFileSync("/usr/bin/security", ["find-generic-password", "-s", service, "-a", account, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30000,
    });
  } catch (error) {
    if (error !== null && typeof error === "object" && error.status === 44) {
      throw Object.assign(new Error("keychain item not found"), { code: "KEYCHAIN_NOT_FOUND" });
    }
    const status = error !== null && typeof error === "object" && error.status !== undefined ? error.status : "unknown";
    throw Object.assign(new Error(`keychain read failed (exit ${status})`), { code: "KEYCHAIN_FAILED" });
  }
}

/**
 * A connected pg session for the kit, with the driver pinned to 8.23.1
 * (decision 17). The servername is set here from the credential's host, so
 * certificate verification never depends on a copy of the config. Notices
 * queue for the caller. The statement timeout and the rest are set by db.mjs.
 */
export async function pg(clientConfig) {
  if (underTest()) throw new Error("refusing the real pg client under node --test; inject it");
  const require = createRequire(new URL("../../../apps/migration-loader/package.json", import.meta.url));
  const { version } = require("pg/package.json");
  if (version !== "8.23.1") throw Object.assign(new Error(`pg is ${version}`), { code: "PG_VERSION" });
  const { Client } = require("pg");
  const client = new Client({
    host: clientConfig.host,
    port: clientConfig.port,
    user: clientConfig.user,
    password: clientConfig.password,
    database: clientConfig.database,
    ssl: { rejectUnauthorized: true, servername: clientConfig.host },
    connectionTimeoutMillis: clientConfig.connectionTimeoutMillis,
  });
  const notices = [];
  client.on("notice", (notice) => {
    notices.push({ severity: String(notice.severity ?? "NOTICE"), message: String(notice.message ?? "") });
  });
  await client.connect();
  return {
    query: (text, params, options = {}) =>
      client.query(options.raw === true ? { text, values: params, rowMode: "array" } : { text, values: params }),
    notices: () => notices.splice(0),
    end: () => client.end(),
  };
}

/**
 * A child with stdin, run in a fresh temporary directory that is removed in
 * finally: on success, failure and timeout alike. The caller reads the status
 * and the streams and never prints them.
 */
export function createExec({ spawn = spawnSync, tmp = tmpdir, make = mkdtempSync, remove = rmSync } = {}) {
  return (file, args, { input = "", env } = {}) => {
    const cwd = make(join(tmp(), "w1-s5-exec-"));
    try {
      const result = spawn(file, args, {
        input,
        env,
        cwd,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 180000,
        maxBuffer: 16 * 1024 * 1024,
      });
      return {
        status: result.status ?? null,
        signal: result.signal ?? null,
        timedOut: result.error?.code === "ETIMEDOUT",
        stdout: typeof result.stdout === "string" ? result.stdout : "",
        stderr: typeof result.stderr === "string" ? result.stderr : "",
      };
    } finally {
      remove(cwd, { recursive: true, force: true });
    }
  };
}

const runExec = createExec();

/** The real child runner. It is refused under node --test, so every test injects a fake. */
export function exec(file, args, options) {
  if (underTest()) throw new Error("refusing the real exec under node --test; inject it");
  return runExec(file, args, options);
}
