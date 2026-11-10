#!/usr/bin/env node
/**
 * mongo-test-replset: run the apps/api real-MongoDB specs against a throwaway
 * single-node replica set, in one command.
 *
 * WHY. The real-Mongo specs (transactions, unique-index races, lock
 * conflicts, Mongoose casting, the money cut) skip unless their variable
 * names a server, and CI sets none. There are three families, in two jest
 * set-ups:
 *   - `npm test` (rootDir src): the `*.mongo.integration.spec.ts` files under
 *     src read MONGO_TEST_URI, and the `*.mongo.spec.ts` files under src read
 *     QA_LOCAL_MONGO_URI (docs/E2E_QA_PLAN.md §7.10);
 *   - `npm run test:e2e` (test/jest-e2e.json, rootDir test): the
 *     `*.e2e-spec.ts` files under test, where the real-Mongo ones read
 *     MONGO_URI (the payout parity, the referral cap audit) or
 *     QA_LOCAL_MONGO_URI (the withdraw balance and its race).
 * Reviewers and authors kept hand-downloading MongoDB 8.3.7 (the restore
 * drill's version) into a scratchpad, checking its hash, starting
 * `mongod --replSet`, initiating it by hand and remembering to stop it
 * (#5199, #5196, #5307). This does those steps the same way every time.
 *
 * WHAT IT DOES.
 *   1. Picks the official build for this host (macOS arm64 or x86_64, Ubuntu
 *      24.04 x86_64 or aarch64), downloaded only from fastdl.mongodb.org, with
 *      redirects refused, a size cap and a time limit.
 *   2. Before extracting anything, checks the archive's SHA-256 against
 *      MongoDB's published `.sha256` file AND against the hash pinned below.
 *      Either mismatch refuses, deletes the download and exits 1.
 *   3. Extracts only `<top>/bin/mongod`, checks it is a regular file whose
 *      SHA-256 equals the binary hash pinned below, and caches it under
 *      `.cache/mongodb/<version>/<build>/` (gitignored), or under
 *      MONGO_TEST_CACHE_DIR. The cache folders must belong to this user and be
 *      writable by nobody else, and the cached binary's hash is checked again
 *      on every run, before it is started. A build folder without its
 *      `mongod` is refused before any download, naming the folder to delete.
 *   4. Copies the verified `mongod` into a new private temporary folder
 *      (mode 0700), checks the copy's hash, and starts that copy, so the
 *      binary cannot be swapped between the check and the start. It runs a
 *      single-node replica set `rs0` on a free 127.0.0.1 port, no auth
 *      (loopback only, no unix socket), with its data in the same folder and
 *      a 256 MB WiredTiger cache. It sets MONGO_TEST_URI, QA_LOCAL_MONGO_URI
 *      and MONGO_URI to it (over any the caller set, so no spec reaches
 *      another server through them), MISSING_ORDERS_NATIVE_MONGO_URI to a
 *      database of its own there (over the caller's too: the missing-orders
 *      specs drop the database it names), and MONGO_REPLICA_SET=1.
 *   5. Takes spec paths only, relative to apps/api: each must be an existing
 *      `.spec.ts` file under src or `.e2e-spec.ts` file under test, or the
 *      run is refused before anything starts (jest drops a path that matches
 *      nothing without a word). With no paths it takes every spec of the
 *      three families that reads one of the URI variables, and names the
 *      ones it leaves out.
 *   6. Runs `npm test -- --no-watchman --json --outputFile=<report>
 *      --runTestsByPath <src specs>` in apps/api (the canonical invocation),
 *      then `npm run test:e2e -- <the same flags> --maxWorkers=2
 *      --runTestsByPath <e2e specs>`, each in its own process group, against
 *      the same server. A failure in the first does not skip the second; the
 *      first failure's code is the exit code.
 *   7. Reads each jest report: a spec it asked for that the report does not
 *      list, a spec file in which no test ran, or a run in which no test ran
 *      at all fails the run (exit 1) even when jest exits 0, because a
 *      skipped spec is not a pass. A test skipped inside a spec that ran is
 *      named. It reads the report after a failed run too, so a skipped spec
 *      is named in a run that is red for another reason, and that run keeps
 *      jest's exit code. A spec file that failed to run before any test is
 *      named as failed, not as skipped.
 *   8. Always stops mongod and deletes the data folder and any partial
 *      download, on success, on a test failure, and on Ctrl-C or a signal
 *      sent to this runner alone (exit 130). A signal goes to the tests'
 *      whole group, so no jest worker is left running.
 *
 * A SIGKILL cannot be caught or passed on. After `kill -KILL` to this
 * runner's process group, mongod stops with it, but the tests (their own
 * group, led by npm) run on until they fail on the lost server, about a
 * minute. After `kill -KILL` to this runner alone, mongod keeps running too,
 * and the tests can finish against it. Stop what is left with the two
 * commands the runner prints when the tests start, `kill -- -<npm pid>` and
 * `kill <mongod pid>`. The next run removes a data folder whose runner and
 * mongod have both ended; it keeps one whose mongod still runs, and names
 * the command that stops it.
 *
 * The copy runs from the system temporary folder: where that is mounted
 * noexec, set TMPDIR to a folder where programs may run.
 *
 * USAGE (from the repo root; paths are relative to apps/api):
 *   npm run test:mongo -w gogocash-api
 *   npm run test:mongo -w gogocash-api -- src/admin/rewards/reward-list.mongo.spec.ts
 *   npm run test:mongo -w gogocash-api -- test/withdraw-balance.e2e-spec.ts
 *
 * No new dependency: Node built-ins, the system `tar`, and the `mongodb`
 * driver that apps/api already depends on (used once, for replSetInitiate).
 * It never touches any database other than the one it starts.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  constants as fsConstants,
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

export const MONGODB_VERSION = "8.3.7";
const DOWNLOAD_ORIGIN = "https://fastdl.mongodb.org/";

/**
 * SHA-256 of each official archive, as published next to it on
 * fastdl.mongodb.org and cross-checked against downloads.mongodb.org/full.json
 * on 2 Nov 2026. A changed archive under the same name is refused.
 */
export const PINNED_SHA256 = {
  [`osx/mongodb-macos-arm64-${MONGODB_VERSION}.tgz`]:
    "cb591851b18c9fc72163b656f782264f67a4119881e1204af2d8fec645ee48a4",
  [`osx/mongodb-macos-x86_64-${MONGODB_VERSION}.tgz`]:
    "13a799c6c387fd63077108623b949f387b563aacdeda5650e2df640b1ed8a791",
  [`linux/mongodb-linux-x86_64-ubuntu2404-${MONGODB_VERSION}.tgz`]:
    "7787e0c185a9d916d23364b509c8f59cdc3b9e38f20403faba714ea21f145242",
  [`linux/mongodb-linux-aarch64-ubuntu2404-${MONGODB_VERSION}.tgz`]:
    "3a3d0c81944cb1ef9b2d8b6e5e8c2ca0d66f939b30b66c8ff90839f34f5ef51b",
};

/**
 * SHA-256 of `bin/mongod` inside each archive above, taken from the verified
 * archives on 2 Nov 2026. Checked at extraction and again before every start,
 * so a binary swapped in the cache is never run.
 */
export const PINNED_MONGOD_SHA256 = {
  [`osx/mongodb-macos-arm64-${MONGODB_VERSION}.tgz`]:
    "1e0eb908091b2a9b6d55b4ff7cec7fc8eb175fd65b36ef100c8a3762d45f078b",
  [`osx/mongodb-macos-x86_64-${MONGODB_VERSION}.tgz`]:
    "70626b8d1f92ae83080a0a1ef1126e83e0633caca164ebb66790b5be639af09e",
  [`linux/mongodb-linux-x86_64-ubuntu2404-${MONGODB_VERSION}.tgz`]:
    "0baeea6576e24c8b309aafa65d8cb1f79fb822b5dea7ccf3884313a5ca4d51d6",
  [`linux/mongodb-linux-aarch64-ubuntu2404-${MONGODB_VERSION}.tgz`]:
    "abe08a08eedab1d032c1469721019d5005e27abf05df424462ef94e03c5e78a3",
};

/** The official archives are 80 to 130 MB; anything far larger is refused. */
const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;
/**
 * The one archive entry extracted: `<top folder>/bin/mongod`, where the top
 * folder is one plain name, never `.` or `..`.
 */
const MONGOD_ENTRY = /^(?!\.\.?\/)[A-Za-z0-9._-]+\/bin\/mongod$/;
const DOWNLOAD_PREFIX = ".download-";

/** True for the one archive entry that is extracted: `<top folder>/bin/mongod`. */
export function isMongodEntry(entry) {
  return MONGOD_ENTRY.test(entry);
}

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const API_DIR = path.join(REPO_ROOT, "apps", "api");
const REPLICA_SET = "rs0";
const START_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 15_000;
/** This run's data folder: `<prefix><runner pid>-<random>`, in the temporary folder. */
const DATA_DIR_PREFIX = "gogocash-mongo-test-";

/**
 * The two jest set-ups in apps/api, in the order they run. `folder` is the
 * set-up's rootDir, `takes` what a spec path given to it must end with, and
 * `family` the file names a run with no paths looks for there: the two src
 * families by name, and every e2e spec (the real-Mongo ones are those that
 * read a URI variable). The e2e script sets no worker bound of its own, so
 * the runner gives it the one `npm test` has.
 */
const JEST_SETUPS = [
  {
    kind: "unit",
    npmArgs: ["test"],
    folder: "src",
    takes: /\.spec\.ts$/,
    family: /\.mongo(\.integration)?\.spec\.ts$/,
    jestArgs: [],
    reportName: "jest-report.json",
  },
  {
    kind: "e2e",
    npmArgs: ["run", "test:e2e"],
    folder: "test",
    takes: /\.e2e-spec\.ts$/,
    family: /\.e2e-spec\.ts$/,
    jestArgs: ["--maxWorkers=2"],
    reportName: "jest-e2e-report.json",
  },
];

/**
 * The variables the families read for the server's URI:
 * `*.mongo.integration.spec.ts` read MONGO_TEST_URI, `*.mongo.spec.ts` read
 * QA_LOCAL_MONGO_URI (through `optionalLocalMongoUri`, loopback only;
 * docs/E2E_QA_PLAN.md §7.10), and the e2e specs MONGO_URI or
 * QA_LOCAL_MONGO_URI. The runner sets all three to its replica set.
 */
export const URI_VARIABLES = ["MONGO_TEST_URI", "QA_LOCAL_MONGO_URI", "MONGO_URI"];
const READS_A_URI_VARIABLE = new RegExp(`\\b(?:${URI_VARIABLES.join("|")})\\b`);
const ENV_READ = /process\.env(?:\.([A-Z][A-Z0-9_]*)|\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\])/g;

/** "A, B or C" (`word` "or"), "A, B and C" (`word` "and"). */
function listOf(names, word) {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} ${word} ${names.at(-1)}`;
}

/**
 * The database the missing-orders specs get on the runner's server. They read
 * MISSING_ORDERS_NATIVE_MONGO_URI and drop the database it names in afterAll,
 * with no loopback check, so a value from the caller's shell would lose that
 * database. A database of their own keeps the drop off every other spec's data.
 */
const MISSING_ORDERS_DATABASE = "missing_orders_native";

/**
 * The tests' environment: this process's, with the three URI variables set to
 * the runner's replica set (over any the caller set, so a spec never reaches
 * another server through them), MISSING_ORDERS_NATIVE_MONGO_URI set to a
 * database of its own on that server (over the caller's too), and
 * MONGO_REPLICA_SET=1, which the specs that need transactions check (the
 * server is a replica set).
 */
export function testEnv(uri, base = process.env) {
  const missingOrders = new URL(uri);
  missingOrders.pathname = `/${MISSING_ORDERS_DATABASE}`;
  return {
    ...base,
    MONGO_TEST_URI: uri,
    QA_LOCAL_MONGO_URI: uri,
    MONGO_URI: uri,
    MISSING_ORDERS_NATIVE_MONGO_URI: missingOrders.href,
    MONGO_REPLICA_SET: "1",
  };
}

/**
 * The specs a run with no paths takes, as sorted paths relative to apiDir:
 * `unit`, the src families' spec files (`npm test`), and `e2e`, the test/
 * e2e spec files (`npm run test:e2e`), that read one of URI_VARIABLES.
 * `others` read none, and run only when named: the missing-orders specs read
 * MISSING_ORDERS_NATIVE_MONGO_URI (set to the runner's own database so their
 * drop stays there; the CLI spec expects MongoDB 8.2.6, so it fails on this
 * server), and the rest read no MongoDB variable at all.
 */
export function findMongoSpecs(apiDir) {
  const found = { unit: [], e2e: [], others: [] };
  for (const setup of JEST_SETUPS) {
    const visit = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "node_modules") visit(file);
        } else if (entry.isFile() && setup.family.test(entry.name)) {
          const reads = READS_A_URI_VARIABLE.test(readFileSync(file, "utf8"));
          found[reads ? setup.kind : "others"].push(path.relative(apiDir, file));
        }
      }
    };
    const root = path.join(apiDir, setup.folder);
    if (existsSync(root)) visit(root);
  }
  for (const list of Object.values(found)) list.sort();
  return found;
}

/**
 * Sorts the spec paths given on the command line into the two jest set-ups,
 * as paths relative to apiDir, in the order given, without repeats. Throws
 * ("refused: ...") unless each one is an existing spec file of a set-up: a
 * `.spec.ts` file under src, or a `.e2e-spec.ts` file under test, whose real
 * location is inside apiDir. jest drops a path that matches nothing without a
 * word, so a typo, a folder or another checkout's spec would pass as a run
 * in which nothing was asked for.
 */
export function pickSpecs(argv, apiDir) {
  const realApiDir = realpathSync(apiDir);
  const picked = { unit: [], e2e: [] };
  for (const arg of argv) {
    if (arg.startsWith("-")) {
      throw new Error(
        `refused: ${arg}: the runner takes spec file paths only, relative to apps/api; it passes no jest option on`,
      );
    }
    const file = path.resolve(apiDir, arg);
    let real;
    try {
      real = realpathSync(file);
    } catch {
      throw new Error(
        `refused: ${arg}: no such file in apps/api. Give spec paths relative to apps/api, as src/withdraw/cut-money.mongo.spec.ts or test/withdraw-balance.e2e-spec.ts`,
      );
    }
    const relative = path.relative(realApiDir, real);
    const setup = JEST_SETUPS.find(
      ({ folder, takes }) =>
        relative.startsWith(`${folder}${path.sep}`) &&
        takes.test(relative) &&
        statSync(real).isFile(),
    );
    if (!setup) {
      throw new Error(
        `refused: ${arg} is not a spec file of apps/api: give a .spec.ts file under src (npm test) or a .e2e-spec.ts file under test (npm run test:e2e)`,
      );
    }
    const list = picked[setup.kind];
    if (!list.includes(relative)) list.push(relative);
  }
  return picked;
}

/**
 * What a jest `--json` report says ran. `files` lists every spec file in it,
 * `ran` counts the tests that passed or failed, and `failed` those that
 * failed. A spec file in which no test ran is in `failedFiles` when jest
 * marks it failed (it threw before any test: an import, a compile or a
 * set-up error), and otherwise in `skippedFiles` (its gate variable is unset,
 * or its tests are all skipped); a test skipped in a file that ran is in
 * `skippedTests`. Throws on a report that is not jest's.
 */
export function summarizeJestReport(report) {
  if (!Array.isArray(report?.testResults)) {
    throw new Error("it has no testResults list");
  }
  let ran = 0;
  let failed = 0;
  const files = [];
  const skippedFiles = [];
  const failedFiles = [];
  const skippedTests = [];
  for (const file of report.testResults) {
    files.push(String(file?.name));
    const tests = Array.isArray(file?.assertionResults) ? file.assertionResults : [];
    const done = tests.filter(
      (test) => test?.status === "passed" || test?.status === "failed",
    );
    ran += done.length;
    failed += done.filter((test) => test.status === "failed").length;
    if (done.length === 0) {
      (file?.status === "failed" ? failedFiles : skippedFiles).push(String(file?.name));
      continue;
    }
    for (const test of tests) {
      if (!done.includes(test)) {
        skippedTests.push({
          file: String(file?.name),
          name: String(test?.fullName ?? test?.title),
        });
      }
    }
  }
  return { ran, failed, files, skippedFiles, failedFiles, skippedTests };
}

/** The file's real path, so a link or a `/var` -> `/private/var` path compares equal; its absolute path when it cannot be read. */
function canonicalPath(file) {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

/** " (it reads X, which this runner does not set)", or "" when it reads none or cannot be read. */
function unsetVariablesHint(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return "";
  }
  const set = Object.keys(testEnv("mongodb://127.0.0.1/", {}));
  const names = new Set();
  for (const match of text.matchAll(ENV_READ)) {
    const name = match[1] ?? match[2];
    if (!set.includes(name)) names.add(name);
  }
  return names.size === 0
    ? ""
    : ` (it reads ${[...names].sort().join(", ")}, which this runner does not set)`;
}

/**
 * What jest's report says about a run, as an exit code: 1 when the report
 * cannot be read, when a spec in `requested` (paths relative to apiDir, the
 * ones jest was given; never empty) is not in it, or when a spec file ran no
 * test or failed to run. So a run in which no test ran fails too. A skipped
 * spec is never a pass. A test skipped in a file that ran is named, and does
 * not fail the run. The runner reads it after every run that wrote a report,
 * a failed one included, so its FAIL lines name a skipped spec in a run that
 * is red for another reason.
 */
function judgeJestReport(reportFile, apiDir, { report, warn, requested }) {
  let summary;
  try {
    summary = summarizeJestReport(JSON.parse(readFileSync(reportFile, "utf8")));
  } catch (error) {
    warn(
      `FAIL: jest's report could not be read (${error?.message ?? error}), so nothing shows that a spec ran`,
    );
    return 1;
  }
  // jest names files by their real paths.
  const realApiDir = canonicalPath(apiDir);
  const shown = (file) => path.relative(realApiDir, canonicalPath(file));
  // jest leaves out a path it does not take (outside its rootDir, or one it
  // ignores) without a word, and runs the rest.
  const listed = new Set(summary.files.map(canonicalPath));
  const missing = requested.filter(
    (spec) => !listed.has(canonicalPath(path.resolve(apiDir, spec))),
  );
  for (const spec of missing) {
    warn(`FAIL: ${spec} did not run: jest's report does not list it`);
  }
  for (const { file, name } of summary.skippedTests) {
    warn(`skipped in ${shown(file)}: ${name}${unsetVariablesHint(file)}`);
  }
  for (const file of summary.skippedFiles) {
    warn(`FAIL: ${shown(file)} ran no test${unsetVariablesHint(file)}`);
  }
  // Not a skip: jest printed the error above, and no unset variable explains it.
  for (const file of summary.failedFiles) {
    warn(`FAIL: ${shown(file)} failed to run before any test (jest printed why above)`);
  }
  let verdict = 0;
  if (summary.skippedFiles.length > 0) {
    warn(
      `FAIL: ${summary.skippedFiles.length} spec file(s) ran no test, and a skipped spec is not a pass. ` +
        `This runner sets ${listOf(URI_VARIABLES, "and")} to its server, MISSING_ORDERS_NATIVE_MONGO_URI ` +
        `to its database ${MISSING_ORDERS_DATABASE} there, and MONGO_REPLICA_SET=1; set any other variable yourself.`,
    );
    verdict = 1;
  }
  if (missing.length > 0) {
    warn(`FAIL: ${missing.length} spec file(s) it was given did not run`);
    verdict = 1;
  }
  if (summary.failedFiles.length > 0) verdict = 1;
  if (verdict !== 0) return verdict;
  const skipped = summary.skippedTests.length;
  report(
    `every spec file ran a test: ${summary.ran} ran` +
      (summary.failed > 0 ? ` (${summary.failed} failed)` : "") +
      (skipped > 0 ? `, ${skipped} skipped (named above)` : ""),
  );
  return 0;
}

function log(message) {
  console.log(`[mongo-test] ${message}`);
}

function isUbuntu2404(osRelease) {
  const fields = {};
  for (const line of String(osRelease ?? "").split("\n")) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (match) fields[match[1]] = match[2].replace(/^"|"$/g, "");
  }
  return fields.ID === "ubuntu" && fields.VERSION_ID === "24.04";
}

/** The fastdl path of the build for this host, or null when there is none. */
export function buildPathFor({ platform, arch, osRelease }) {
  const v = MONGODB_VERSION;
  if (platform === "darwin" && arch === "arm64") {
    return `osx/mongodb-macos-arm64-${v}.tgz`;
  }
  if (platform === "darwin" && arch === "x64") {
    return `osx/mongodb-macos-x86_64-${v}.tgz`;
  }
  if (platform === "linux" && isUbuntu2404(osRelease)) {
    if (arch === "x64") return `linux/mongodb-linux-x86_64-ubuntu2404-${v}.tgz`;
    if (arch === "arm64") {
      return `linux/mongodb-linux-aarch64-ubuntu2404-${v}.tgz`;
    }
  }
  return null;
}

/** The hash in a published `.sha256` file ("<hex>  <file name>"), or null. */
export function parsePublishedSha256(text, fileName) {
  const match = /^([0-9a-f]{64})\s+\*?(\S+)$/i.exec(String(text ?? "").trim());
  if (!match || match[2] !== fileName) return null;
  return match[1].toLowerCase();
}

/** Throws unless the archive's hash equals both the published and the pinned one. */
export function assertArchiveHash({ actual, published, pinned }) {
  if (!published) {
    throw new Error("the published SHA-256 file could not be read");
  }
  if (actual !== published) {
    throw new Error(
      `SHA-256 mismatch: the download is ${actual}, MongoDB publishes ${published}`,
    );
  }
  if (!pinned) {
    throw new Error("no SHA-256 is pinned for this build in the script");
  }
  if (actual !== pinned) {
    throw new Error(
      `SHA-256 mismatch: the download is ${actual}, the script pins ${pinned}`,
    );
  }
}

export async function sha256OfFile(file) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/** GET that refuses any redirect (only the pinned origin is ever read). */
export async function fetchStrict(url, { fetchImpl = fetch, signal } = {}) {
  const response = await fetchImpl(url, { redirect: "error", signal });
  if (!response.ok) {
    throw new Error(`GET ${url} answered ${response.status}`);
  }
  return response;
}

async function downloadTo(url, file, { fetchImpl, signal, maxBytes }) {
  const response = await fetchStrict(url, { fetchImpl, signal });
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`${url} is larger than ${maxBytes} bytes; refused`);
  }
  let received = 0;
  const cap = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      if (received > maxBytes) {
        callback(new Error(`${url} is larger than ${maxBytes} bytes; refused`));
        return;
      }
      callback(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body), cap, createWriteStream(file));
}

/** Refuses a folder that is not this user's, or that others can write to. */
export function assertPrivateDir(dir) {
  const stat = statSync(dir);
  const uid = process.getuid?.();
  if (!stat.isDirectory()) throw new Error(`${dir} is not a folder`);
  if (uid !== undefined && stat.uid !== uid) {
    throw new Error(`refused: ${dir} belongs to another user`);
  }
  if ((stat.mode & 0o022) !== 0) {
    throw new Error(
      `refused: ${dir} is writable by other users (run: chmod go-w "${dir}")`,
    );
  }
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/** Removes partial downloads whose run has ended (Ctrl-C, a crash). */
function sweepAbandonedDownloads(cacheRoot) {
  for (const name of readdirSync(cacheRoot)) {
    const match = /^\.download-(\d+)-/.exec(name);
    if (match && !processIsAlive(Number(match[1]))) {
      rmSync(path.join(cacheRoot, name), { recursive: true, force: true });
    }
  }
}

/**
 * Removes the data folders (with their copy of mongod, about 160 MB) that
 * runs left when they were killed before their cleanup ran (a SIGKILL). A
 * folder is removed only when its name carries the pid of a runner that has
 * ended, it is a real folder (not a link) that belongs to this user, and no
 * mongod still runs from it (`db/mongod.lock` holds a running mongod's pid).
 * Every other folder is kept.
 */
export function sweepAbandonedDataDirs(tmpRoot, { report = log, warn = log } = {}) {
  let names;
  try {
    names = readdirSync(tmpRoot);
  } catch {
    return;
  }
  const uid = process.getuid?.();
  for (const name of names) {
    const match = new RegExp(`^${DATA_DIR_PREFIX}(\\d+)-`).exec(name);
    if (!match || processIsAlive(Number(match[1]))) continue;
    const dir = path.join(tmpRoot, name);
    try {
      const stat = lstatSync(dir);
      if (!stat.isDirectory() || (uid !== undefined && stat.uid !== uid)) continue;
      let lockPid = 0;
      try {
        lockPid = Number(readFileSync(path.join(dir, "db", "mongod.lock"), "utf8").trim());
      } catch {
        // No lock file: mongod never started, or it stopped cleanly.
      }
      if (Number.isInteger(lockPid) && lockPid > 0 && processIsAlive(lockPid)) {
        warn(`kept ${dir}: mongod ${lockPid} still runs from it (stop it with: kill ${lockPid})`);
        continue;
      }
      rmSync(dir, { recursive: true, force: true });
      report(`removed ${dir}, left by run ${match[1]}, which has ended`);
    } catch (error) {
      warn(`could not remove ${dir}: ${error?.message ?? error}`);
    }
  }
}

/**
 * Throws unless `file` is a regular file (not a symlink) owned by this user
 * whose SHA-256 equals `pinned`. `fix` is the advice added to a hash refusal.
 */
export async function assertBinary(
  file,
  pinned,
  label,
  fix = `Delete ${path.dirname(file)} to download it again.`,
) {
  const stat = lstatSync(file);
  const uid = process.getuid?.();
  if (!stat.isFile()) throw new Error(`refused: ${label} is not a regular file`);
  if (uid !== undefined && stat.uid !== uid) {
    throw new Error(`refused: ${label} belongs to another user`);
  }
  const actual = await sha256OfFile(file);
  if (actual !== pinned) {
    throw new Error(
      `refused: ${label} SHA-256 is ${actual}, the script pins ${pinned}. ${fix}`,
    );
  }
}

/** Settles when the child exits, or with the error when it cannot be started. */
export function waitForExit(child) {
  return new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
    child.once("error", (error) => resolve({ code: null, signal: null, error }));
  });
}

function defaultTar(args) {
  return execFileSync("tar", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function defaultCacheRoot() {
  return path.resolve(
    process.env.MONGO_TEST_CACHE_DIR || path.join(REPO_ROOT, ".cache", "mongodb"),
  );
}

/**
 * Downloads, verifies and caches `mongod`, or verifies the cached one;
 * returns its path. The dependencies are injectable for the unit test.
 */
export async function ensureMongod(buildPath, deps = {}) {
  const {
    cacheRoot = defaultCacheRoot(),
    fetchImpl = fetch,
    runTar = defaultTar,
    archivePins = PINNED_SHA256,
    mongodPins = PINNED_MONGOD_SHA256,
    maxBytes = MAX_DOWNLOAD_BYTES,
    downloadTimeoutMs = DOWNLOAD_TIMEOUT_MS,
    signal,
    report = log,
  } = deps;
  const archivePin = archivePins[buildPath];
  const mongodPin = mongodPins[buildPath];
  if (!archivePin || !mongodPin) {
    throw new Error(`no SHA-256 is pinned for ${buildPath} in the script`);
  }

  mkdirSync(cacheRoot, { recursive: true, mode: 0o700 });
  assertPrivateDir(cacheRoot);
  sweepAbandonedDownloads(cacheRoot);
  const archiveName = path.basename(buildPath);
  const versionDir = path.join(cacheRoot, MONGODB_VERSION);
  const finalDir = path.join(versionDir, archiveName.replace(/\.tgz$/, ""));
  const mongodPath = path.join(finalDir, "mongod");

  if (existsSync(versionDir)) assertPrivateDir(versionDir);
  if (existsSync(finalDir)) {
    assertPrivateDir(finalDir);
    // A build folder left without its binary (a deleted file, a copy cut
    // short) would make every run download and then fail on the rename.
    if (!existsSync(mongodPath)) {
      throw new Error(
        `refused: ${finalDir} holds no mongod. Delete ${finalDir} to download it again.`,
      );
    }
    await assertBinary(mongodPath, mongodPin, "the cached mongod");
    report(`using the cached mongod ${MONGODB_VERSION}, SHA-256 verified (${finalDir})`);
    return mongodPath;
  }

  const work = mkdtempSync(
    path.join(cacheRoot, `${DOWNLOAD_PREFIX}${process.pid}-`),
  );
  try {
    const url = `${DOWNLOAD_ORIGIN}${buildPath}`;
    const archive = path.join(work, archiveName);
    const timed = AbortSignal.timeout(downloadTimeoutMs);
    const fetchSignal = signal ? AbortSignal.any([signal, timed]) : timed;
    report(`downloading ${url}`);
    await downloadTo(url, archive, { fetchImpl, signal: fetchSignal, maxBytes });
    const sums = await fetchStrict(`${url}.sha256`, {
      fetchImpl,
      signal: fetchSignal,
    });
    const published = parsePublishedSha256(await sums.text(), archiveName);
    const actual = await sha256OfFile(archive);
    assertArchiveHash({ actual, published, pinned: archivePin });
    report(`archive SHA-256 verified (published and pinned): ${actual}`);

    // Only after both hashes hold: list, then extract the one mongod entry
    // into this run's own empty folder.
    const entries = String(runTar(["-tzf", archive]))
      .split("\n")
      .map((entry) => entry.trim())
      .filter(isMongodEntry);
    if (entries.length !== 1) {
      throw new Error(`expected one <top>/bin/mongod entry, found ${entries.length}`);
    }
    const extracted = path.join(work, "extracted");
    mkdirSync(extracted);
    runTar(["-xzf", archive, "-C", extracted, entries[0]]);
    const binary = path.join(extracted, entries[0]);
    await assertBinary(binary, mongodPin, "the extracted mongod");

    const staged = path.join(work, "staged");
    mkdirSync(staged, { mode: 0o700 });
    renameSync(binary, path.join(staged, "mongod"));
    writeFileSync(
      path.join(staged, "SOURCE.txt"),
      `${url}\narchive sha256 ${actual}\nmongod sha256 ${mongodPin}\nverified ${new Date().toISOString()}\n`,
    );
    mkdirSync(versionDir, { recursive: true, mode: 0o700 });
    assertPrivateDir(versionDir);
    try {
      renameSync(staged, finalDir);
    } catch (error) {
      // Another run cached the same build first; it is verified below.
      if (!existsSync(mongodPath)) {
        throw new Error(
          `could not cache mongod in ${finalDir} (${error?.code ?? error?.message}). ` +
            `Delete ${finalDir} to download it again.`,
        );
      }
    }
    assertPrivateDir(finalDir);
    await assertBinary(mongodPath, mongodPin, "the cached mongod");
    report(`cached mongod in ${finalDir}`);
    return mongodPath;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tail(file, lines = 20) {
  try {
    return readFileSync(file, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
  } catch {
    return "(no log)";
  }
}

function loadMongoDriver() {
  return createRequire(path.join(API_DIR, "package.json"))("mongodb");
}

/**
 * Copies the verified `mongod` into this run's own folder and checks the
 * copy's hash; returns the copy's path, which is the one that is started.
 *
 * The cache path can pass through a symlink or a folder another user
 * controls (MONGO_TEST_CACHE_DIR=/tmp/...), and it is resolved again at
 * spawn time, so a binary checked there could be swapped before it starts.
 * The data folder is this run's own `mkdtemp` folder (mode 0700): nobody else
 * can change what is in it between this check and the spawn.
 */
export async function stageMongod(
  mongodPath,
  dataDir,
  mongodPin,
  { copyImpl = copyFileSync } = {},
) {
  if (!mongodPin) {
    throw new Error("no SHA-256 is pinned for this mongod in the script");
  }
  assertPrivateDir(dataDir);
  const staged = path.join(dataDir, "mongod");
  copyImpl(
    mongodPath,
    staged,
    fsConstants.COPYFILE_EXCL | fsConstants.COPYFILE_FICLONE,
  );
  chmodSync(staged, 0o700);
  await assertBinary(
    staged,
    mongodPin,
    "the copy of mongod",
    `The cached mongod changed while it was copied; delete ${path.dirname(mongodPath)} to download it again.`,
  );
  return staged;
}

/**
 * Starts mongod and waits until the replica set has a writable primary.
 * `mongodPin` is the pinned SHA-256 of `mongodPath`; a private copy is started
 * (see `stageMongod`). `spawnImpl`, `loadDriver` and `copyImpl` are
 * injectable for the unit test.
 */
export async function startReplicaSet(
  mongodPath,
  dataDir,
  { mongodPin, spawnImpl = spawn, loadDriver = loadMongoDriver, copyImpl } = {},
) {
  // Everything that can fail before mongod runs is done first, so a failure
  // here never leaves a mongod that nothing will stop.
  let MongoClient;
  try {
    ({ MongoClient } = loadDriver());
  } catch (error) {
    throw new Error(
      `the mongodb driver could not be loaded from apps/api (run npm ci at the repo root): ${error?.message ?? error}`,
    );
  }
  const binary = await stageMongod(mongodPath, dataDir, mongodPin, { copyImpl });
  const port = await freePort();
  const client = new MongoClient(
    `mongodb://127.0.0.1:${port}/?directConnection=true`,
    { serverSelectionTimeoutMS: START_TIMEOUT_MS },
  );
  const logFile = path.join(dataDir, "mongod.log");
  const dbPath = path.join(dataDir, "db");
  mkdirSync(dbPath);
  const child = spawnImpl(
    binary,
    [
      "--replSet", REPLICA_SET,
      "--bind_ip", "127.0.0.1",
      "--port", String(port),
      "--dbpath", dbPath,
      "--logpath", logFile,
      "--nounixsocket",
      "--wiredTigerCacheSizeGB", "0.25",
      "--setParameter", "diagnosticDataCollectionEnabled=false",
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  const exited = waitForExit(child);
  const server = { child, exited, port, logFile };

  const died = exited.then(({ code, signal, error }) => {
    // The copy runs from the system temporary folder; on a host that mounts
    // it noexec, the start fails with EACCES and says nothing about why.
    const hint =
      error?.code === "EACCES"
        ? ` ${dataDir} may be on a file system mounted noexec: set TMPDIR to a folder where programs may run, and run it again.`
        : "";
    throw new Error(
      `mongod stopped while starting (${error?.message ?? `code ${code}, signal ${signal}`}).${hint} Log tail:\n${tail(logFile)}`,
    );
  });
  const ready = (async () => {
    await client.connect();
    const admin = client.db("admin");
    const build = await admin.command({ buildInfo: 1 });
    await admin.command({
      replSetInitiate: {
        _id: REPLICA_SET,
        members: [{ _id: 0, host: `127.0.0.1:${port}` }],
      },
    });
    const deadline = Date.now() + START_TIMEOUT_MS;
    for (;;) {
      const hello = await admin.command({ hello: 1 });
      if (hello.isWritablePrimary) return build.version;
      if (Date.now() > deadline) {
        throw new Error("the replica set did not elect a primary in time");
      }
      await sleep(200);
    }
  })();
  // Whichever loses the race settles later; neither may become unhandled.
  ready.catch(() => {});
  died.catch(() => {});
  try {
    server.version = await Promise.race([ready, died]);
  } catch (error) {
    await stopReplicaSet(server);
    throw error;
  } finally {
    await client.close().catch(() => {});
  }
  return server;
}

/**
 * SIGTERM, then SIGKILL if mongod has not exited within `timeoutMs`
 * (STOP_TIMEOUT_MS). The time limit and `report` are injectable for the unit
 * test.
 */
export async function stopReplicaSet(
  server,
  { timeoutMs = STOP_TIMEOUT_MS, report = log } = {},
) {
  if (!server) return;
  const { child, exited } = server;
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    let timer;
    const stopped = await Promise.race([
      exited.then(() => true),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    if (!stopped) {
      child.kill("SIGKILL");
      await exited;
    }
  }
  const { code, signal } = await exited;
  report(`mongod stopped (code ${code}, signal ${signal})`);
}

/**
 * Sends `signal` to every process the tests started: they run in their own
 * process group (`detached`), so `npm`, jest and each jest worker get it. A
 * signal sent only to this runner (`kill <pid>`, a supervisor, an agent
 * harness's time limit) used to reach npm alone, and the jest workers, about
 * 470 MB each, kept running with no parent.
 */
function signalTests(tests, signal, killImpl) {
  if (!tests?.pid) return;
  try {
    killImpl(-tests.pid, signal);
  } catch {
    // The group is already empty (ESRCH): there is nothing left to stop.
  }
}

/**
 * The runner's control flow, from the download to the cleanup; returns the
 * exit code. Every outside effect is injectable for the unit test: `events`
 * is where signals and `exit` arrive (the process), `killImpl` sends a signal
 * to a pid, `spawnImpl` starts each jest run, and `findSpecs` picks the specs
 * of a run with no paths.
 */
export async function runMongoTests(argv, deps = {}) {
  const {
    buildPath,
    mongodPin = PINNED_MONGOD_SHA256[buildPath],
    ensure = ensureMongod,
    start = startReplicaSet,
    stop = stopReplicaSet,
    spawnImpl = spawn,
    killImpl = (pid, signal) => process.kill(pid, signal),
    findSpecs = findMongoSpecs,
    events = process,
    tmpRoot = os.tmpdir(),
    apiDir = API_DIR,
    report = log,
    warn = (message) => console.error(`[mongo-test] ${message}`),
  } = deps;

  // The specs, before anything is downloaded or started: the paths given,
  // each checked, or with none every spec of the three families that reads
  // one of the URI variables. Each jest set-up gets its own by path.
  let picked;
  if (argv.length === 0) {
    const { unit, e2e, others } = findSpecs(apiDir);
    const variables = listOf(URI_VARIABLES, "or");
    if (others.length > 0) {
      report(`not run (they read none of ${variables}; name one to run it): ${others.join(", ")}`);
    }
    if (unit.length + e2e.length === 0) {
      // `--runTestsByPath` with no path would run every spec in apps/api.
      warn(`no real-Mongo spec under ${apiDir} (src or test) reads ${variables}`);
      return 1;
    }
    report(`${unit.length} specs under src and ${e2e.length} under test read ${variables}`);
    picked = { unit, e2e };
  } else {
    try {
      picked = pickSpecs(argv, apiDir);
    } catch (error) {
      warn(error?.message ?? String(error));
      return 1;
    }
  }
  const runs = JEST_SETUPS.map((setup) => ({ setup, specs: picked[setup.kind] })).filter(
    ({ specs }) => specs.length > 0,
  );
  // Data folders that killed runs left behind (a SIGKILL skips every cleanup).
  sweepAbandonedDataDirs(tmpRoot, { report, warn });

  // Handlers go in before the download, so Ctrl-C at any point cleans up and
  // exits 130 (the download is aborted and its folder removed).
  const abort = new AbortController();
  let dataDir;
  let server;
  let tests;
  let testsSignal = null;
  let interrupted = null;
  const onSignal = (signal) => {
    interrupted = signal;
    abort.abort();
    signalTests(tests, signal, killImpl);
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const signal of signals) events.on(signal, onSignal);
  // Last resort if this process dies before `finally` runs.
  const onExit = () => {
    if (tests && tests.exitCode === null && tests.signalCode === null) {
      signalTests(tests, "SIGKILL", killImpl);
    }
    if (server?.child.exitCode === null) server.child.kill("SIGKILL");
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  };
  events.on("exit", onExit);

  try {
    const mongodPath = await ensure(buildPath, { signal: abort.signal, report });
    if (interrupted) return 130;
    // Named for this runner's pid, so a later run can tell when it ended.
    dataDir = mkdtempSync(path.join(tmpRoot, `${DATA_DIR_PREFIX}${process.pid}-`));
    server = await start(mongodPath, dataDir, { mongodPin });
    const uri = `mongodb://127.0.0.1:${server.port}/?replicaSet=${REPLICA_SET}`;
    report(`MongoDB ${server.version} replica set ${REPLICA_SET} is primary at ${uri}`);
    if (interrupted) return 130;

    // One jest run per set-up, against the same server. A failed run does not
    // skip the next one; the first failure's code is the exit code.
    let exit = 0;
    for (const { setup, specs } of runs) {
      // jest's report goes into the data folder, so it is removed with it.
      const reportFile = path.join(dataDir, setup.reportName);
      const npmArgs = [
        ...setup.npmArgs,
        "--",
        "--no-watchman",
        "--json",
        `--outputFile=${reportFile}`,
        ...setup.jestArgs,
        "--runTestsByPath",
        ...specs,
      ];
      report(`apps/api: npm ${npmArgs.join(" ")}`);
      tests = spawnImpl("npm", npmArgs, {
        cwd: apiDir,
        stdio: "inherit",
        env: testEnv(uri),
        // Its own process group, so `signalTests` reaches every jest worker.
        // Ctrl-C in a terminal reaches this runner, which passes it on.
        detached: true,
      });
      if (tests.pid) {
        // A SIGKILL cannot be passed on. To this runner's group it stops
        // mongod but not the tests; to this runner alone, neither.
        report(
          `the tests run as process group ${tests.pid}; if this runner is killed, stop them with: kill -- -${tests.pid}` +
            (server.child?.pid ? `, and mongod with: kill ${server.child.pid}` : ""),
        );
      }
      const { code, signal, error } = await waitForExit(tests);
      if (error) {
        // npm could not be started; `finally` still stops mongod.
        warn(`could not run npm ${setup.npmArgs.join(" ")} in apps/api: ${error.message}`);
        return 1;
      }
      testsSignal = signal;
      if (interrupted || signal) return 130;
      // The report is judged whenever jest wrote one, so a spec that ran no
      // test is named in a run that is red for another reason too (a spec
      // already failing on main, as #5418 and #5419 did). A failed run keeps
      // jest's code.
      let result;
      if (code === 0) {
        result = judgeJestReport(reportFile, apiDir, { report, warn, requested: specs });
      } else {
        if (existsSync(reportFile)) {
          judgeJestReport(reportFile, apiDir, { report, warn, requested: specs });
        } else {
          warn(
            `npm ${setup.npmArgs.join(" ")} exited ${code} and jest wrote no report, so nothing shows which specs ran`,
          );
        }
        result = code ?? 1;
      }
      if (exit === 0) exit = result;
    }
    return exit;
  } catch (error) {
    if (interrupted) {
      report(`interrupted (${interrupted}): ${error?.message ?? error}`);
      return 130;
    }
    throw error;
  } finally {
    // npm ended on a signal (this runner's, or one sent to npm alone): the
    // jest workers it started may still run, so stop the rest of its group.
    if (interrupted || testsSignal) signalTests(tests, "SIGTERM", killImpl);
    await stop(server, { report });
    if (dataDir) {
      rmSync(dataDir, { recursive: true, force: true });
      report(`removed the data folder ${dataDir}`);
    }
    events.off("exit", onExit);
    for (const signal of signals) events.off(signal, onSignal);
  }
}

async function main(argv) {
  const osRelease = existsSync("/etc/os-release")
    ? readFileSync("/etc/os-release", "utf8")
    : "";
  const buildPath = buildPathFor({
    platform: process.platform,
    arch: process.arch,
    osRelease,
  });
  if (!buildPath) {
    console.error(
      `[mongo-test] no pinned MongoDB ${MONGODB_VERSION} build for ${process.platform}/${process.arch}. ` +
        "Supported: macOS arm64 and x86_64, Ubuntu 24.04 x86_64 and aarch64. " +
        `Elsewhere, start a replica set yourself, set ${listOf(URI_VARIABLES, "and")} to it, and set MONGO_REPLICA_SET=1.`,
    );
    return 2;
  }
  return runMongoTests(argv, { buildPath });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(`[mongo-test] ${error?.message ?? error}`);
      process.exit(1);
    },
  );
}
