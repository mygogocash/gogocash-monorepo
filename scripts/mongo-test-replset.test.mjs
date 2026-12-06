import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statfsSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { buildPlan } from "./ci/mongo-specs.mjs";

import {
  MEMORY_STORAGE_BYTES,
  MEMORY_STORAGE_FULL_BYTES,
  MONGODB_VERSION,
  PINNED_MONGOD_SHA256,
  PINNED_SHA256,
  REPORT_DIR_VARIABLE,
  STORAGE_VARIABLE,
  URI_VARIABLES,
  assertArchiveHash,
  assertBinary,
  assertPrivateDir,
  buildPathFor,
  createDataStorage,
  ensureMongod,
  fetchStrict,
  findMongoSpecs,
  isMongodEntry,
  parsePublishedSha256,
  pickSpecs,
  reportDir,
  runMongoTests,
  sha256OfFile,
  startReplicaSet,
  stopReplicaSet,
  storageMode,
  summarizeJestReport,
  sweepAbandonedDataDirs,
  sweepAbandonedMemoryStorage,
  testEnv,
  waitForExit,
} from "./mongo-test-replset.mjs";

// The runner downloads and executes a database server, so the property that
// matters is that nothing unverified is ever extracted or run. These run
// offline: fetch is a fake, and the archive is built here with the system tar.
const UBUNTU_2404 = 'NAME="Ubuntu"\nID=ubuntu\nVERSION_ID="24.04"\n';
const DEBIAN_12 = 'NAME="Debian GNU/Linux"\nID=debian\nVERSION_ID="12"\n';
const UBUNTU_2204 = 'NAME="Ubuntu"\nID=ubuntu\nVERSION_ID="22.04"\n';
const POP_OS_2404 =
  'NAME="Pop!_OS"\nID=pop\nID_LIKE="ubuntu debian"\nVERSION_ID="24.04"\n';
const BUILD = "osx/mongodb-test.tgz";
const quiet = () => {};

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mongo-test-replset-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * A real .tgz with <top>/bin/mongod, a second binary and a README; one such
 * folder per name in `tops` (two names give two mongod entries).
 */
function buildArchive(dir, tops = ["mongodb-test-1"]) {
  const root = path.join(dir, "src");
  for (const top of tops) {
    mkdirSync(path.join(root, top, "bin"), { recursive: true });
    writeFileSync(path.join(root, top, "bin", "mongod"), "fake mongod\n");
    writeFileSync(path.join(root, top, "bin", "mongos"), "fake mongos\n");
    writeFileSync(path.join(root, top, "README"), "readme\n");
  }
  const archive = path.join(dir, "mongodb-test.tgz");
  execFileSync("tar", ["-czf", archive, "-C", root, ...tops]);
  const bytes = readFileSync(archive);
  return { bytes, archiveSha: sha(bytes), mongodSha: sha("fake mongod\n") };
}

/** A fetch fake serving the archive and its `.sha256`; records every call. */
function fakeFetch(bytes, publishedSha) {
  const calls = [];
  const impl = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith(".sha256")) {
      return new Response(`${publishedSha}  mongodb-test.tgz\n`);
    }
    return new Response(bytes);
  };
  return { impl, calls };
}

function spyTar() {
  const calls = [];
  return {
    calls,
    run: (args) => {
      calls.push(args);
      return execFileSync("tar", args, { encoding: "utf8" });
    },
  };
}

test("buildPathFor > each supported host > maps to a pinned official build and binary", () => {
  const hosts = [
    { platform: "darwin", arch: "arm64", osRelease: "" },
    { platform: "darwin", arch: "x64", osRelease: "" },
    { platform: "linux", arch: "x64", osRelease: UBUNTU_2404 },
    { platform: "linux", arch: "arm64", osRelease: UBUNTU_2404 },
  ];
  for (const host of hosts) {
    const buildPath = buildPathFor(host);
    assert.ok(buildPath?.endsWith(`-${MONGODB_VERSION}.tgz`), JSON.stringify(host));
    assert.match(PINNED_SHA256[buildPath], /^[0-9a-f]{64}$/);
    assert.match(PINNED_MONGOD_SHA256[buildPath], /^[0-9a-f]{64}$/);
  }
});

test("buildPathFor > an unsupported host > then null, never a guessed build", () => {
  assert.equal(buildPathFor({ platform: "linux", arch: "x64", osRelease: DEBIAN_12 }), null);
  assert.equal(buildPathFor({ platform: "linux", arch: "x64", osRelease: "" }), null);
  assert.equal(buildPathFor({ platform: "win32", arch: "x64", osRelease: "" }), null);
  assert.equal(buildPathFor({ platform: "darwin", arch: "ia32", osRelease: "" }), null);
  // Only Ubuntu 24.04 has a pinned build: another release, or a derivative
  // that reports the same version number, is never guessed at.
  assert.equal(buildPathFor({ platform: "linux", arch: "x64", osRelease: UBUNTU_2204 }), null);
  assert.equal(buildPathFor({ platform: "linux", arch: "arm64", osRelease: UBUNTU_2204 }), null);
  assert.equal(buildPathFor({ platform: "linux", arch: "x64", osRelease: POP_OS_2404 }), null);
});

test("isMongodEntry > only <top folder>/bin/mongod, never a . or .. top folder", () => {
  assert.equal(isMongodEntry("mongodb-macos-aarch64-8.3.7/bin/mongod"), true);
  assert.equal(isMongodEntry("mongodb-linux-x86_64-ubuntu2404-8.3.7/bin/mongod"), true);
  assert.equal(isMongodEntry("../bin/mongod"), false);
  assert.equal(isMongodEntry("./bin/mongod"), false);
  assert.equal(isMongodEntry("a/../bin/mongod"), false);
  assert.equal(isMongodEntry("/bin/mongod"), false);
  assert.equal(isMongodEntry("bin/mongod"), false);
  assert.equal(isMongodEntry("mongodb-x/bin/mongos"), false);
  assert.equal(isMongodEntry("mongodb-x/bin/mongod/x"), false);
});

test("parsePublishedSha256 > reads MongoDB's format and refuses another file's hash", () => {
  const hex = "a".repeat(64);
  assert.equal(parsePublishedSha256(`${hex}  mongodb-x.tgz\n`, "mongodb-x.tgz"), hex);
  assert.equal(parsePublishedSha256(`${hex}  mongodb-y.tgz\n`, "mongodb-x.tgz"), null);
  assert.equal(parsePublishedSha256("<html>Not found</html>", "mongodb-x.tgz"), null);
  assert.equal(parsePublishedSha256("", "mongodb-x.tgz"), null);
});

test("assertArchiveHash > refuses unless the download equals the published AND the pinned hash", () => {
  const good = "b".repeat(64);
  const bad = "c".repeat(64);
  assert.doesNotThrow(() => assertArchiveHash({ actual: good, published: good, pinned: good }));
  assert.throws(() => assertArchiveHash({ actual: bad, published: good, pinned: good }), /MongoDB publishes/);
  assert.throws(() => assertArchiveHash({ actual: bad, published: bad, pinned: good }), /the script pins/);
  assert.throws(() => assertArchiveHash({ actual: good, published: null, pinned: good }), /published/);
  assert.throws(() => assertArchiveHash({ actual: good, published: good, pinned: undefined }), /pinned/);
});

test("sha256OfFile > hashes the bytes on disk", async (t) => {
  const file = path.join(tempDir(t), "archive.tgz");
  writeFileSync(file, "abc");
  assert.equal(
    await sha256OfFile(file),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});

test("fetchStrict > a redirect > is refused, not followed", async (t) => {
  let followed = false;
  const server = http.createServer((req, res) => {
    if (req.url === "/elsewhere") {
      followed = true;
      res.end("not the pinned origin");
      return;
    }
    if (req.url === "/ok") {
      res.end("fine");
      return;
    }
    res.writeHead(302, { location: "/elsewhere" });
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  await assert.rejects(fetchStrict(`${base}/archive.tgz`));
  assert.equal(followed, false);
  assert.equal(await (await fetchStrict(`${base}/ok`)).text(), "fine");
});

test("ensureMongod > a published hash that differs > never runs tar and leaves nothing", async (t) => {
  const dir = tempDir(t);
  const { bytes, archiveSha, mongodSha } = buildArchive(dir);
  const cacheRoot = path.join(dir, "cache");
  const fetcher = fakeFetch(bytes, "d".repeat(64));
  const tar = spyTar();
  await assert.rejects(
    ensureMongod(BUILD, {
      cacheRoot,
      fetchImpl: fetcher.impl,
      runTar: tar.run,
      archivePins: { [BUILD]: archiveSha },
      mongodPins: { [BUILD]: mongodSha },
      report: quiet,
    }),
    /MongoDB publishes/,
  );
  assert.deepEqual(tar.calls, []);
  assert.deepEqual(readdirSync(cacheRoot), []);
  assert.ok(fetcher.calls.every((call) => call.options.redirect === "error"));
});

test("ensureMongod > the published hash matches but the pin differs > never runs tar", async (t) => {
  const dir = tempDir(t);
  const { bytes, archiveSha, mongodSha } = buildArchive(dir);
  const cacheRoot = path.join(dir, "cache");
  const tar = spyTar();
  await assert.rejects(
    ensureMongod(BUILD, {
      cacheRoot,
      fetchImpl: fakeFetch(bytes, archiveSha).impl,
      runTar: tar.run,
      archivePins: { [BUILD]: "e".repeat(64) },
      mongodPins: { [BUILD]: mongodSha },
      report: quiet,
    }),
    /the script pins/,
  );
  assert.deepEqual(tar.calls, []);
  assert.deepEqual(readdirSync(cacheRoot), []);
});

test("ensureMongod > a download over the size cap > is refused before any hash or tar", async (t) => {
  const dir = tempDir(t);
  const { bytes, archiveSha, mongodSha } = buildArchive(dir);
  const cacheRoot = path.join(dir, "cache");
  const tar = spyTar();
  await assert.rejects(
    ensureMongod(BUILD, {
      cacheRoot,
      fetchImpl: fakeFetch(bytes, archiveSha).impl,
      runTar: tar.run,
      archivePins: { [BUILD]: archiveSha },
      mongodPins: { [BUILD]: mongodSha },
      maxBytes: 16,
      report: quiet,
    }),
    /larger than 16 bytes/,
  );
  assert.deepEqual(tar.calls, []);
  assert.deepEqual(readdirSync(cacheRoot), []);
});

test("ensureMongod > a streamed download one byte over the cap > is refused; one at the cap is kept", async (t) => {
  const dir = tempDir(t);
  const { bytes, archiveSha, mongodSha } = buildArchive(dir);
  const deps = (cacheRoot, maxBytes) => ({
    cacheRoot,
    // No Content-Length is declared, so only the streamed count can refuse.
    fetchImpl: fakeFetch(bytes, archiveSha).impl,
    archivePins: { [BUILD]: archiveSha },
    mongodPins: { [BUILD]: mongodSha },
    maxBytes,
    report: quiet,
  });
  const over = path.join(dir, "over");
  await assert.rejects(
    ensureMongod(BUILD, deps(over, bytes.length - 1)),
    new RegExp(`larger than ${bytes.length - 1} bytes`),
  );
  assert.deepEqual(readdirSync(over), []);
  const mongod = await ensureMongod(BUILD, deps(path.join(dir, "at"), bytes.length));
  assert.equal(sha(readFileSync(mongod)), mongodSha);
});

test("ensureMongod > verified archive > extracts only bin/mongod, then re-checks the cached binary on every run", async (t) => {
  const dir = tempDir(t);
  const { bytes, archiveSha, mongodSha } = buildArchive(dir);
  const cacheRoot = path.join(dir, "cache");
  const tar = spyTar();
  const fetcher = fakeFetch(bytes, archiveSha);
  const deps = {
    cacheRoot,
    fetchImpl: fetcher.impl,
    runTar: tar.run,
    archivePins: { [BUILD]: archiveSha },
    mongodPins: { [BUILD]: mongodSha },
    report: quiet,
  };

  const mongod = await ensureMongod(BUILD, deps);
  // Only the pinned https origin is read: the archive, then its .sha256.
  assert.deepEqual(
    fetcher.calls.map((call) => call.url),
    [`https://fastdl.mongodb.org/${BUILD}`, `https://fastdl.mongodb.org/${BUILD}.sha256`],
  );
  assert.equal(readFileSync(mongod, "utf8"), "fake mongod\n");
  assert.deepEqual(readdirSync(path.dirname(mongod)).sort(), ["SOURCE.txt", "mongod"]);
  assert.deepEqual(tar.calls[1].slice(-1), ["mongodb-test-1/bin/mongod"]);
  assert.deepEqual(readdirSync(cacheRoot), [MONGODB_VERSION]);
  // The cache folders this run made are this user's alone (mode 0o700).
  for (const folder of [cacheRoot, path.join(cacheRoot, MONGODB_VERSION), path.dirname(mongod)]) {
    assert.equal(statSync(folder).mode & 0o077, 0, folder);
  }

  // Second run: no download, the cached binary is verified.
  const noNetwork = async () => {
    throw new Error("must not download again");
  };
  assert.equal(await ensureMongod(BUILD, { ...deps, fetchImpl: noNetwork }), mongod);

  // A binary swapped in the cache is refused before it can run.
  writeFileSync(mongod, "planted\n");
  await assert.rejects(
    ensureMongod(BUILD, { ...deps, fetchImpl: noNetwork }),
    /cached mongod SHA-256/,
  );
});

test("ensureMongod > an extracted mongod that is not the pinned binary > is refused and not cached", async (t) => {
  const dir = tempDir(t);
  const { bytes, archiveSha } = buildArchive(dir);
  const cacheRoot = path.join(dir, "cache");
  await assert.rejects(
    ensureMongod(BUILD, {
      cacheRoot,
      fetchImpl: fakeFetch(bytes, archiveSha).impl,
      archivePins: { [BUILD]: archiveSha },
      mongodPins: { [BUILD]: "f".repeat(64) },
      report: quiet,
    }),
    /extracted mongod SHA-256/,
  );
  assert.equal(existsSync(path.join(cacheRoot, MONGODB_VERSION)), false);
});

test("assertPrivateDir > a cache folder others can write to > is refused", (t) => {
  const dir = tempDir(t);
  chmodSync(dir, 0o700);
  assert.doesNotThrow(() => assertPrivateDir(dir));
  chmodSync(dir, 0o777);
  assert.throws(() => assertPrivateDir(dir), /writable by other users/);
  chmodSync(dir, 0o770);
  assert.throws(() => assertPrivateDir(dir), /writable by other users/);
  chmodSync(dir, 0o700);
});

/**
 * Runs `fn` while `process.getuid` reports another user, so the ownership
 * checks can be tested by one user: the files on disk stay this user's.
 */
async function asAnotherUser(fn) {
  const realGetuid = process.getuid;
  const otherUid = realGetuid() + 1;
  process.getuid = () => otherUid;
  try {
    await fn();
  } finally {
    process.getuid = realGetuid;
  }
}

const noUid = typeof process.getuid !== "function";

test("assertPrivateDir > a folder another user owns > is refused", { skip: noUid }, async (t) => {
  const dir = tempDir(t);
  chmodSync(dir, 0o700);
  await asAnotherUser(() => {
    assert.throws(() => assertPrivateDir(dir), /belongs to another user/);
  });
  assert.doesNotThrow(() => assertPrivateDir(dir));
});

test("assertBinary > a mongod another user owns > is refused even with the pinned hash", { skip: noUid }, async (t) => {
  const file = path.join(tempDir(t), "mongod");
  writeFileSync(file, "fake mongod\n");
  const pin = sha("fake mongod\n");
  await asAnotherUser(() =>
    assert.rejects(assertBinary(file, pin, "the test mongod"), /the test mongod belongs to another user/),
  );
  await assertBinary(file, pin, "the test mongod");
});

test("ensureMongod > a download that does not finish in time > is aborted and leaves nothing", { timeout: 10_000 }, async (t) => {
  const cacheRoot = path.join(tempDir(t), "cache");
  const signals = [];
  // A server that never answers: only the time limit can end the request.
  const fetchImpl = (url, { signal }) => {
    signals.push(signal);
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  };
  await assert.rejects(
    ensureMongod(BUILD, {
      cacheRoot,
      fetchImpl,
      archivePins: { [BUILD]: "1".repeat(64) },
      mongodPins: { [BUILD]: "2".repeat(64) },
      downloadTimeoutMs: 50,
      report: quiet,
    }),
    (error) => error?.name === "TimeoutError",
  );
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, true);
  assert.deepEqual(readdirSync(cacheRoot), []);
});

test("ensureMongod > a world-writable cache root > is refused before any download", async (t) => {
  const cacheRoot = path.join(tempDir(t), "cache");
  mkdirSync(cacheRoot);
  chmodSync(cacheRoot, 0o777);
  const fetcher = fakeFetch(Buffer.from(""), "0".repeat(64));
  await assert.rejects(
    ensureMongod(BUILD, {
      cacheRoot,
      fetchImpl: fetcher.impl,
      archivePins: { [BUILD]: "1".repeat(64) },
      mongodPins: { [BUILD]: "2".repeat(64) },
      report: quiet,
    }),
    /writable by other users/,
  );
  assert.deepEqual(fetcher.calls, []);
  chmodSync(cacheRoot, 0o700);
});

/** Runs once with a verified archive, so the cache holds a good build. */
async function cachedBuild(t) {
  const dir = tempDir(t);
  const { bytes, archiveSha, mongodSha } = buildArchive(dir);
  const cacheRoot = path.join(dir, "cache");
  const deps = {
    cacheRoot,
    fetchImpl: fakeFetch(bytes, archiveSha).impl,
    archivePins: { [BUILD]: archiveSha },
    mongodPins: { [BUILD]: mongodSha },
    report: quiet,
  };
  const mongod = await ensureMongod(BUILD, deps);
  const noNetwork = async () => {
    throw new Error("must not download again");
  };
  return { dir, mongod, deps: { ...deps, fetchImpl: noNetwork } };
}

/** Asserts a refusal names the folder and says others can write to it. */
const refusesWritable = (dir) => (error) => {
  assert.match(error.message, /writable by other users/);
  assert.ok(error.message.includes(`${dir}"`), error.message);
  return true;
};

test("ensureMongod > a cached mongod that is a symlink > is refused even when its target has the pinned hash", async (t) => {
  const { dir, mongod, deps } = await cachedBuild(t);
  const target = path.join(dir, "elsewhere-mongod");
  writeFileSync(target, "fake mongod\n");
  rmSync(mongod);
  symlinkSync(target, mongod);
  await assert.rejects(ensureMongod(BUILD, deps), /cached mongod is not a regular file/);
});

test("ensureMongod > a cached version or build folder others can write to > is refused before the binary is used", async (t) => {
  const { mongod, deps } = await cachedBuild(t);
  const finalDir = path.dirname(mongod);
  const versionDir = path.dirname(finalDir);

  chmodSync(versionDir, 0o777);
  await assert.rejects(ensureMongod(BUILD, deps), refusesWritable(versionDir));
  chmodSync(versionDir, 0o700);

  chmodSync(finalDir, 0o777);
  await assert.rejects(ensureMongod(BUILD, deps), refusesWritable(finalDir));
  chmodSync(finalDir, 0o700);

  assert.equal(await ensureMongod(BUILD, deps), mongod);
});

test("ensureMongod > another run caches the build in a folder others can write to > is refused after the rename", async (t) => {
  const dir = tempDir(t);
  const { bytes, archiveSha, mongodSha } = buildArchive(dir);
  const cacheRoot = path.join(dir, "cache");
  const versionDir = path.join(cacheRoot, MONGODB_VERSION);
  const finalDir = path.join(versionDir, "mongodb-test");
  const fetcher = fakeFetch(bytes, archiveSha);
  // While this run downloads, a second run finishes first and leaves the
  // build folder writable by everyone.
  const racing = async (url, options) => {
    if (!url.endsWith(".sha256") && !existsSync(finalDir)) {
      mkdirSync(versionDir, { mode: 0o700 });
      mkdirSync(finalDir, { mode: 0o700 });
      writeFileSync(path.join(finalDir, "mongod"), "fake mongod\n");
      chmodSync(finalDir, 0o777);
    }
    return fetcher.impl(url, options);
  };
  await assert.rejects(
    ensureMongod(BUILD, {
      cacheRoot,
      fetchImpl: racing,
      archivePins: { [BUILD]: archiveSha },
      mongodPins: { [BUILD]: mongodSha },
      report: quiet,
    }),
    refusesWritable(finalDir),
  );
  chmodSync(finalDir, 0o700);
});

test("ensureMongod > another run caches a mongod that is not the pinned binary > is refused after the rename", async (t) => {
  const dir = tempDir(t);
  const { bytes, archiveSha, mongodSha } = buildArchive(dir);
  const cacheRoot = path.join(dir, "cache");
  const versionDir = path.join(cacheRoot, MONGODB_VERSION);
  const finalDir = path.join(versionDir, "mongodb-test");
  const fetcher = fakeFetch(bytes, archiveSha);
  const racing = async (url, options) => {
    if (!url.endsWith(".sha256") && !existsSync(finalDir)) {
      mkdirSync(versionDir, { mode: 0o700 });
      mkdirSync(finalDir, { mode: 0o700 });
      writeFileSync(path.join(finalDir, "mongod"), "planted\n");
    }
    return fetcher.impl(url, options);
  };
  await assert.rejects(
    ensureMongod(BUILD, {
      cacheRoot,
      fetchImpl: racing,
      archivePins: { [BUILD]: archiveSha },
      mongodPins: { [BUILD]: mongodSha },
      report: quiet,
    }),
    /cached mongod SHA-256/,
  );
});

test("ensureMongod > an archive with two <top>/bin/mongod entries > is refused and nothing is cached", async (t) => {
  const dir = tempDir(t);
  const { bytes, archiveSha, mongodSha } = buildArchive(dir, [
    "mongodb-test-1",
    "mongodb-test-2",
  ]);
  const cacheRoot = path.join(dir, "cache");
  const tar = spyTar();
  await assert.rejects(
    ensureMongod(BUILD, {
      cacheRoot,
      fetchImpl: fakeFetch(bytes, archiveSha).impl,
      runTar: tar.run,
      archivePins: { [BUILD]: archiveSha },
      mongodPins: { [BUILD]: mongodSha },
      report: quiet,
    }),
    /expected one <top>\/bin\/mongod entry, found 2/,
  );
  assert.deepEqual(tar.calls.map((args) => args[0]), ["-tzf"]);
  assert.deepEqual(readdirSync(cacheRoot), []);
});

test("ensureMongod > a declared Content-Length over the cap > is refused before the body is read", async (t) => {
  const cacheRoot = path.join(tempDir(t), "cache");
  let pulled = false;
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    const body = new ReadableStream(
      {
        pull(controller) {
          pulled = true;
          controller.enqueue(new Uint8Array(4));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(body, { headers: { "content-length": "1000" } });
  };
  await assert.rejects(
    ensureMongod(BUILD, {
      cacheRoot,
      fetchImpl,
      archivePins: { [BUILD]: "1".repeat(64) },
      mongodPins: { [BUILD]: "2".repeat(64) },
      maxBytes: 16,
      report: quiet,
    }),
    /larger than 16 bytes/,
  );
  assert.equal(pulled, false);
  assert.equal(calls.length, 1);
  assert.deepEqual(readdirSync(cacheRoot), []);
});

test("ensureMongod > a partial download left by a run that has ended > is swept; a live run's is kept", async (t) => {
  const dir = tempDir(t);
  const { bytes, archiveSha, mongodSha } = buildArchive(dir);
  const cacheRoot = path.join(dir, "cache");
  mkdirSync(cacheRoot, { mode: 0o700 });
  const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
  assert.ok(Number.isInteger(deadPid));
  const dead = `.download-${deadPid}-abandoned`;
  const live = `.download-${process.pid}-running`;
  for (const name of [dead, live]) {
    mkdirSync(path.join(cacheRoot, name));
    writeFileSync(path.join(cacheRoot, name, "mongodb-test.tgz"), "partial");
  }
  await assert.rejects(
    ensureMongod(BUILD, {
      cacheRoot,
      fetchImpl: fakeFetch(bytes, "d".repeat(64)).impl,
      archivePins: { [BUILD]: archiveSha },
      mongodPins: { [BUILD]: mongodSha },
      report: quiet,
    }),
    /MongoDB publishes/,
  );
  assert.deepEqual(readdirSync(cacheRoot), [live]);
});

test("ensureMongod > a build folder that holds no mongod > is refused before any download, with how to fix it", async (t) => {
  const cacheRoot = path.join(tempDir(t), "cache");
  const finalDir = path.join(cacheRoot, MONGODB_VERSION, "mongodb-test");
  mkdirSync(finalDir, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(finalDir, "SOURCE.txt"), "left by an earlier run\n");
  const fetcher = fakeFetch(Buffer.from(""), "0".repeat(64));
  await assert.rejects(
    ensureMongod(BUILD, {
      cacheRoot,
      fetchImpl: fetcher.impl,
      archivePins: { [BUILD]: "1".repeat(64) },
      mongodPins: { [BUILD]: "2".repeat(64) },
      report: quiet,
    }),
    (error) => {
      assert.ok(
        error.message.includes(`Delete ${finalDir} to download it again`),
        error.message,
      );
      return true;
    },
  );
  assert.deepEqual(fetcher.calls, []);
});

test("ensureMongod > another run leaves the build folder without a mongod during the download > says how to fix it", async (t) => {
  const dir = tempDir(t);
  const { bytes, archiveSha, mongodSha } = buildArchive(dir);
  const cacheRoot = path.join(dir, "cache");
  const versionDir = path.join(cacheRoot, MONGODB_VERSION);
  const finalDir = path.join(versionDir, "mongodb-test");
  const fetcher = fakeFetch(bytes, archiveSha);
  const racing = async (url, options) => {
    if (!url.endsWith(".sha256") && !existsSync(finalDir)) {
      mkdirSync(versionDir, { mode: 0o700 });
      mkdirSync(finalDir, { mode: 0o700 });
      writeFileSync(path.join(finalDir, "SOURCE.txt"), "a run cut short\n");
    }
    return fetcher.impl(url, options);
  };
  await assert.rejects(
    ensureMongod(BUILD, {
      cacheRoot,
      fetchImpl: racing,
      archivePins: { [BUILD]: archiveSha },
      mongodPins: { [BUILD]: mongodSha },
      report: quiet,
    }),
    (error) => {
      assert.ok(
        error.message.includes(`Delete ${finalDir} to download it again`),
        error.message,
      );
      return true;
    },
  );
  assert.deepEqual(readdirSync(cacheRoot), [MONGODB_VERSION]);
});

/** A child process stand-in: records kills and exits when killed. */
class FakeChild extends EventEmitter {
  exitCode = null;
  signalCode = null;
  kills = [];
  kill(signal) {
    this.kills.push(signal);
    this.signalCode = signal;
    queueMicrotask(() => this.emit("exit", null, signal));
    return true;
  }
}

test("startReplicaSet > the mongodb driver cannot be loaded > is refused before mongod is started", async (t) => {
  const dataDir = tempDir(t);
  const spawned = [];
  const spawnImpl = (...args) => {
    const child = new FakeChild();
    spawned.push({ args, child });
    return child;
  };
  const loadDriver = () => {
    throw new Error("Cannot find module 'mongodb'");
  };
  const outcome = await startReplicaSet("/nonexistent/mongod", dataDir, {
    spawnImpl,
    loadDriver,
  }).then(
    () => null,
    (error) => error,
  );
  // No mongod was started, so none can be left running.
  assert.deepEqual(
    spawned.map(({ args }) => args[0]),
    [],
  );
  assert.match(String(outcome?.message), /mongodb driver/);
});

/**
 * A stand-in for the `mongodb` driver: records every client and command.
 * `connect` decides how the start goes.
 */
function fakeDriver({ connect = async () => {} } = {}) {
  const clients = [];
  const commands = [];
  class MongoClient {
    constructor(uri, options) {
      this.uri = uri;
      this.options = options;
      this.closed = false;
      clients.push(this);
    }
    connect() {
      return connect();
    }
    db(name) {
      return {
        command: async (command) => {
          commands.push({ db: name, command });
          if (command.buildInfo) return { version: "8.3.7-fake" };
          if (command.hello) return { isWritablePrimary: true };
          return { ok: 1 };
        },
      };
    }
    async close() {
      this.closed = true;
    }
  }
  return { loadDriver: () => ({ MongoClient }), clients, commands };
}

/**
 * A spawn stand-in that records what was started and the SHA-256 of the file
 * at the moment it was started. With `exitAtOnce`, the child exits with code 1
 * right away, as a mongod that cannot start does.
 */
function spawnRecorder({ exitAtOnce = false } = {}) {
  const spawned = [];
  const spawnImpl = (file, args, options) => {
    const child = new FakeChild();
    spawned.push({
      file,
      args,
      options,
      child,
      sha: existsSync(file) ? sha(readFileSync(file)) : null,
    });
    if (exitAtOnce) {
      queueMicrotask(() => {
        child.exitCode = 1;
        child.emit("exit", 1, null);
      });
    }
    return child;
  };
  return { spawnImpl, spawned };
}

test("startReplicaSet > starts a private copy of the verified mongod, never the cached path", async (t) => {
  const { mongod, deps } = await cachedBuild(t);
  const pin = deps.mongodPins[BUILD];
  const dataDir = tempDir(t);
  const driver = fakeDriver();
  const recorder = spawnRecorder();
  const server = await startReplicaSet(mongod, dataDir, {
    mongodPin: pin,
    spawnImpl: recorder.spawnImpl,
    loadDriver: driver.loadDriver,
  });
  assert.equal(recorder.spawned.length, 1);
  const [{ file, sha: startedSha, child }] = recorder.spawned;
  // The copy lives in this run's own folder (mkdtemp, 0700), so a cache path
  // that goes through a symlink or another user's folder cannot be swapped
  // between the hash check and the start.
  assert.equal(file, path.join(dataDir, "mongod"));
  assert.notEqual(file, mongod);
  assert.equal(startedSha, pin);
  assert.equal(statSync(file).mode & 0o077, 0);
  // Planting another binary in the cache now changes nothing that runs.
  writeFileSync(mongod, "planted\n");
  assert.equal(sha(readFileSync(file)), pin);

  await stopReplicaSet(server);
  assert.deepEqual(child.kills, ["SIGTERM"]);
});

test("startReplicaSet > a mongod that is not the pinned binary > is refused and nothing is started", async (t) => {
  const dir = tempDir(t);
  const planted = path.join(dir, "mongod-planted");
  writeFileSync(planted, "planted\n");
  const dataDir = tempDir(t);
  const recorder = spawnRecorder();
  await assert.rejects(
    startReplicaSet(planted, dataDir, {
      mongodPin: sha("fake mongod\n"),
      spawnImpl: recorder.spawnImpl,
      loadDriver: fakeDriver().loadDriver,
    }),
    /SHA-256/,
  );
  assert.deepEqual(recorder.spawned, []);
});

test("startReplicaSet > a data folder others can write to, or one that already holds a mongod > is refused and nothing is started", async (t) => {
  const { mongod, deps } = await cachedBuild(t);
  const options = (recorder) => ({
    mongodPin: deps.mongodPins[BUILD],
    spawnImpl: recorder.spawnImpl,
    loadDriver: fakeDriver().loadDriver,
  });

  const shared = tempDir(t);
  chmodSync(shared, 0o777);
  const first = spawnRecorder();
  await assert.rejects(startReplicaSet(mongod, shared, options(first)), /writable by other users/);
  assert.deepEqual(first.spawned, []);
  chmodSync(shared, 0o700);

  // The copy is always a new file: one already there is never reused.
  const used = tempDir(t);
  writeFileSync(path.join(used, "mongod"), "fake mongod\n");
  const second = spawnRecorder();
  await assert.rejects(startReplicaSet(mongod, used, options(second)), { code: "EEXIST" });
  assert.deepEqual(second.spawned, []);
});

test("startReplicaSet > no pinned mongod hash > is refused and nothing is started", async (t) => {
  const { mongod } = await cachedBuild(t);
  const recorder = spawnRecorder();
  await assert.rejects(
    startReplicaSet(mongod, tempDir(t), {
      spawnImpl: recorder.spawnImpl,
      loadDriver: fakeDriver().loadDriver,
    }),
    /no SHA-256 is pinned/,
  );
  assert.deepEqual(recorder.spawned, []);
});

test("startReplicaSet > binds 127.0.0.1 only, and a start that fails stops mongod", async (t) => {
  const { mongod, deps } = await cachedBuild(t);
  const driver = fakeDriver({
    connect: async () => {
      throw new Error("connect ECONNREFUSED");
    },
  });
  const recorder = spawnRecorder();
  await assert.rejects(
    startReplicaSet(mongod, tempDir(t), {
      mongodPin: deps.mongodPins[BUILD],
      spawnImpl: recorder.spawnImpl,
      loadDriver: driver.loadDriver,
    }),
    /ECONNREFUSED/,
  );
  assert.equal(recorder.spawned.length, 1);
  const [{ args, child }] = recorder.spawned;
  // No auth, so it must never listen beyond loopback or on a unix socket.
  assert.equal(args.filter((arg) => arg.startsWith("--bind_ip")).length, 1);
  assert.equal(args[args.indexOf("--bind_ip") + 1], "127.0.0.1");
  assert.ok(args.includes("--nounixsocket"), args.join(" "));
  // main() has no server to stop yet, so startReplicaSet must stop it.
  assert.deepEqual(child.kills, ["SIGTERM"]);
  assert.ok(driver.clients.every((client) => client.closed));
  assert.ok(driver.clients.every((client) => client.uri.startsWith("mongodb://127.0.0.1:")));
});

test("startReplicaSet > mongod exits while starting > fails at once instead of waiting", { timeout: 10_000 }, async (t) => {
  const { mongod, deps } = await cachedBuild(t);
  const recorder = spawnRecorder({ exitAtOnce: true });
  await assert.rejects(
    startReplicaSet(mongod, tempDir(t), {
      mongodPin: deps.mongodPins[BUILD],
      spawnImpl: recorder.spawnImpl,
      // The driver never answers: only mongod's exit can end the start.
      loadDriver: fakeDriver({ connect: () => new Promise(() => {}) }).loadDriver,
    }),
    /mongod stopped while starting \(code 1/,
  );
  assert.deepEqual(recorder.spawned[0].child.kills, []);
});

test("startReplicaSet > a healthy start > initiates rs0 with this one 127.0.0.1 member", async (t) => {
  const { mongod, deps } = await cachedBuild(t);
  const driver = fakeDriver();
  const recorder = spawnRecorder();
  const server = await startReplicaSet(mongod, tempDir(t), {
    mongodPin: deps.mongodPins[BUILD],
    spawnImpl: recorder.spawnImpl,
    loadDriver: driver.loadDriver,
  });
  t.after(() => stopReplicaSet(server));
  assert.equal(server.version, "8.3.7-fake");
  const { args } = recorder.spawned[0];
  assert.equal(args[args.indexOf("--port") + 1], String(server.port));
  assert.equal(args[args.indexOf("--replSet") + 1], "rs0");
  // The 256 MB WiredTiger cache the header promises, not mongod's default.
  assert.equal(args[args.indexOf("--wiredTigerCacheSizeGB") + 1], "0.25");
  const initiate = driver.commands.find(({ command }) => command.replSetInitiate);
  assert.deepEqual(initiate, {
    db: "admin",
    command: {
      replSetInitiate: { _id: "rs0", members: [{ _id: 0, host: `127.0.0.1:${server.port}` }] },
    },
  });
});

test("waitForExit > a child that cannot be started > settles with the error instead of crashing", async () => {
  const child = new FakeChild();
  const settled = waitForExit(child);
  child.emit("error", Object.assign(new Error("spawn npm ENOENT"), { code: "ENOENT" }));
  const outcome = await settled;
  assert.equal(outcome.code, null);
  assert.match(outcome.error?.message, /ENOENT/);

  const exiting = new FakeChild();
  const exited = waitForExit(exiting);
  exiting.emit("exit", 3, null);
  assert.deepEqual(await exited, { code: 3, signal: null });
});

test("startReplicaSet > the copy is not the verified mongod (swapped while it was copied) > is refused and nothing is started", async (t) => {
  const { mongod, deps } = await cachedBuild(t);
  const recorder = spawnRecorder();
  // The cached file keeps the pinned bytes; only the copy differs. A check of
  // the cached file instead of the copy would start the swapped binary.
  const copyImpl = (_from, to) => writeFileSync(to, "swapped while copied\n");
  await assert.rejects(
    startReplicaSet(mongod, tempDir(t), {
      mongodPin: deps.mongodPins[BUILD],
      spawnImpl: recorder.spawnImpl,
      loadDriver: fakeDriver().loadDriver,
      copyImpl,
    }),
    /the copy of mongod SHA-256/,
  );
  assert.equal(sha(readFileSync(mongod)), deps.mongodPins[BUILD]);
  assert.deepEqual(recorder.spawned, []);
});

test("startReplicaSet > the copy cannot be run (a noexec temporary folder) > says to set TMPDIR", async (t) => {
  const { mongod, deps } = await cachedBuild(t);
  const spawnImpl = () => {
    const child = new FakeChild();
    queueMicrotask(() =>
      child.emit("error", Object.assign(new Error("spawn EACCES"), { code: "EACCES" })),
    );
    return child;
  };
  await assert.rejects(
    startReplicaSet(mongod, tempDir(t), {
      mongodPin: deps.mongodPins[BUILD],
      spawnImpl,
      loadDriver: fakeDriver({ connect: () => new Promise(() => {}) }).loadDriver,
    }),
    /EACCES\)\. .* mounted noexec: set TMPDIR/,
  );
});

test("ensureMongod > the caller aborts during a download that never answers > stops at once and leaves nothing", { timeout: 10_000 }, async (t) => {
  const cacheRoot = path.join(tempDir(t), "cache");
  const caller = new AbortController();
  // Only the caller's signal can end this request: the time limit is an hour.
  const fetchImpl = (_url, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      setTimeout(() => caller.abort(), 20);
    });
  const began = Date.now();
  await assert.rejects(
    ensureMongod(BUILD, {
      cacheRoot,
      fetchImpl,
      archivePins: { [BUILD]: "1".repeat(64) },
      mongodPins: { [BUILD]: "2".repeat(64) },
      downloadTimeoutMs: 60 * 60_000,
      signal: caller.signal,
      report: quiet,
    }),
    (error) => error?.name === "AbortError",
  );
  assert.ok(Date.now() - began < 5_000, "the abort must not wait for the time limit");
  assert.deepEqual(readdirSync(cacheRoot), []);
});

test("stopReplicaSet > a mongod that ignores SIGTERM > is killed with SIGKILL after the time limit", { timeout: 5_000 }, async () => {
  class IgnoresSigterm extends FakeChild {
    kill(signal) {
      this.kills.push(signal);
      if (signal === "SIGKILL") {
        this.signalCode = signal;
        queueMicrotask(() => this.emit("exit", null, signal));
      }
      return true;
    }
  }
  const child = new IgnoresSigterm();
  const reports = [];
  await stopReplicaSet(
    { child, exited: waitForExit(child) },
    { timeoutMs: 20, report: (message) => reports.push(message) },
  );
  assert.deepEqual(child.kills, ["SIGTERM", "SIGKILL"]);
  assert.deepEqual(reports, ["mongod stopped (code null, signal SIGKILL)"]);
});

const TESTS_PID = 4242;
const MONGOD_PID = 4141;
const RUN_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "exit"];
const FIXTURE_SPEC = "src/fixture/fixture.mongo.spec.ts";
const FIXTURE_E2E_SPEC = "test/fixture.e2e-spec.ts";
const RUNNER_URI = "mongodb://127.0.0.1:27999/?replicaSet=rs0";

/** A jest `--json` report with one spec file per entry: `[file, [status, name]...]`. */
function jestReport(...files) {
  return {
    testResults: files.map(([name, ...tests]) => ({
      name,
      assertionResults: tests.map(([status, fullName]) => ({ status, fullName })),
    })),
  };
}

/** The spec paths a stand-in was given after `--runTestsByPath`. */
function specsOf(args) {
  const at = args.indexOf("--runTestsByPath");
  return at === -1 ? [] : args.slice(at + 1);
}

/** What jest reports when each spec it was given ran one test that passed. */
function passedReportFor(args, cwd) {
  return jestReport(
    ...specsOf(args).map((spec) => [path.join(cwd, spec), ["passed", `${spec} > passes`]]),
  );
}

/**
 * `runMongoTests` with every outside effect faked. `testsExit` is how each
 * `npm` stand-in ends on its own ({ code, signal }; an array gives one per
 * run, in order), or null when it runs until it is signalled. Before it ends,
 * it writes its report where `--outputFile=` points, as jest does: `report`
 * (null: none; a function: called with the run's args and its index), or by
 * default one passed test in each spec it was given. `killImpl` records each
 * signal and delivers one sent to a run's group (-pid) to its stand-in. The
 * spec search finds FIXTURE_SPEC under src and no e2e spec.
 */
function runHarness(
  t,
  { testsExit = { code: 0, signal: null }, spawnError, report } = {},
) {
  const events = new EventEmitter();
  const tmpRoot = tempDir(t);
  const record = {
    ensure: [],
    start: [],
    spawned: [],
    kills: [],
    servers: [],
    searched: [],
    reports: [],
    warnings: [],
  };
  const deps = {
    buildPath: BUILD,
    mongodPin: "2".repeat(64),
    findSpecs: (apiDir) => {
      record.searched.push(apiDir);
      return { unit: [FIXTURE_SPEC], e2e: [], others: [] };
    },
    ensure: async (buildPath, options) => {
      record.ensure.push({ buildPath, options });
      return "/cache/mongod";
    },
    start: async (mongodPath, dataDir, options) => {
      record.start.push({ mongodPath, dataDir, options });
      const child = new FakeChild();
      child.pid = MONGOD_PID;
      const server = { child, exited: waitForExit(child), port: 27999, version: "8.3.7-fake" };
      record.servers.push(server);
      return server;
    },
    spawnImpl: (command, args, options) => {
      const index = record.spawned.length;
      const child = new FakeChild();
      child.pid = TESTS_PID + index;
      record.spawned.push({ command, args, options, child });
      const exit = Array.isArray(testsExit) ? testsExit[index] : testsExit;
      setImmediate(() => {
        if (spawnError) {
          child.emit("error", spawnError);
        } else if (exit) {
          const outputFile = args
            .find((arg) => arg.startsWith("--outputFile="))
            ?.slice("--outputFile=".length);
          const written =
            report === undefined
              ? passedReportFor(args, options.cwd)
              : typeof report === "function"
                ? report(args, index)
                : report;
          if (outputFile && written) writeFileSync(outputFile, JSON.stringify(written));
          child.exitCode = exit.code;
          child.signalCode = exit.signal;
          child.emit("exit", exit.code, exit.signal);
        }
      });
      return child;
    },
    killImpl: (pid, signal) => {
      record.kills.push({ pid, signal });
      const target = record.spawned.find(({ child }) => -child.pid === pid)?.child;
      if (target && target.exitCode === null && target.signalCode === null) {
        target.kill(signal);
      }
    },
    events,
    tmpRoot,
    apiDir: "/repo/apps/api",
    report: (message) => record.reports.push(message),
    warn: (message) => record.warnings.push(message),
    // The data folder stays on disk, as it did before the in-memory option, and
    // no RAM disk or /dev/shm folder is ever made or swept by a test that is
    // not about it. `env` is empty so a MONGO_TEST_STORAGE in the shell of
    // whoever runs the tests changes nothing.
    env: {},
    makeStorage: () => ({ medium: "disk", dbPath: null, where: null, release() {} }),
    sweepStorage: () => {},
  };
  return { deps, events, tmpRoot, record };
}

/** No handler is left on the process, and no data folder is left on disk. */
function assertCleanedUp({ events, tmpRoot }) {
  for (const name of RUN_SIGNALS) assert.equal(events.listenerCount(name), 0, name);
  assert.deepEqual(readdirSync(tmpRoot), []);
}

/** The path jest was told to write its `--json` report to. */
function reportFileOf(spawned) {
  return spawned.args
    .find((arg) => arg.startsWith("--outputFile="))
    ?.slice("--outputFile=".length);
}

/**
 * Settles once the runner has started a test run. Fails instead of waiting
 * for ever when the runner ends (or throws) before it starts one.
 */
async function untilTestsStart(run, running) {
  let ended = false;
  running.then(
    () => {
      ended = true;
    },
    () => {
      ended = true;
    },
  );
  while (run.record.spawned.length === 0) {
    if (ended) throw new Error("the runner ended before it started the tests");
    await new Promise(setImmediate);
  }
}

test("runMongoTests > the tests pass > runs npm test in apps/api in its own process group with the URI variables, then stops mongod and removes its data", async (t) => {
  const run = runHarness(t);
  assert.equal(await runMongoTests([], run.deps), 0);
  assert.equal(run.record.ensure[0].buildPath, BUILD);
  assert.equal(run.record.start[0].mongodPath, "/cache/mongod");
  assert.equal(run.record.start[0].options.mongodPin, "2".repeat(64));
  const { dataDir } = run.record.start[0];
  // Named for this runner's pid, so a later run can tell when it ended.
  assert.ok(
    dataDir.startsWith(path.join(run.tmpRoot, `gogocash-mongo-test-${process.pid}-`)),
    dataDir,
  );
  const [{ command, args, options }] = run.record.spawned;
  assert.equal(command, "npm");
  // With no paths: the specs findMongoSpecs takes in apps/api, by path, and
  // jest's report written into the run's own data folder.
  assert.deepEqual(run.record.searched, ["/repo/apps/api"]);
  assert.deepEqual(args, [
    "test",
    "--",
    "--no-watchman",
    "--json",
    `--outputFile=${path.join(dataDir, "jest-report.json")}`,
    "--runTestsByPath",
    FIXTURE_SPEC,
  ]);
  assert.equal(options.cwd, "/repo/apps/api");
  // Every family: *.mongo.integration.spec.ts read MONGO_TEST_URI,
  // *.mongo.spec.ts read QA_LOCAL_MONGO_URI, and the e2e specs MONGO_URI or
  // QA_LOCAL_MONGO_URI. The server is a replica set.
  assert.equal(options.env.MONGO_TEST_URI, RUNNER_URI);
  assert.equal(options.env.QA_LOCAL_MONGO_URI, RUNNER_URI);
  assert.equal(options.env.MONGO_URI, RUNNER_URI);
  assert.equal(
    options.env.MISSING_ORDERS_NATIVE_MONGO_URI,
    "mongodb://127.0.0.1:27999/missing_orders_native?replicaSet=rs0",
  );
  assert.equal(options.env.MONGO_REPLICA_SET, "1");
  // Its own group, so one signal reaches npm, jest and every jest worker.
  assert.equal(options.detached, true);
  // A SIGKILL to this runner alone reaches neither the tests nor mongod, so
  // the line names how to stop both.
  assert.ok(
    run.record.reports.some(
      (line) => line.includes(`kill -- -${TESTS_PID}`) && line.includes(`kill ${MONGOD_PID}`),
    ),
    "says how to stop the tests' group and mongod if this runner is killed",
  );
  assert.deepEqual(run.record.servers[0].child.kills, ["SIGTERM"]);
  assert.deepEqual(run.record.kills, []);
  assert.deepEqual(run.record.warnings, []);
  assertCleanedUp(run);
});

test("runMongoTests > JEST_TEST_NAME_PATTERN and no spec path > returns 1 before anything is downloaded or started", async (t) => {
  const run = runHarness(t);
  run.deps.env = { JEST_TEST_NAME_PATTERN: "only-one" };
  assert.equal(await runMongoTests([], run.deps), 1);
  assert.deepEqual(run.record.ensure, []);
  assert.deepEqual(run.record.spawned, []);
  assert.match(run.record.warnings.join("\n"), /JEST_TEST_NAME_PATTERN/);
  assertCleanedUp(run);
});

test("runMongoTests > JEST_TEST_NAME_PATTERN and a spec path > passes it to jest and still runs", async (t) => {
  const spec = "src/admin/member-merge/member-merge-write.mongo.integration.spec.ts";
  const run = runHarness(t);
  run.deps.apiDir = writeTree(t, { [spec]: "process.env.MONGO_TEST_URI;\n" });
  run.deps.env = { JEST_TEST_NAME_PATTERN: "replays member-merge" };
  assert.equal(await runMongoTests([spec], run.deps), 0);
  const [spawned] = run.record.spawned;
  const patternAt = spawned.args.indexOf("--testNamePattern");
  assert.equal(spawned.args[patternAt + 1], "replays member-merge");
  assert.ok(spawned.args.includes(spec));
  assertCleanedUp(run);
});

test("runMongoTests > spec paths given > are passed to npm test by path, and nothing is searched", async (t) => {
  const spec = "src/admin/member-merge/member-merge-write.mongo.integration.spec.ts";
  const run = runHarness(t);
  run.deps.apiDir = writeTree(t, { [spec]: "process.env.MONGO_TEST_URI;\n" });
  assert.equal(await runMongoTests([spec], run.deps), 0);
  const [spawned] = run.record.spawned;
  // By path: jest drops a pattern that matches nothing without a word.
  assert.deepEqual(spawned.args, [
    "test",
    "--",
    "--no-watchman",
    "--json",
    `--outputFile=${reportFileOf(spawned)}`,
    "--runTestsByPath",
    spec,
  ]);
  assert.deepEqual(run.record.searched, []);
  assertCleanedUp(run);
});

test("runMongoTests > a path that is not a spec file (a typo) > returns 1 before anything is downloaded or started", async (t) => {
  const run = runHarness(t);
  run.deps.apiDir = writeTree(t, {
    "src/withdraw/cut-money.mongo.spec.ts": "process.env.QA_LOCAL_MONGO_URI;\n",
  });
  const typo = "src/admin/rewards/reward-lists.mongo.spec.ts";
  assert.equal(
    await runMongoTests(["src/withdraw/cut-money.mongo.spec.ts", typo], run.deps),
    1,
  );
  assert.deepEqual(run.record.ensure, []);
  assert.deepEqual(run.record.start, []);
  assert.deepEqual(run.record.spawned, []);
  assert.match(run.record.warnings.join("\n"), new RegExp(`${typo.replaceAll(".", "\\.")}.*no such file`));
  assertCleanedUp(run);
});

test("runMongoTests > an e2e spec given next to a src spec > runs each through its own jest set-up, both judged", async (t) => {
  const run = runHarness(t);
  run.deps.apiDir = writeTree(t, {
    "src/withdraw/cut-money.mongo.spec.ts": "process.env.QA_LOCAL_MONGO_URI;\n",
    "test/withdraw-balance.e2e-spec.ts": "process.env.QA_LOCAL_MONGO_URI;\n",
  });
  assert.equal(
    await runMongoTests(
      ["src/withdraw/cut-money.mongo.spec.ts", "test/withdraw-balance.e2e-spec.ts"],
      run.deps,
    ),
    0,
  );
  const [unit, e2e] = run.record.spawned;
  assert.equal(run.record.spawned.length, 2);
  assert.deepEqual(unit.args, [
    "test",
    "--",
    "--no-watchman",
    "--json",
    `--outputFile=${reportFileOf(unit)}`,
    "--runTestsByPath",
    "src/withdraw/cut-money.mongo.spec.ts",
  ]);
  // test/jest-e2e.json through its own script; bounded like `npm test`.
  assert.deepEqual(e2e.args, [
    "run",
    "test:e2e",
    "--",
    "--no-watchman",
    "--json",
    `--outputFile=${reportFileOf(e2e)}`,
    "--maxWorkers=2",
    "--runTestsByPath",
    "test/withdraw-balance.e2e-spec.ts",
  ]);
  assert.notEqual(reportFileOf(unit), reportFileOf(e2e));
  for (const { options } of [unit, e2e]) {
    assert.equal(options.cwd, run.deps.apiDir);
    assert.equal(options.detached, true);
    assert.equal(options.env.MONGO_URI, RUNNER_URI);
    assert.equal(options.env.QA_LOCAL_MONGO_URI, RUNNER_URI);
    assert.equal(options.env.MONGO_REPLICA_SET, "1");
  }
  // One server for both runs, stopped once.
  assert.equal(run.record.start.length, 1);
  assert.deepEqual(run.record.servers[0].child.kills, ["SIGTERM"]);
  assertCleanedUp(run);
});

test("runMongoTests > no paths > runs the e2e specs that read a URI variable after the src ones", async (t) => {
  const run = runHarness(t);
  run.deps.findSpecs = () => ({
    unit: [FIXTURE_SPEC],
    e2e: [FIXTURE_E2E_SPEC],
    others: ["test/app.e2e-spec.ts"],
  });
  assert.equal(await runMongoTests([], run.deps), 0);
  assert.deepEqual(
    run.record.spawned.map(({ args }) => [args.slice(0, 2), specsOf(args)]),
    [
      [["test", "--"], [FIXTURE_SPEC]],
      [["run", "test:e2e"], [FIXTURE_E2E_SPEC]],
    ],
  );
  assert.match(run.record.reports.join("\n"), /not run.*test\/app\.e2e-spec\.ts/s);
  assertCleanedUp(run);
});

test("runMongoTests > the first of two runs fails > the second still runs, and the first failure is the exit code", async (t) => {
  const run = runHarness(t, {
    testsExit: [
      { code: 1, signal: null },
      { code: 0, signal: null },
    ],
  });
  run.deps.findSpecs = () => ({ unit: [FIXTURE_SPEC], e2e: [FIXTURE_E2E_SPEC], others: [] });
  assert.equal(await runMongoTests([], run.deps), 1);
  assert.equal(run.record.spawned.length, 2);
  assertCleanedUp(run);
});

test("runMongoTests > a signal during the first of two runs > never starts the second, and returns 130", async (t) => {
  const run = runHarness(t, { testsExit: null });
  run.deps.findSpecs = () => ({ unit: [FIXTURE_SPEC], e2e: [FIXTURE_E2E_SPEC], others: [] });
  const running = runMongoTests([], run.deps);
  await untilTestsStart(run, running);
  run.events.emit("SIGINT", "SIGINT");
  assert.equal(await running, 130);
  assert.equal(run.record.spawned.length, 1);
  assert.deepEqual(run.record.kills[0], { pid: -TESTS_PID, signal: "SIGINT" });
  assertCleanedUp(run);
});

test("runMongoTests > apps/api reached through a link > a spec jest reports by its real path counts as run", async (t) => {
  const spec = "src/withdraw/cut-money.mongo.spec.ts";
  const real = writeTree(t, { [spec]: "process.env.QA_LOCAL_MONGO_URI;\n" });
  const linked = path.join(tempDir(t), "api-link");
  symlinkSync(real, linked);
  // jest resolves its rootDir and cwd to real paths, and names files so.
  const run = runHarness(t, {
    report: jestReport([
      path.join(realpathSync(real), spec),
      ["passed", "cut-money > passes"],
    ]),
  });
  run.deps.apiDir = linked;
  run.deps.findSpecs = () => ({ unit: [spec], e2e: [], others: [] });
  for (const argv of [[spec], []]) {
    run.record.warnings.length = 0;
    assert.equal(await runMongoTests(argv, run.deps), 0, JSON.stringify(argv));
    assert.deepEqual(run.record.warnings, []);
  }
  assertCleanedUp(run);
});

test("runMongoTests > a spec it asked for is missing from jest's report > fails with 1 and names it", async (t) => {
  for (const argv of [[], [FIXTURE_SPEC]]) {
    const run = runHarness(t, {
      // jest ran another file, and never the one it was given.
      report: jestReport([`/repo/apps/api/src/other/other.mongo.spec.ts`, ["passed", "other > passes"]]),
    });
    if (argv.length > 0) {
      run.deps.apiDir = writeTree(t, { [FIXTURE_SPEC]: "process.env.QA_LOCAL_MONGO_URI;\n" });
    }
    assert.equal(await runMongoTests(argv, run.deps), 1, JSON.stringify(argv));
    assert.match(
      run.record.warnings.join("\n"),
      /FAIL: src\/fixture\/fixture\.mongo\.spec\.ts did not run/,
      JSON.stringify(argv),
    );
    assertCleanedUp(run);
  }
});

test("testEnv > sets the three URI variables, the missing-orders specs' own database and MONGO_REPLICA_SET over the caller's, and keeps the rest", () => {
  assert.deepEqual(URI_VARIABLES, ["MONGO_TEST_URI", "QA_LOCAL_MONGO_URI", "MONGO_URI"]);
  const env = testEnv(RUNNER_URI, {
    PATH: "/usr/bin",
    QA_LOCAL_MONGO_URI: "mongodb://127.0.0.1:27017/mine",
    MONGO_TEST_URI: "mongodb://127.0.0.1:27018/mine",
    // The API's own database variable, which the e2e specs read: a value
    // from the caller's shell never reaches a spec.
    MONGO_URI: "mongodb+srv://someone.example.net/production",
    // The missing-orders specs drop the database this names in afterAll,
    // with no loopback check: the caller's value never reaches them.
    MISSING_ORDERS_NATIVE_MONGO_URI: "mongodb+srv://someone.example.net/production",
    MONGO_REPLICA_SET: "0",
  });
  assert.deepEqual(env, {
    PATH: "/usr/bin",
    QA_LOCAL_MONGO_URI: RUNNER_URI,
    MONGO_TEST_URI: RUNNER_URI,
    MONGO_URI: RUNNER_URI,
    // A database of its own on the runner's server, so the drop reaches
    // no other spec's data.
    MISSING_ORDERS_NATIVE_MONGO_URI: "mongodb://127.0.0.1:27999/missing_orders_native?replicaSet=rs0",
    MONGO_REPLICA_SET: "1",
  });
});

/** Writes `files` ({ relative path: text }) under a new temporary folder. */
function writeTree(t, files) {
  const root = tempDir(t);
  for (const [relative, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    writeFileSync(path.join(root, relative), text);
  }
  return root;
}

test("a change to the shared Jest setup selects every MongoDB shard spec", (t) => {
  const root = writeTree(t, {
    [`apps/api/${FIXTURE_SPEC}`]: "process.env.QA_LOCAL_MONGO_URI;\n",
    [`apps/api/${FIXTURE_E2E_SPEC}`]: "process.env.QA_LOCAL_MONGO_URI;\n",
  });
  const helper = "scripts/api-jest-specs.mjs";
  const plan = buildPlan({
    apiDir: path.join(root, "apps/api"),
    mode: "affected",
    shards: 1,
    changed: { files: [helper] },
  });
  assert.deepEqual(plan.selected.map(({ spec }) => spec), [FIXTURE_SPEC, FIXTURE_E2E_SPEC]);
  assert.equal(plan.fullList[0]?.file, helper);
});

test("findMongoSpecs > takes the specs of the three families that read a URI variable, by path, and lists the rest", (t) => {
  const apiDir = writeTree(t, {
    "src/merge/write.mongo.integration.spec.ts":
      "const uri = process.env.MONGO_TEST_URI;\n",
    "src/rewards/list.mongo.spec.ts":
      "const base = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);\n",
    // Walked after src/rewards/, sorted before it ("." < "/").
    "src/rewards.mongo.spec.ts": "process.env['QA_LOCAL_MONGO_URI'];\n",
    // MONGO_URI is set too, so a spec that reads only it runs.
    "src/brand/switch.mongo.spec.ts": "const uri = process.env.MONGO_URI;\n",
    "src/orders/native.mongo.spec.ts":
      "const uri = process.env.MISSING_ORDERS_NATIVE_MONGO_URI;\n",
    "src/orders/look-alike.mongo.spec.ts":
      "const uri = process.env.QA_LOCAL_MONGO_URI_SPARE;\n",
    "src/orders/unit.spec.ts": "const uri = process.env.QA_LOCAL_MONGO_URI;\n",
    "src/orders/list.mongo.spec.tsx": "process.env.QA_LOCAL_MONGO_URI;\n",
    "src/node_modules/pkg/vendored.mongo.spec.ts":
      "process.env.QA_LOCAL_MONGO_URI;\n",
    // The e2e family: apps/api/test, `npm run test:e2e`.
    "test/withdraw-balance.e2e-spec.ts":
      "const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);\n",
    "test/payout-parity.e2e-spec.ts": "const MONGO_URI = process.env.MONGO_URI;\n",
    "test/app.e2e-spec.ts": "import { AppModule } from './../src/app.module';\n",
    "test/e2e.mongo.spec.ts": "process.env.QA_LOCAL_MONGO_URI;\n",
    "test/jest-e2e.json": '{ "testRegex": ".e2e-spec.ts$" }\n',
  });
  assert.deepEqual(findMongoSpecs(apiDir), {
    unit: [
      "src/brand/switch.mongo.spec.ts",
      "src/merge/write.mongo.integration.spec.ts",
      "src/rewards.mongo.spec.ts",
      "src/rewards/list.mongo.spec.ts",
    ],
    e2e: ["test/payout-parity.e2e-spec.ts", "test/withdraw-balance.e2e-spec.ts"],
    others: [
      "src/orders/look-alike.mongo.spec.ts",
      "src/orders/native.mongo.spec.ts",
      "test/app.e2e-spec.ts",
    ],
  });
});

test("findMongoSpecs > an apps/api with no test folder > finds the src families only", (t) => {
  const apiDir = writeTree(t, {
    "src/rewards/list.mongo.spec.ts": "process.env.QA_LOCAL_MONGO_URI;\n",
  });
  assert.deepEqual(findMongoSpecs(apiDir), {
    unit: ["src/rewards/list.mongo.spec.ts"],
    e2e: [],
    others: [],
  });
});

test("pickSpecs > each path given must be an existing spec file of one jest set-up in apps/api", (t) => {
  const apiDir = writeTree(t, {
    "src/withdraw/cut-money.mongo.spec.ts": "process.env.QA_LOCAL_MONGO_URI;\n",
    "src/withdraw/cut-money.ts": "export {};\n",
    "src/admin/rewards/reward-list.mongo.spec.ts": "process.env.QA_LOCAL_MONGO_URI;\n",
    "test/withdraw-balance.e2e-spec.ts": "process.env.QA_LOCAL_MONGO_URI;\n",
    "test/jest-e2e.json": "{}\n",
    // A folder whose name starts like src, and a test/ helper that is not
    // an e2e spec: neither jest set-up takes them.
    "srcx/withdraw/cut-money.mongo.spec.ts": "process.env.QA_LOCAL_MONGO_URI;\n",
    "test/helper.ts": "export {};\n",
    "package.json": "{}\n",
  });
  // A src spec goes to `npm test`, a test/ e2e spec to `npm run test:e2e`;
  // an absolute path is made relative, and a repeat is dropped.
  assert.deepEqual(
    pickSpecs(
      [
        "src/withdraw/cut-money.mongo.spec.ts",
        "test/withdraw-balance.e2e-spec.ts",
        path.join(apiDir, "src/admin/rewards/reward-list.mongo.spec.ts"),
        "./src/withdraw/cut-money.mongo.spec.ts",
      ],
      apiDir,
    ),
    {
      unit: [
        "src/withdraw/cut-money.mongo.spec.ts",
        "src/admin/rewards/reward-list.mongo.spec.ts",
      ],
      e2e: ["test/withdraw-balance.e2e-spec.ts"],
    },
  );
  // One letter wrong: refused, never left for jest to drop without a word.
  assert.throws(
    () =>
      pickSpecs(
        ["src/withdraw/cut-money.mongo.spec.ts", "src/admin/rewards/reward-lists.mongo.spec.ts"],
        apiDir,
      ),
    /src\/admin\/rewards\/reward-lists\.mongo\.spec\.ts.*no such file/,
  );
  // Another checkout's spec, given by path or through a link in src: jest
  // here would not run it, or would run it from the other checkout.
  const elsewhere = writeTree(t, {
    "src/withdraw/cut-money.mongo.spec.ts": "process.env.QA_LOCAL_MONGO_URI;\n",
  });
  const otherSpec = path.join(elsewhere, "src/withdraw/cut-money.mongo.spec.ts");
  symlinkSync(otherSpec, path.join(apiDir, "src/linked.mongo.spec.ts"));
  // A folder whose name ends like a spec file.
  mkdirSync(path.join(apiDir, "src/folder.mongo.spec.ts"));
  for (const refused of [
    "src/withdraw/cut-money.ts",
    "src/withdraw",
    "src/folder.mongo.spec.ts",
    "test/jest-e2e.json",
    "srcx/withdraw/cut-money.mongo.spec.ts",
    "test/helper.ts",
    "package.json",
    otherSpec,
    path.relative(apiDir, otherSpec),
    "src/linked.mongo.spec.ts",
  ]) {
    assert.throws(() => pickSpecs([refused], apiDir), /^Error: refused: /, refused);
  }
  // jest options are not passed on: the runner takes spec paths only.
  assert.throws(
    () => pickSpecs(["-t", "cuts", "src/withdraw/cut-money.mongo.spec.ts"], apiDir),
    /-t.*spec file paths only/,
  );
});

test("runMongoTests > no spec reads a URI variable > returns 1 before anything is downloaded or started", async (t) => {
  const run = runHarness(t);
  run.deps.findSpecs = () => ({ unit: [], e2e: [], others: ["src/orders/native.mongo.spec.ts"] });
  assert.equal(await runMongoTests([], run.deps), 1);
  // `--runTestsByPath` with no path would run every spec in apps/api.
  assert.deepEqual(run.record.ensure, []);
  assert.deepEqual(run.record.start, []);
  assert.deepEqual(run.record.spawned, []);
  assert.match(run.record.warnings.join("\n"), /no real-Mongo spec/);
  assertCleanedUp(run);
});

test("runMongoTests > specs that read no URI variable > are named as not run", async (t) => {
  const run = runHarness(t);
  run.deps.findSpecs = () => ({
    unit: [FIXTURE_SPEC],
    e2e: [],
    others: ["src/orders/native.mongo.spec.ts"],
  });
  assert.equal(await runMongoTests([], run.deps), 0);
  assert.match(run.record.reports.join("\n"), /not run.*src\/orders\/native\.mongo\.spec\.ts/s);
});

test("runMongoTests > only e2e specs read a URI variable > runs npm run test:e2e alone", async (t) => {
  const run = runHarness(t);
  run.deps.findSpecs = () => ({ unit: [], e2e: [FIXTURE_E2E_SPEC], others: [] });
  assert.equal(await runMongoTests([], run.deps), 0);
  assert.deepEqual(
    run.record.spawned.map(({ args }) => args.slice(0, 2)),
    [["run", "test:e2e"]],
  );
  assertCleanedUp(run);
});

test("runMongoTests > a spec that ran no test > fails with 1 and names it and the variable it reads", async (t) => {
  const apiDir = writeTree(t, {
    "src/orders/native.mongo.spec.ts":
      "const uri = process.env.OTHER_NATIVE_MONGO_URI;\n" +
      "const ok = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);\n",
    [FIXTURE_SPEC]: "process.env.QA_LOCAL_MONGO_URI;\n",
  });
  // One spec file ran and one ran none: only the skipped file fails the run.
  const run = runHarness(t, {
    report: jestReport(
      [path.join(apiDir, FIXTURE_SPEC), ["passed", "fixture > passes"]],
      [
        path.join(apiDir, "src/orders/native.mongo.spec.ts"),
        ["pending", "native > one"],
        ["pending", "native > two"],
      ],
    ),
  });
  run.deps.apiDir = apiDir;
  assert.equal(await runMongoTests([], run.deps), 1);
  const warnings = run.record.warnings.join("\n");
  assert.match(warnings, /src\/orders\/native\.mongo\.spec\.ts ran no test/);
  // The hint names what the spec reads that this runner does not set.
  assert.match(warnings, /OTHER_NATIVE_MONGO_URI/);
  assert.doesNotMatch(warnings, /reads[^\n]*QA_LOCAL_MONGO_URI\b/);
  assert.deepEqual(run.record.servers[0].child.kills, ["SIGTERM"]);
  assertCleanedUp(run);
});

test("runMongoTests > the hint > names a variable read in the bracket form, and never one the runner sets", async (t) => {
  const spec = "src/legacy/standalone.mongo.spec.ts";
  const apiDir = writeTree(t, {
    // Either quote, and spaces inside the brackets.
    [spec]:
      "const uri = process.env['QA_LOCAL_MONGO_STANDALONE_URI'];\n" +
      'const also = process.env[ "MONGO_URI" ];\n' +
      // Set by the runner too, to a database of its own.
      "const native = process.env.MISSING_ORDERS_NATIVE_MONGO_URI;\n",
  });
  const run = runHarness(t, {
    report: jestReport([path.join(apiDir, spec), ["pending", "standalone > one"]]),
  });
  run.deps.apiDir = apiDir;
  run.deps.findSpecs = () => ({ unit: [spec], e2e: [], others: [] });
  assert.equal(await runMongoTests([], run.deps), 1);
  const warnings = run.record.warnings.join("\n");
  assert.match(
    warnings,
    /standalone\.mongo\.spec\.ts ran no test \(it reads QA_LOCAL_MONGO_STANDALONE_URI, which this runner does not set\)/,
  );
  assertCleanedUp(run);
});

test("runMongoTests > every selected spec skipped, or none ran > fails with 1", async (t) => {
  for (const report of [
    jestReport([`/repo/apps/api/${FIXTURE_SPEC}`, ["pending", "fixture > skipped"]]),
    jestReport([`/repo/apps/api/${FIXTURE_SPEC}`, ["todo", "fixture > later"]]),
    jestReport(),
  ]) {
    const run = runHarness(t, { report });
    assert.equal(await runMongoTests([], run.deps), 1, JSON.stringify(report));
    assert.notEqual(run.record.warnings.length, 0);
    assertCleanedUp(run);
  }
});

test("runMongoTests > jest wrote no report, or one that is not jest's > fails with 1", async (t) => {
  for (const report of [null, { numTotalTests: 3 }]) {
    const run = runHarness(t, { report });
    assert.equal(await runMongoTests([], run.deps), 1);
    assert.match(run.record.warnings.join("\n"), /report/);
    assertCleanedUp(run);
  }
});

test("runMongoTests > a test skipped inside a spec that ran > passes, and the test is named", async (t) => {
  const run = runHarness(t, {
    report: jestReport([
      `/repo/apps/api/${FIXTURE_SPEC}`,
      ["passed", "fixture > passes"],
      ["pending", "fixture > needs a fast TTL monitor"],
    ]),
  });
  assert.equal(await runMongoTests([], run.deps), 0);
  assert.match(run.record.warnings.join("\n"), /needs a fast TTL monitor/);
});

test("summarizeJestReport > counts what ran, and a file with no test run is skipped, or failed when jest says it failed to run", () => {
  const report = jestReport(
    ["/a.mongo.spec.ts", ["passed", "a > one"], ["failed", "a > two"], ["pending", "a > three"]],
    ["/b.mongo.spec.ts", ["pending", "b > one"], ["todo", "b > two"]],
    ["/c.mongo.spec.ts"],
    ["/d.mongo.spec.ts"],
  );
  // jest 30's entry for a suite that threw before any test ran.
  report.testResults[3].status = "failed";
  assert.deepEqual(summarizeJestReport(report), {
    ran: 2,
    failed: 1,
    files: ["/a.mongo.spec.ts", "/b.mongo.spec.ts", "/c.mongo.spec.ts", "/d.mongo.spec.ts"],
    skippedFiles: ["/b.mongo.spec.ts", "/c.mongo.spec.ts"],
    failedFiles: ["/d.mongo.spec.ts"],
    skippedTests: [{ file: "/a.mongo.spec.ts", name: "a > three" }],
  });
  assert.throws(() => summarizeJestReport({}), /no testResults list/);
  assert.throws(() => summarizeJestReport(null), /no testResults list/);
  assert.throws(() => summarizeJestReport({ testResults: {} }), /no testResults list/);
});

/** The pid of a process that has already ended. */
function endedPid() {
  const pid = spawnSync(process.execPath, ["-e", ""]).pid;
  assert.ok(Number.isInteger(pid));
  return pid;
}

test("sweepAbandonedDataDirs > removes a data folder whose run ended; keeps a live run's, a running mongod's, a link and other names", (t) => {
  const tmpRoot = tempDir(t);
  const ended = endedPid();
  const left = `gogocash-mongo-test-${ended}-left`;
  const live = `gogocash-mongo-test-${process.pid}-live`;
  const busy = `gogocash-mongo-test-${ended}-busy`;
  const link = `gogocash-mongo-test-${ended}-link`;
  const other = `other-mongo-test-${ended}-left`;
  for (const name of [left, live, busy, other]) {
    mkdirSync(path.join(tmpRoot, name, "db"), { recursive: true });
    writeFileSync(path.join(tmpRoot, name, "mongod"), "a copy of mongod\n");
  }
  // mongod writes its pid here while it runs; this one still runs.
  writeFileSync(path.join(tmpRoot, busy, "db", "mongod.lock"), `${process.pid}\n`);
  // A clean stop empties it; a killed mongod leaves a pid that has ended.
  writeFileSync(path.join(tmpRoot, left, "db", "mongod.lock"), `${ended}\n`);
  const target = tempDir(t);
  writeFileSync(path.join(target, "keep.txt"), "not the runner's\n");
  symlinkSync(target, path.join(tmpRoot, link));
  const reports = [];
  const warnings = [];
  sweepAbandonedDataDirs(tmpRoot, {
    report: (message) => reports.push(message),
    warn: (message) => warnings.push(message),
  });
  assert.deepEqual(readdirSync(tmpRoot).sort(), [busy, link, live, other].sort());
  assert.ok(existsSync(path.join(target, "keep.txt")));
  assert.match(reports.join("\n"), new RegExp(left));
  assert.match(warnings.join("\n"), new RegExp(`${busy}.*kill ${process.pid}`));
});

test("sweepAbandonedDataDirs > another user's data folder > is kept", { skip: noUid }, async (t) => {
  const tmpRoot = tempDir(t);
  const name = `gogocash-mongo-test-${endedPid()}-theirs`;
  mkdirSync(path.join(tmpRoot, name));
  await asAnotherUser(() => sweepAbandonedDataDirs(tmpRoot, { report: quiet, warn: quiet }));
  assert.deepEqual(readdirSync(tmpRoot), [name]);
  sweepAbandonedDataDirs(tmpRoot, { report: quiet, warn: quiet });
  assert.deepEqual(readdirSync(tmpRoot), []);
});

test("runMongoTests > a data folder left by a run that ended (a SIGKILL) > is removed before this run", async (t) => {
  const run = runHarness(t);
  const left = `gogocash-mongo-test-${endedPid()}-left`;
  mkdirSync(path.join(run.tmpRoot, left, "db"), { recursive: true });
  writeFileSync(path.join(run.tmpRoot, left, "mongod"), "a copy of mongod\n");
  run.deps.ensure = async () => {
    // Swept at the start, before the download.
    assert.equal(existsSync(path.join(run.tmpRoot, left)), false);
    return "/cache/mongod";
  };
  assert.equal(await runMongoTests([], run.deps), 0);
  assertCleanedUp(run);
});

test("runMongoTests > the tests fail > returns their exit code, still stops mongod and removes its data", async (t) => {
  const run = runHarness(t, { testsExit: { code: 3, signal: null } });
  assert.equal(await runMongoTests([], run.deps), 3);
  assert.deepEqual(run.record.servers[0].child.kills, ["SIGTERM"]);
  assertCleanedUp(run);
});

test("runMongoTests > a run in which a test failed > still names a spec file that ran no test, and keeps jest's exit code", async (t) => {
  // A change that makes a money spec skip, in a run that is red anyway (a
  // spec already failing on main, as #5418 and #5419 did).
  const skipping = "src/rewards/list.mongo.spec.ts";
  const apiDir = writeTree(t, {
    [FIXTURE_SPEC]: "process.env.QA_LOCAL_MONGO_URI;\n",
    [skipping]: "const uri = process.env.QA_LOCAL_MONGO_URI_RENAMED;\n",
  });
  for (const code of [1, 3]) {
    const run = runHarness(t, {
      testsExit: { code, signal: null },
      report: jestReport(
        [path.join(apiDir, FIXTURE_SPEC), ["passed", "fixture > passes"], ["failed", "fixture > fails on main"]],
        [path.join(apiDir, skipping), ["pending", "list > pays"]],
      ),
    });
    run.deps.apiDir = apiDir;
    run.deps.findSpecs = () => ({ unit: [FIXTURE_SPEC, skipping], e2e: [], others: [] });
    assert.equal(await runMongoTests([], run.deps), code, `jest exited ${code}`);
    assert.match(
      run.record.warnings.join("\n"),
      /FAIL: src\/rewards\/list\.mongo\.spec\.ts ran no test \(it reads QA_LOCAL_MONGO_URI_RENAMED, which this runner does not set\)/,
      `jest exited ${code}`,
    );
    assertCleanedUp(run);
  }
});

test("runMongoTests > two runs that each hold a spec that ran no test > names both, and the first failure's code is the exit code", async (t) => {
  const unitSkip = "src/rewards/list.mongo.spec.ts";
  const e2eSkip = "test/payout.e2e-spec.ts";
  const apiDir = writeTree(t, {
    [FIXTURE_SPEC]: "process.env.QA_LOCAL_MONGO_URI;\n",
    [unitSkip]: "process.env.QA_LOCAL_MONGO_URI;\n",
    [FIXTURE_E2E_SPEC]: "process.env.MONGO_URI;\n",
    [e2eSkip]: "process.env.MONGO_URI;\n",
  });
  const run = runHarness(t, {
    testsExit: [
      { code: 3, signal: null },
      { code: 0, signal: null },
    ],
    report: (args, index) =>
      index === 0
        ? jestReport(
            [path.join(apiDir, FIXTURE_SPEC), ["failed", "fixture > fails"]],
            [path.join(apiDir, unitSkip), ["pending", "list > pays"]],
          )
        : jestReport(
            [path.join(apiDir, FIXTURE_E2E_SPEC), ["passed", "e2e > passes"]],
            [path.join(apiDir, e2eSkip), ["pending", "payout > pays"]],
          ),
  });
  run.deps.apiDir = apiDir;
  run.deps.findSpecs = () => ({
    unit: [FIXTURE_SPEC, unitSkip],
    e2e: [FIXTURE_E2E_SPEC, e2eSkip],
    others: [],
  });
  assert.equal(await runMongoTests([], run.deps), 3);
  const warnings = run.record.warnings.join("\n");
  assert.match(warnings, /FAIL: src\/rewards\/list\.mongo\.spec\.ts ran no test/);
  assert.match(warnings, /FAIL: test\/payout\.e2e-spec\.ts ran no test/);
  assertCleanedUp(run);
});

test("runMongoTests > a spec file that failed to run > is named as failed, never as one that ran no test", async (t) => {
  const broken = "src/orders/broken.mongo.spec.ts";
  const apiDir = writeTree(t, {
    [FIXTURE_SPEC]: "process.env.QA_LOCAL_MONGO_URI;\n",
    [broken]: "process.env.QA_LOCAL_MONGO_URI;\nprocess.env.OTHER_MONGO_URI;\n",
  });
  // What jest 30 writes for a suite that threw before any test ran (an
  // import or compile error): status "failed", and no test in it.
  const report = {
    testResults: [
      {
        name: path.join(apiDir, FIXTURE_SPEC),
        status: "passed",
        assertionResults: [{ status: "passed", fullName: "fixture > passes" }],
      },
      {
        name: path.join(apiDir, broken),
        status: "failed",
        message: "Test suite failed to run",
        assertionResults: [],
      },
    ],
  };
  // jest exits 1 on it; a report that holds it fails the run even with 0.
  for (const code of [1, 0]) {
    const run = runHarness(t, { testsExit: { code, signal: null }, report });
    run.deps.apiDir = apiDir;
    run.deps.findSpecs = () => ({ unit: [FIXTURE_SPEC, broken], e2e: [], others: [] });
    assert.equal(await runMongoTests([], run.deps), 1, `jest exited ${code}`);
    const warnings = run.record.warnings.join("\n");
    assert.match(warnings, /FAIL: src\/orders\/broken\.mongo\.spec\.ts failed to run/, `jest exited ${code}`);
    assert.doesNotMatch(warnings, /ran no test/, `jest exited ${code}`);
    assertCleanedUp(run);
  }
});

test("runMongoTests > jest fails before it writes a report > keeps its exit code and says nothing shows which specs ran", async (t) => {
  const run = runHarness(t, { testsExit: { code: 2, signal: null }, report: null });
  assert.equal(await runMongoTests([], run.deps), 2);
  assert.match(run.record.warnings.join("\n"), /npm test exited 2 and jest wrote no report/);
  assertCleanedUp(run);
});

test("runMongoTests > a run in which a test failed and every spec file ran > keeps jest's code, and the summary counts the failed test", async (t) => {
  const run = runHarness(t, {
    testsExit: { code: 1, signal: null },
    report: jestReport([
      `/repo/apps/api/${FIXTURE_SPEC}`,
      ["passed", "fixture > passes"],
      ["failed", "fixture > fails"],
    ]),
  });
  assert.equal(await runMongoTests([], run.deps), 1);
  assert.match(run.record.reports.join("\n"), /every spec file ran a test: 2 ran \(1 failed\)/);
  assert.deepEqual(run.record.warnings, []);
  assertCleanedUp(run);
});

test("runMongoTests > npm cannot be started > returns 1, still stops mongod and removes its data", async (t) => {
  const spawnError = Object.assign(new Error("spawn npm ENOENT"), { code: "ENOENT" });
  const run = runHarness(t, { spawnError });
  assert.equal(await runMongoTests([], run.deps), 1);
  assert.deepEqual(run.record.servers[0].child.kills, ["SIGTERM"]);
  assertCleanedUp(run);
});

test("runMongoTests > npm is killed by a signal the runner did not send > returns 130 and stops the rest of its group", async (t) => {
  const run = runHarness(t, { testsExit: { code: null, signal: "SIGKILL" } });
  assert.equal(await runMongoTests([], run.deps), 130);
  // npm is gone, but the jest workers it started are not.
  assert.deepEqual(run.record.kills, [{ pid: -TESTS_PID, signal: "SIGTERM" }]);
  assert.deepEqual(run.record.servers[0].child.kills, ["SIGTERM"]);
  assertCleanedUp(run);
});

test("runMongoTests > a signal while the tests run > goes to their whole process group, then returns 130", async (t) => {
  const run = runHarness(t, { testsExit: null });
  const running = runMongoTests([], run.deps);
  await untilTestsStart(run, running);
  run.events.emit("SIGTERM", "SIGTERM");
  assert.equal(await running, 130);
  assert.deepEqual(run.record.kills[0], { pid: -TESTS_PID, signal: "SIGTERM" });
  assert.deepEqual(run.record.spawned[0].child.kills, ["SIGTERM"]);
  assert.deepEqual(run.record.servers[0].child.kills, ["SIGTERM"]);
  assertCleanedUp(run);
});

test("runMongoTests > a signal during the download > aborts it, returns 130 and starts nothing", async (t) => {
  const run = runHarness(t);
  run.deps.ensure = (_buildPath, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      setImmediate(() => run.events.emit("SIGINT", "SIGINT"));
    });
  assert.equal(await runMongoTests([], run.deps), 130);
  assert.deepEqual(run.record.start, []);
  assert.deepEqual(run.record.spawned, []);
  assertCleanedUp(run);
});

test("runMongoTests > a signal as the download finishes > returns 130 before mongod is started", async (t) => {
  const run = runHarness(t);
  run.deps.ensure = async () => {
    run.events.emit("SIGINT", "SIGINT");
    return "/cache/mongod";
  };
  assert.equal(await runMongoTests([], run.deps), 130);
  assert.deepEqual(run.record.start, []);
  assert.deepEqual(run.record.spawned, []);
  assertCleanedUp(run);
});

test("runMongoTests > a signal while mongod starts > returns 130 before the tests, stops mongod and removes its data", async (t) => {
  const run = runHarness(t);
  const start = run.deps.start;
  run.deps.start = async (...args) => {
    run.events.emit("SIGINT", "SIGINT");
    return start(...args);
  };
  assert.equal(await runMongoTests([], run.deps), 130);
  assert.deepEqual(run.record.spawned, []);
  assert.deepEqual(run.record.servers[0].child.kills, ["SIGTERM"]);
  assertCleanedUp(run);
});

test("runMongoTests > mongod cannot be started > the error reaches the caller and the data folder is removed", async (t) => {
  const run = runHarness(t);
  run.deps.start = async () => {
    throw new Error("mongod stopped while starting (code 1, signal null)");
  };
  await assert.rejects(runMongoTests([], run.deps), /mongod stopped while starting/);
  assert.deepEqual(run.record.spawned, []);
  assertCleanedUp(run);
});

test("runMongoTests > the runner exits before its cleanup runs > kills the tests' group and mongod, and removes the data folder", async (t) => {
  const run = runHarness(t, { testsExit: null });
  const running = runMongoTests([], run.deps);
  await untilTestsStart(run, running);
  // What `process.on("exit")` sees when the runner dies before `finally`.
  run.events.emit("exit", 1);
  assert.deepEqual(run.record.kills[0], { pid: -TESTS_PID, signal: "SIGKILL" });
  assert.deepEqual(run.record.servers[0].child.kills, ["SIGKILL"]);
  assert.deepEqual(readdirSync(run.tmpRoot), []);
  assert.equal(await running, 130);
  assertCleanedUp(run);
});

/** True while `pid` runs; a zombie (exited, not yet reaped) counts as gone. */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return error?.code === "EPERM";
  }
  if (process.platform === "linux") {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
      return state !== "Z";
    } catch {
      return false;
    }
  }
  const ps = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  const state = String(ps.stdout ?? "").trim();
  return state !== "" && !state.startsWith("Z");
}

async function waitFor(check, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test("runMongoTests > a signal sent only to the runner > stops the processes npm started too, not only npm", { skip: process.platform === "win32", timeout: 30_000 }, async (t) => {
  const run = runHarness(t, { testsExit: null });
  const pidFile = path.join(tempDir(t), "worker.pid");
  // A stand-in for npm that starts a long-lived child, as jest starts its
  // workers, and writes the child's pid once it runs.
  const standIn = [
    'const { spawn } = require("node:child_process");',
    'const { renameSync, writeFileSync } = require("node:fs");',
    'const worker = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
    `writeFileSync(${JSON.stringify(`${pidFile}.tmp`)}, String(worker.pid));`,
    `renameSync(${JSON.stringify(`${pidFile}.tmp`)}, ${JSON.stringify(pidFile)});`,
    "setInterval(() => {}, 1000);",
  ].join("\n");
  const children = [];
  run.deps.apiDir = path.dirname(pidFile);
  run.deps.spawnImpl = (_command, _args, options) => {
    const child = spawn(process.execPath, ["-e", standIn], { ...options, stdio: "ignore" });
    children.push(child);
    return child;
  };
  // The real kill: the signal must reach the worker through the process group.
  delete run.deps.killImpl;
  let workerPid;
  t.after(() => {
    for (const pid of [workerPid, ...children.map((child) => child.pid)]) {
      try {
        if (pid) process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
  });

  const running = runMongoTests([], run.deps);
  await waitFor(() => existsSync(pidFile), 15_000, "the stand-in's worker");
  workerPid = Number(readFileSync(pidFile, "utf8"));
  assert.ok(isRunning(workerPid));
  run.events.emit("SIGTERM", "SIGTERM");
  assert.equal(await running, 130);
  await waitFor(() => !isRunning(workerPid), 5_000, `worker ${workerPid} to stop`);
  assertCleanedUp(run);
});

// ---------------------------------------------------------------------------
// #6769 item 8: the test mongod keeps its data in memory.
//
// Every collection and index of every registered model is a WiredTiger table
// created on disk, one at a time, so one recorded app boot costs seconds on a
// disk and past the 60 s budget with twelve boots on one mongod; the same boot
// on a RAM disk takes a fraction of a second. These tests pin the option, each
// way it falls back to disk, and that nothing it makes is left behind.
// ---------------------------------------------------------------------------
const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
const TMPFS_MAGIC = 0x01021994;
const EXT4_MAGIC = 0xef53;
/** `ram://<sectors>`: the RAM disk the runner asks hdiutil for, in 512-byte sectors. */
const SECTORS = MEMORY_STORAGE_BYTES / 512;
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A data folder named as `runMongoTests` names it, for the runner `pid`. */
function namedDataDir(t, pid = process.pid) {
  const dir = path.join(tempDir(t), `gogocash-mongo-test-${pid}-AbC123`);
  mkdirSync(dir, { mode: 0o700 });
  return dir;
}

/** `statfs` as a file system of `type` with `freeBytes` available reports it. */
function statfsOf(type, freeBytes) {
  return () => ({
    type,
    bsize: 4096,
    blocks: (2 * freeBytes) / 4096,
    bfree: freeBytes / 4096,
    bavail: freeBytes / 4096,
  });
}

/** The data storage a test asked for, with every outside effect faked. */
function storageWith(dataDir, extra = {}) {
  const reports = [];
  const warnings = [];
  const options = {
    mode: "memory",
    totalMemory: 64 * GIB,
    run: () => assert.fail("no program was expected to run"),
    statfs: () => assert.fail("no file system was expected to be read"),
    report: (message) => reports.push(message),
    warn: (message) => warnings.push(message),
    ...extra,
  };
  return { storage: createDataStorage(dataDir, options), reports, warnings };
}

/** What a storage that is on disk looks like: the caller makes `<data folder>/db` as it always did. */
function assertOnDisk(storage) {
  assert.deepEqual(
    { medium: storage.medium, dbPath: storage.dbPath, where: storage.where },
    { medium: "disk", dbPath: null, where: null },
  );
}

test("storageMode > unset, empty, memory or disk > is read; any other value is refused, naming the two", () => {
  assert.equal(STORAGE_VARIABLE, "MONGO_TEST_STORAGE");
  assert.equal(storageMode({}), "memory");
  assert.equal(storageMode({ [STORAGE_VARIABLE]: "" }), "memory");
  assert.equal(storageMode({ [STORAGE_VARIABLE]: "memory" }), "memory");
  assert.equal(storageMode({ [STORAGE_VARIABLE]: "disk" }), "disk");
  assert.equal(storageMode({ [STORAGE_VARIABLE]: " disk " }), "disk");
  // A typo must not quietly give the other storage.
  for (const value of ["ram", "Disk", "0", "false", "memory,disk"]) {
    assert.throws(
      () => storageMode({ [STORAGE_VARIABLE]: value }),
      (error) => {
        assert.match(error.message, /^refused: MONGO_TEST_STORAGE=/);
        assert.ok(error.message.includes(value), error.message);
        assert.match(error.message, /"memory" or "disk"/);
        return true;
      },
    );
  }
});

test("reportDir > unset or empty is null; an existing absolute folder is kept; anything else is refused (#6768)", (t) => {
  assert.equal(REPORT_DIR_VARIABLE, "MONGO_TEST_REPORT_DIR");
  assert.equal(reportDir({}), null);
  assert.equal(reportDir({ [REPORT_DIR_VARIABLE]: "" }), null);
  assert.equal(reportDir({ [REPORT_DIR_VARIABLE]: "  " }), null);
  const dir = tempDir(t);
  assert.equal(reportDir({ [REPORT_DIR_VARIABLE]: dir }), dir);
  const file = path.join(dir, "a-file");
  writeFileSync(file, "x");
  // A typo must not quietly drop the reports a caller asked for.
  for (const [value, why] of [
    ["reports", /give an absolute path/],
    ["./reports", /give an absolute path/],
    [path.join(dir, "missing"), /no such folder; make it first/],
    [file, /is not a folder/],
  ]) {
    assert.throws(
      () => reportDir({ [REPORT_DIR_VARIABLE]: value }),
      (error) => {
        assert.match(error.message, /^refused: MONGO_TEST_REPORT_DIR=/);
        assert.match(error.message, why);
        return true;
      },
    );
  }
});

test("runMongoTests > MONGO_TEST_REPORT_DIR > keeps a copy of jest's report, from a passing and a failing run, and still removes the data folder (#6768)", async (t) => {
  for (const testsExit of [
    { code: 0, signal: null },
    { code: 1, signal: null },
  ]) {
    const run = runHarness(t, { testsExit });
    const keep = tempDir(t);
    run.deps.env = { [REPORT_DIR_VARIABLE]: keep };
    assert.equal(await runMongoTests([], run.deps), testsExit.code);
    const kept = path.join(keep, "jest-report.json");
    assert.deepEqual(
      JSON.parse(readFileSync(kept, "utf8")),
      passedReportFor(run.record.spawned[0].args, "/repo/apps/api"),
      "the copy is the report jest wrote",
    );
    assert.deepEqual(readdirSync(keep), ["jest-report.json"]);
    assert.ok(run.record.reports.includes(`kept jest's report as ${kept}`), run.record.reports.join("\n"));
    // The report itself still goes with the data folder.
    assertCleanedUp(run);
  }
});

test("runMongoTests > MONGO_TEST_REPORT_DIR unset > keeps no copy (#6768)", async (t) => {
  const run = runHarness(t);
  assert.equal(await runMongoTests([], run.deps), 0);
  assert.ok(!run.record.reports.some((line) => line.startsWith("kept jest's report")), run.record.reports.join("\n"));
  assertCleanedUp(run);
});

test("runMongoTests > a MONGO_TEST_REPORT_DIR that is not an existing absolute folder > is refused before anything is downloaded or started (#6768)", async (t) => {
  const run = runHarness(t);
  run.deps.env = { [REPORT_DIR_VARIABLE]: "relative/reports" };
  assert.equal(await runMongoTests([], run.deps), 1);
  assert.deepEqual(run.record.ensure, []);
  assert.deepEqual(run.record.start, []);
  assert.deepEqual(run.record.spawned, []);
  assert.ok(
    run.record.warnings.some((line) => line.startsWith("refused: MONGO_TEST_REPORT_DIR=relative/reports")),
    run.record.warnings.join("\n"),
  );
  assertCleanedUp(run);
});

test("MEMORY_STORAGE_BYTES > is whole 512-byte sectors, and leaves MongoDB's index-build floor free", () => {
  // MongoDB 8.3.7 refuses an index build with under 524288000 bytes free
  // ("OutOfDiskSpace: available disk space of N bytes is less than required
  // minimum of 524288000"), and one recorded app boot is hundreds of index
  // builds: a folder of a few hundred MB fails them all.
  assert.equal(MEMORY_STORAGE_BYTES % 512, 0);
  assert.ok(MEMORY_STORAGE_BYTES >= 524_288_000 + 256 * MIB, String(MEMORY_STORAGE_BYTES));
});

test("MEMORY_STORAGE_FULL_BYTES > is whole sectors, and leaves the floor and twice the measured peak of the full run free", () => {
  // 18 Nov 2026: the 277 real-MongoDB spec files peaked at 413954048 bytes in one mongod, and the
  // specs leave their databases behind, so the room above the floor has to cover that run growing.
  assert.equal(MEMORY_STORAGE_FULL_BYTES % 512, 0);
  assert.ok(MEMORY_STORAGE_FULL_BYTES > MEMORY_STORAGE_BYTES);
  assert.ok(MEMORY_STORAGE_FULL_BYTES >= 524_288_000 + 2 * 413_954_048, String(MEMORY_STORAGE_FULL_BYTES));
});

test("createDataStorage > MONGO_TEST_STORAGE=disk > keeps the data on disk and looks at no memory, no disk and no program", (t) => {
  const { storage, reports, warnings } = storageWith(namedDataDir(t), { mode: "disk", platform: "darwin" });
  assertOnDisk(storage);
  assert.equal(reports.length, 1);
  assert.match(reports[0], /on disk \(MONGO_TEST_STORAGE=disk\)/);
  assert.deepEqual(warnings, []);
  storage.release();
});

test("createDataStorage > Linux with room in /dev/shm > keeps the data in a private folder there, and release removes it", (t) => {
  const dataDir = namedDataDir(t);
  const shmRoot = tempDir(t);
  const { storage, reports, warnings } = storageWith(dataDir, {
    platform: "linux",
    shmRoot,
    statfs: statfsOf(TMPFS_MAGIC, 2 * GIB),
  });
  const folder = path.join(shmRoot, path.basename(dataDir));
  assert.equal(storage.medium, "memory");
  assert.equal(storage.dbPath, path.join(folder, "db"));
  assert.equal(storage.where, folder);
  // Named for this run, so a later run can tell when it ended; private to this user.
  assert.equal(statSync(folder).mode & 0o077, 0);
  assert.equal(statSync(storage.dbPath).isDirectory(), true);
  assert.equal(reports.length, 1);
  assert.match(reports[0], /the data folder is in memory: /);
  assert.deepEqual(warnings, []);
  writeFileSync(path.join(storage.dbPath, "collection.wt"), "data");
  storage.release();
  assert.equal(existsSync(folder), false);
  // A second release (the exit handler after `finally`) is harmless.
  storage.release();
  assert.deepEqual(warnings, []);
});

for (const [why, options, reason] of [
  ["it is not a tmpfs", { statfs: statfsOf(EXT4_MAGIC, 4 * GIB) }, (shm) => `${shm} is not a tmpfs`],
  [
    "it has too little room",
    { statfs: statfsOf(TMPFS_MAGIC, 64 * MIB) },
    (shm) => `${shm} has 64 MB free, the data folder needs ${MEMORY_STORAGE_BYTES / MIB} MB`,
  ],
  [
    "it cannot be read",
    {
      statfs: () => {
        throw Object.assign(new Error("ENOENT: no such file or directory, statfs"), { code: "ENOENT" });
      },
    },
    (shm) => `${shm} cannot be used: ENOENT`,
  ],
  ["a folder cannot be made in it", { shmRoot: "a file, not a folder" }, (shm) => `${shm} cannot be used: ENOTDIR`],
  ["the machine has too little memory", { totalMemory: 2 * GIB }, () => "2048 MB of memory"],
]) {
  test(`createDataStorage > Linux, and ${why} > falls back to disk with one line that says why, and makes nothing`, (t) => {
    const shmRoot = tempDir(t);
    const resolved = { ...options };
    if (resolved.shmRoot === "a file, not a folder") {
      resolved.shmRoot = path.join(shmRoot, "a-file");
      writeFileSync(resolved.shmRoot, "not a folder\n");
    }
    const named = resolved.shmRoot ?? shmRoot;
    const { storage, reports, warnings } = storageWith(namedDataDir(t), {
      platform: "linux",
      shmRoot,
      statfs: statfsOf(TMPFS_MAGIC, 2 * GIB),
      ...resolved,
    });
    assertOnDisk(storage);
    assert.equal(reports.length, 1);
    assert.match(reports[0], /^the data folder is on disk, not in memory: /);
    assert.match(reports[0], new RegExp(escapeRegExp(reason(named))));
    assert.deepEqual(warnings, []);
    assert.deepEqual(readdirSync(shmRoot).filter((name) => name !== "a-file"), []);
    storage.release();
  });
}

for (const name of ["-force", "x", "gogocash-mongo-test-abc-AbC123", "gogocash-mongo-test-12-", "gogocash-mongo-test-12-a b", "gogocash-mongo-test-12-a;b"]) {
  test(`createDataStorage > a data folder named ${JSON.stringify(name)}, which this runner does not give > falls back to disk before any program runs`, (t) => {
    // The name goes to diskutil as an argument, and a later run reads the
    // runner's pid from it, so only the runner's own names are taken.
    const dir = path.join(tempDir(t), name);
    mkdirSync(dir);
    const { storage, reports } = storageWith(dir, { platform: "darwin" });
    assertOnDisk(storage);
    assert.match(reports[0], /^the data folder is on disk, not in memory: the data folder's name /);
  });
}

for (const sizeBytes of [0, -512, 1000, 512.5]) {
  test(`createDataStorage > a size of ${sizeBytes} bytes, which is not whole 512-byte sectors > falls back to disk before any program runs`, (t) => {
    const { storage, reports } = storageWith(namedDataDir(t), { platform: "darwin", sizeBytes });
    assertOnDisk(storage);
    assert.match(reports[0], /not in memory: .*512-byte sectors/);
  });
}

test("createDataStorage > a platform with no in-memory storage > falls back to disk, naming the platform", (t) => {
  const { storage, reports } = storageWith(namedDataDir(t), { platform: "win32" });
  assertOnDisk(storage);
  assert.match(reports[0], /not in memory: .*win32/);
});

/**
 * Stands in for hdiutil, diskutil and plutil, and keeps the list of attached
 * images the way `hdiutil info -plist` reports it, so a test can read what is
 * left attached. `on` replaces a program's answer by its first two words
 * ("hdiutil attach"): a function that returns the output or throws, and
 * returns undefined to leave the answer to the stand-in.
 */
function fakeMac(t, { uid = 501, device = "/dev/disk7", on = {} } = {}) {
  const mountRoot = tempDir(t);
  const world = { images: [], calls: [], busy: false, uid, device };
  const run = (command, args = [], options = {}) => {
    world.calls.push([command, ...args].join(" "));
    const verb = `${command} ${args[0] ?? ""}`.trim();
    if (on[verb]) {
      const answer = on[verb](world, args, options);
      if (answer !== undefined) return answer;
    }
    if (verb === "hdiutil attach") {
      world.images.push({
        "image-path": args[2],
        "owner-uid": uid,
        "system-entities": [{ "dev-entry": device }],
      });
      // The device, then padding and a tab, as the real one prints it; the
      // deprecation warning goes to stderr, which `run` does not return.
      return `${device}          \t\t\n`;
    }
    if (verb === "hdiutil info") return "<plist version=\"1.0\"></plist>";
    if (command === "plutil") {
      assert.deepEqual(args, ["-convert", "json", "-o", "-", "-"]);
      assert.equal(options.input, "<plist version=\"1.0\"></plist>");
      return JSON.stringify({ images: world.images });
    }
    if (verb === "diskutil erasevolume") {
      const [, type, name, dev] = args;
      assert.equal(type, "HFS+");
      const image = world.images.find((entry) => entry["system-entities"].some((e) => e["dev-entry"] === dev));
      const mount = path.join(mountRoot, name);
      mkdirSync(mount);
      image["system-entities"][0]["mount-point"] = mount;
      return `Finished erase on ${dev}\n`;
    }
    if (verb === "hdiutil detach") {
      const force = args[1] === "-force";
      const dev = args.at(-1);
      if (world.busy && !force) {
        throw Object.assign(new Error(`hdiutil: couldn't unmount "${dev}" - Resource busy`), { status: 16 });
      }
      const at = world.images.findIndex((entry) => entry["system-entities"].some((e) => e["dev-entry"] === dev));
      if (at === -1) throw new Error(`hdiutil: no such device ${dev}`);
      const mount = world.images[at]["system-entities"][0]["mount-point"];
      if (mount) rmSync(mount, { recursive: true, force: true });
      world.images.splice(at, 1);
      return `"${dev}" ejected.\n`;
    }
    throw new Error(`unexpected program: ${[command, ...args].join(" ")}`);
  };
  return { run, world, mountRoot };
}

/** The calls a fake macOS saw, without the plutil conversions that follow each `hdiutil info`. */
const programCalls = (mac) => mac.world.calls.filter((call) => !call.startsWith("plutil "));

function macStorage(t, mac, extra = {}) {
  const dataDir = namedDataDir(t);
  return {
    dataDir,
    name: path.basename(dataDir),
    ...storageWith(dataDir, { platform: "darwin", run: mac.run, uid: mac.world.uid, ...extra }),
  };
}

test("createDataStorage > macOS > attaches a RAM disk, checks it is that disk, formats it, keeps the data in a private folder on it, and release detaches it", (t) => {
  const mac = fakeMac(t);
  const { storage, name, reports, warnings } = macStorage(t, mac);
  // The device is erased only after hdiutil itself lists it as the RAM disk
  // that was asked for.
  assert.deepEqual(programCalls(mac), [
    `hdiutil attach -nomount ram://${SECTORS}`,
    "hdiutil info -plist",
    `diskutil erasevolume HFS+ ${name} /dev/disk7`,
    "hdiutil info -plist",
  ]);
  const mount = path.join(mac.mountRoot, name);
  assert.equal(storage.medium, "memory");
  assert.equal(storage.dbPath, path.join(mount, "db"));
  assert.equal(statSync(storage.dbPath).mode & 0o077, 0);
  assert.equal(reports.length, 1);
  assert.match(reports[0], /the data folder is in memory: .*RAM disk \/dev\/disk7/);
  assert.deepEqual(warnings, []);

  storage.release();
  assert.equal(programCalls(mac).at(-1), "hdiutil detach /dev/disk7");
  assert.deepEqual(mac.world.images, []);
  assert.equal(existsSync(mount), false);
  // Twice is harmless: no second detach.
  const calls = mac.world.calls.length;
  storage.release();
  assert.equal(mac.world.calls.length, calls);
  assert.deepEqual(warnings, []);
});

test("createDataStorage > macOS, the volume is busy > release detaches it by force instead", (t) => {
  const mac = fakeMac(t);
  const { storage, warnings } = macStorage(t, mac);
  mac.world.busy = true;
  storage.release();
  assert.deepEqual(programCalls(mac).slice(-2), ["hdiutil detach /dev/disk7", "hdiutil detach -force /dev/disk7"]);
  assert.deepEqual(mac.world.images, []);
  assert.deepEqual(warnings, []);
});

test("createDataStorage > macOS, a RAM disk that cannot be detached > release warns once with the command to run, and never throws", (t) => {
  const mac = fakeMac(t, {
    on: {
      "hdiutil detach": () => {
        throw new Error("hdiutil: detach failed");
      },
    },
  });
  const { storage, warnings } = macStorage(t, mac);
  storage.release();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /hdiutil detach -force \/dev\/disk7/);
  const calls = mac.world.calls.length;
  storage.release();
  assert.equal(mac.world.calls.length, calls, "a second release does not try again");
  assert.equal(warnings.length, 1);
});

for (const [what, output] of [
  ["nothing", ""],
  ["two devices", "/dev/disk7\n/dev/disk8\n"],
  ["a device and a warning", "hdiutil: WARNING: deprecated\n/dev/disk7\n"],
  ["a path that is not a disk", "/dev/sda1\n"],
  ["a device with text after it", "/dev/disk7 and more"],
]) {
  test(`createDataStorage > macOS, hdiutil attach prints ${what} > nothing is erased, and the data stays on disk`, (t) => {
    const mac = fakeMac(t, { on: { "hdiutil attach": () => output } });
    const { storage, reports } = macStorage(t, mac);
    assertOnDisk(storage);
    assert.deepEqual(programCalls(mac), [`hdiutil attach -nomount ram://${SECTORS}`]);
    assert.match(reports[0], /^the data folder is on disk, not in memory: .*not exactly one \/dev\/diskN device/);
  });
}

for (const [what, register] of [
  [
    "a RAM disk of another size",
    (world) => world.images.push({ "image-path": "ram://1", "owner-uid": world.uid, "system-entities": [{ "dev-entry": world.device }] }),
  ],
  ["no image at all", () => {}],
  [
    "a disk image file",
    (world) => world.images.push({ "image-path": "/Users/x/disk.dmg", "owner-uid": world.uid, "system-entities": [{ "dev-entry": world.device }] }),
  ],
  [
    "the RAM disk of another user",
    (world) => world.images.push({ "image-path": `ram://${SECTORS}`, "owner-uid": world.uid + 1, "system-entities": [{ "dev-entry": world.device }] }),
  ],
  [
    "the RAM disk on another device",
    (world) => world.images.push({ "image-path": `ram://${SECTORS}`, "owner-uid": world.uid, "system-entities": [{ "dev-entry": "/dev/disk9" }] }),
  ],
]) {
  test(`createDataStorage > macOS, hdiutil lists the attached device as ${what} > it is neither erased nor detached, and the data stays on disk`, (t) => {
    const mac = fakeMac(t, {
      on: {
        "hdiutil attach": (world) => {
          register(world);
          return `${world.device}\n`;
        },
      },
    });
    const { storage, reports } = macStorage(t, mac);
    assertOnDisk(storage);
    // Erasing a disk that is not the one just made would destroy someone's data,
    // and detaching one hdiutil does not list as ours would eject someone's disk.
    assert.deepEqual(
      programCalls(mac).filter((call) => /^diskutil|detach/.test(call)),
      [],
    );
    assert.match(reports[0], new RegExp(`^the data folder is on disk, not in memory: hdiutil does not list /dev/disk7 as the ram://${SECTORS} disk it attached`));
  });
}

test("createDataStorage > macOS, the format fails > the RAM disk is detached, and the data stays on disk", (t) => {
  const mac = fakeMac(t, {
    on: {
      "diskutil erasevolume": () => {
        throw Object.assign(new Error("Command failed: diskutil erasevolume\nCould not unmount disk"), { status: 1 });
      },
    },
  });
  const { storage, reports } = macStorage(t, mac);
  assertOnDisk(storage);
  assert.equal(programCalls(mac).at(-1), "hdiutil detach /dev/disk7");
  assert.deepEqual(mac.world.images, [], "no RAM disk is left attached");
  assert.equal(reports.length, 1);
  assert.match(reports[0], /not in memory: .*diskutil erasevolume/);
});

test("createDataStorage > macOS, hdiutil lists no mount point after the format > the RAM disk is detached, and the data stays on disk", (t) => {
  const mac = fakeMac(t, { on: { "diskutil erasevolume": () => "Finished erase\n" } });
  const { storage, reports } = macStorage(t, mac);
  assertOnDisk(storage);
  assert.deepEqual(mac.world.images, []);
  assert.match(reports[0], /not in memory: .*no mount point/);
});

test("createDataStorage > macOS, a folder cannot be made on the new volume > the RAM disk is detached, and the data stays on disk", (t) => {
  const mac = fakeMac(t, {
    on: {
      "diskutil erasevolume": (world, args) => {
        // The "volume" is a file, so `<mount>/db` cannot be made in it.
        const mount = path.join(mac.mountRoot, args[2]);
        writeFileSync(mount, "not a folder\n");
        world.images[0]["system-entities"][0]["mount-point"] = mount;
        return "Finished erase\n";
      },
    },
  });
  const { storage, reports } = macStorage(t, mac);
  assertOnDisk(storage);
  assert.equal(programCalls(mac).at(-1), "hdiutil detach /dev/disk7");
  assert.deepEqual(mac.world.images, [], "no RAM disk is left attached");
  assert.match(reports[0], /not in memory: .*(ENOTDIR|db)/);
});

test("createDataStorage > macOS, hdiutil cannot list the images after the attach > the disk it attached is detached, and the data stays on disk", (t) => {
  const mac = fakeMac(t, {
    on: {
      "hdiutil info": () => {
        throw new Error("hdiutil: info failed");
      },
    },
  });
  const { storage, reports } = macStorage(t, mac);
  assertOnDisk(storage);
  assert.deepEqual(
    programCalls(mac).filter((call) => call.startsWith("diskutil")),
    [],
    "nothing is erased that could not be checked",
  );
  assert.equal(programCalls(mac).at(-1), "hdiutil detach /dev/disk7");
  assert.deepEqual(mac.world.images, []);
  assert.match(reports[0], /not in memory: .*hdiutil/);
});

test("createDataStorage > macOS, hdiutil is missing > falls back to disk at once", (t) => {
  const mac = fakeMac(t, {
    on: {
      "hdiutil attach": () => {
        throw Object.assign(new Error("spawnSync hdiutil ENOENT"), { code: "ENOENT" });
      },
    },
  });
  const { storage, reports } = macStorage(t, mac);
  assertOnDisk(storage);
  assert.match(reports[0], /not in memory: .*ENOENT/);
});

test("createDataStorage > macOS with 8 GiB of memory > keeps the data on disk before any program runs, because the RAM disk takes its whole size at once", (t) => {
  const mac = fakeMac(t);
  const { storage, reports } = macStorage(t, mac, { totalMemory: 8 * GIB });
  assertOnDisk(storage);
  assert.deepEqual(mac.world.calls, []);
  assert.match(reports[0], /8192 MB of memory/);
});

test("sweepAbandonedMemoryStorage > macOS > detaches the RAM disk of a run that ended, and keeps every other disk", (t) => {
  const uid = 501;
  const mac = fakeMac(t, { uid });
  const ended = endedPid();
  let disk = 20;
  const add = (name, { imagePath = `ram://${SECTORS}`, owner = uid, lockPid } = {}) => {
    const mount = path.join(mac.mountRoot, name);
    mkdirSync(path.join(mount, "db"), { recursive: true });
    if (lockPid) writeFileSync(path.join(mount, "db", "mongod.lock"), `${lockPid}\n`);
    const device = `/dev/disk${disk++}`;
    mac.world.images.push({
      "image-path": imagePath,
      "owner-uid": owner,
      "system-entities": [{ "dev-entry": device, "mount-point": mount }],
    });
    return { mount, device };
  };
  const left = add(`gogocash-mongo-test-${ended}-left`);
  const live = add(`gogocash-mongo-test-${process.pid}-live`);
  const busy = add(`gogocash-mongo-test-${ended}-busy`, { lockPid: process.pid });
  const other = add("somebodys-ram-disk");
  const image = add(`gogocash-mongo-test-${ended}-dmg`, { imagePath: "/Users/x/test.dmg" });
  const theirs = add(`gogocash-mongo-test-${ended}-theirs`, { owner: uid + 1 });
  const reports = [];
  const warnings = [];
  sweepAbandonedMemoryStorage({
    platform: "darwin",
    run: mac.run,
    uid,
    report: (message) => reports.push(message),
    warn: (message) => warnings.push(message),
  });
  const detached = programCalls(mac)
    .filter((call) => call.startsWith("hdiutil detach"))
    .map((call) => call.split(" ").at(-1));
  assert.deepEqual(detached, [left.device]);
  assert.deepEqual(
    mac.world.images.map((entry) => entry["system-entities"][0]["dev-entry"]).sort(),
    [live, busy, other, image, theirs].map(({ device }) => device).sort(),
  );
  assert.match(reports.join("\n"), new RegExp(`${left.device}.*${ended}`));
  assert.match(warnings.join("\n"), new RegExp(`${busy.device}.*kill ${process.pid}`));
});

test("sweepAbandonedMemoryStorage > macOS, no hdiutil or an answer it cannot read > does nothing and says nothing", (t) => {
  for (const run of [
    () => {
      throw Object.assign(new Error("spawnSync hdiutil ENOENT"), { code: "ENOENT" });
    },
    (command) => (command === "hdiutil" ? "<plist/>" : "this is not json"),
    (command) => (command === "hdiutil" ? "<plist/>" : JSON.stringify({ images: "none" })),
  ]) {
    const reports = [];
    const warnings = [];
    sweepAbandonedMemoryStorage({
      platform: "darwin",
      run,
      uid: 501,
      report: (message) => reports.push(message),
      warn: (message) => warnings.push(message),
    });
    assert.deepEqual([reports, warnings], [[], []]);
  }
});

test("sweepAbandonedMemoryStorage > Linux > removes the /dev/shm folder of a run that ended, and keeps a live run's and other names", (t) => {
  const shmRoot = tempDir(t);
  const ended = endedPid();
  const left = `gogocash-mongo-test-${ended}-left`;
  const live = `gogocash-mongo-test-${process.pid}-live`;
  const other = `other-${ended}-left`;
  for (const name of [left, live, other]) mkdirSync(path.join(shmRoot, name, "db"), { recursive: true });
  const reports = [];
  sweepAbandonedMemoryStorage({ platform: "linux", shmRoot, report: (m) => reports.push(m), warn: quiet });
  assert.deepEqual(readdirSync(shmRoot).sort(), [live, other].sort());
  assert.match(reports.join("\n"), new RegExp(left));
});

test("sweepAbandonedMemoryStorage > a platform with no in-memory storage, or no /dev/shm > does nothing", (t) => {
  assert.doesNotThrow(() => sweepAbandonedMemoryStorage({ platform: "win32", report: quiet, warn: quiet }));
  assert.doesNotThrow(() =>
    sweepAbandonedMemoryStorage({ platform: "linux", shmRoot: path.join(tempDir(t), "missing"), report: quiet, warn: quiet }),
  );
});

test("startReplicaSet > a data folder given (the in-memory one) > is mongod's --dbpath, and none is made in the run's own folder", async (t) => {
  const { mongod, deps } = await cachedBuild(t);
  const dataDir = tempDir(t);
  const dbPath = path.join(tempDir(t), "db");
  mkdirSync(dbPath, { mode: 0o700 });
  const recorder = spawnRecorder();
  const server = await startReplicaSet(mongod, dataDir, {
    mongodPin: deps.mongodPins[BUILD],
    spawnImpl: recorder.spawnImpl,
    loadDriver: fakeDriver().loadDriver,
    dbPath,
  });
  t.after(() => stopReplicaSet(server));
  const { args } = recorder.spawned[0];
  assert.equal(args[args.indexOf("--dbpath") + 1], dbPath);
  assert.equal(existsSync(path.join(dataDir, "db")), false);
  // The log, the copy of mongod and jest's reports stay in the run's own folder.
  assert.equal(args[args.indexOf("--logpath") + 1], path.join(dataDir, "mongod.log"));
  assert.equal(server.logFile, path.join(dataDir, "mongod.log"));
});

test("startReplicaSet > no data folder given > makes <data folder>/db as it always did", async (t) => {
  const { mongod, deps } = await cachedBuild(t);
  const dataDir = tempDir(t);
  const recorder = spawnRecorder();
  const server = await startReplicaSet(mongod, dataDir, {
    mongodPin: deps.mongodPins[BUILD],
    spawnImpl: recorder.spawnImpl,
    loadDriver: fakeDriver().loadDriver,
  });
  t.after(() => stopReplicaSet(server));
  const { args } = recorder.spawned[0];
  assert.equal(args[args.indexOf("--dbpath") + 1], path.join(dataDir, "db"));
  assert.equal(statSync(path.join(dataDir, "db")).isDirectory(), true);
});

test("startReplicaSet > a data folder given that is missing, not empty or not a folder > is refused and nothing is started", async (t) => {
  const { mongod, deps } = await cachedBuild(t);
  const root = tempDir(t);
  const missing = path.join(root, "missing");
  const used = path.join(root, "used");
  mkdirSync(used);
  writeFileSync(path.join(used, "collection.wt"), "old data\n");
  const file = path.join(root, "a-file");
  writeFileSync(file, "x\n");
  for (const dbPath of [missing, used, file]) {
    const recorder = spawnRecorder();
    await assert.rejects(
      startReplicaSet(mongod, tempDir(t), {
        mongodPin: deps.mongodPins[BUILD],
        spawnImpl: recorder.spawnImpl,
        loadDriver: fakeDriver().loadDriver,
        dbPath,
      }),
      /refused: .*data folder/,
    );
    assert.deepEqual(recorder.spawned, [], dbPath);
  }
});

/**
 * A `makeStorage` stand-in for an in-memory data folder. It logs "make" into
 * `order`, and "release" with whether the run's data folder was still there
 * (the RAM disk must go first, while mongod is already stopped).
 */
function memoryMaker(order, { dbPath = "/ram/db" } = {}) {
  const made = [];
  const makeStorage = (dataDir, options) => {
    order.push("make");
    let released = false;
    const storage = {
      medium: "memory",
      dbPath,
      where: "a stand-in RAM disk",
      sizeBytes: options.sizeBytes,
      release() {
        if (released) return;
        released = true;
        order.push(existsSync(dataDir) ? "release (data folder present)" : "release (data folder gone)");
      },
    };
    made.push({ dataDir, options, storage });
    return storage;
  };
  return { makeStorage, made };
}

/** Logs "stop" into `order` when the run stops mongod. */
function logStop(run, order) {
  run.deps.stop = async (server, options) => {
    order.push("stop");
    await stopReplicaSet(server, options);
  };
}

const MEMORY_RUN_ORDER = ["make", "stop", "release (data folder present)"];

test("runMongoTests > the data folder is in memory > mongod starts on it, and it is released after mongod stops and before the data folder is removed", async (t) => {
  const run = runHarness(t);
  const order = [];
  const { makeStorage, made } = memoryMaker(order);
  run.deps.makeStorage = makeStorage;
  logStop(run, order);
  assert.equal(await runMongoTests([], run.deps), 0);
  assert.deepEqual(order, MEMORY_RUN_ORDER);
  assert.equal(run.record.start[0].options.dbPath, "/ram/db");
  assert.equal(made[0].options.mode, "memory");
  assert.equal(made[0].dataDir, run.record.start[0].dataDir);
  // No paths: every spec file runs, so the bigger folder.
  assert.equal(made[0].options.sizeBytes, MEMORY_STORAGE_FULL_BYTES);
  assertCleanedUp(run);
});

test("runMongoTests > spec paths named > ask for the smaller in-memory folder, and no paths ask for the bigger one", async (t) => {
  const spec = "src/admin/member-merge/member-merge-write.mongo.integration.spec.ts";
  const named = runHarness(t);
  named.deps.apiDir = writeTree(t, { [spec]: "process.env.MONGO_TEST_URI;\n" });
  const namedMaker = memoryMaker([]);
  named.deps.makeStorage = namedMaker.makeStorage;
  assert.equal(await runMongoTests([spec], named.deps), 0);
  assert.equal(namedMaker.made[0].options.sizeBytes, MEMORY_STORAGE_BYTES);

  const all = runHarness(t);
  const allMaker = memoryMaker([]);
  all.deps.makeStorage = allMaker.makeStorage;
  assert.equal(await runMongoTests([], all.deps), 0);
  assert.equal(allMaker.made[0].options.sizeBytes, MEMORY_STORAGE_FULL_BYTES);
});

test("runMongoTests > the data folder is in memory and the tests fail > it is still released, and jest's exit code is kept", async (t) => {
  const run = runHarness(t, { testsExit: { code: 3, signal: null } });
  const order = [];
  run.deps.makeStorage = memoryMaker(order).makeStorage;
  logStop(run, order);
  assert.equal(await runMongoTests([], run.deps), 3);
  assert.deepEqual(order, MEMORY_RUN_ORDER);
  assertCleanedUp(run);
});

test("runMongoTests > the data folder is in memory and a signal arrives while the tests run > it is released after mongod stops", async (t) => {
  const run = runHarness(t, { testsExit: null });
  const order = [];
  run.deps.makeStorage = memoryMaker(order).makeStorage;
  logStop(run, order);
  const running = runMongoTests([], run.deps);
  await untilTestsStart(run, running);
  run.events.emit("SIGINT", "SIGINT");
  assert.equal(await running, 130);
  assert.deepEqual(order, MEMORY_RUN_ORDER);
  assertCleanedUp(run);
});

test("runMongoTests > the data folder is in memory and mongod cannot be started > it is released, and the error reaches the caller", async (t) => {
  const run = runHarness(t);
  const order = [];
  run.deps.makeStorage = memoryMaker(order).makeStorage;
  logStop(run, order);
  run.deps.start = async () => {
    throw new Error("mongod stopped while starting (code 1, signal null)");
  };
  await assert.rejects(runMongoTests([], run.deps), /mongod stopped while starting/);
  assert.deepEqual(order, MEMORY_RUN_ORDER);
  assertCleanedUp(run);
});

test("runMongoTests > the data folder is in memory and the runner exits before its cleanup runs > mongod is killed, then the RAM disk is released, then the data folder goes", async (t) => {
  const run = runHarness(t, { testsExit: null });
  const order = [];
  run.deps.makeStorage = memoryMaker(order).makeStorage;
  logStop(run, order);
  const running = runMongoTests([], run.deps);
  await untilTestsStart(run, running);
  run.events.emit("exit", 1);
  // Synchronous, as an `exit` handler must be: by now mongod got its SIGKILL
  // and the RAM disk is released, with the data folder still on disk until
  // the handler removes it.
  assert.deepEqual(run.record.servers[0].child.kills, ["SIGKILL"]);
  assert.deepEqual(order, ["make", "release (data folder present)"]);
  assert.deepEqual(readdirSync(run.tmpRoot), []);
  assert.equal(await running, 130);
  // `finally` releases again: a no-op.
  assert.deepEqual(order, ["make", "release (data folder present)", "stop"]);
  assertCleanedUp(run);
});

test("runMongoTests > a signal arrives while the RAM disk is being made > it is released, and mongod is never started", async (t) => {
  const run = runHarness(t);
  const order = [];
  const maker = memoryMaker(order);
  run.deps.makeStorage = (...args) => {
    const storage = maker.makeStorage(...args);
    run.events.emit("SIGINT", "SIGINT");
    return storage;
  };
  logStop(run, order);
  assert.equal(await runMongoTests([], run.deps), 130);
  assert.deepEqual(run.record.start, []);
  assert.deepEqual(order, ["make", "stop", "release (data folder present)"]);
  assertCleanedUp(run);
});

test("runMongoTests > a signal during the download > makes no RAM disk", async (t) => {
  const run = runHarness(t);
  const order = [];
  run.deps.makeStorage = memoryMaker(order).makeStorage;
  run.deps.ensure = async () => {
    run.events.emit("SIGINT", "SIGINT");
    return "/cache/mongod";
  };
  assert.equal(await runMongoTests([], run.deps), 130);
  assert.deepEqual(order, []);
  assertCleanedUp(run);
});

test("runMongoTests > MONGO_TEST_STORAGE=disk > starts mongod with no data folder of its own choosing, on the real storage chooser", async (t) => {
  const run = runHarness(t);
  // The real chooser, in disk mode: no memory, no program.
  delete run.deps.makeStorage;
  run.deps.env = { [STORAGE_VARIABLE]: "disk" };
  assert.equal(await runMongoTests([], run.deps), 0);
  assert.equal(run.record.start[0].options.dbPath ?? null, null);
  assert.ok(run.record.reports.some((line) => /on disk \(MONGO_TEST_STORAGE=disk\)/.test(line)), run.record.reports.join("\n"));
  assertCleanedUp(run);
});

test("runMongoTests > MONGO_TEST_STORAGE is not memory or disk > returns 1 before anything is downloaded, made or started", async (t) => {
  const run = runHarness(t);
  const order = [];
  run.deps.makeStorage = memoryMaker(order).makeStorage;
  run.deps.env = { [STORAGE_VARIABLE]: "ram" };
  assert.equal(await runMongoTests([], run.deps), 1);
  assert.match(run.record.warnings.join("\n"), /refused: MONGO_TEST_STORAGE=ram/);
  assert.deepEqual(run.record.ensure, []);
  assert.deepEqual(run.record.start, []);
  assert.deepEqual(order, []);
  assertCleanedUp(run);
});

test("runMongoTests > before it downloads or starts anything > sweeps the RAM disks and /dev/shm folders that runs which ended left", async (t) => {
  const run = runHarness(t);
  const seen = [];
  run.deps.sweepStorage = (options) => seen.push(["sweep", typeof options.report, typeof options.warn]);
  run.deps.ensure = async () => {
    seen.push(["ensure"]);
    return "/cache/mongod";
  };
  assert.equal(await runMongoTests([], run.deps), 0);
  assert.deepEqual(seen, [["sweep", "function", "function"], ["ensure"]]);
});

for (const [what, { code, text, medium, hinted }] of Object.entries({
  "the log says createIndexes was refused with OutOfDiskSpace (the text MongoDB 8.3.7 logs)": {
    code: 1,
    text:
      '{"t":{"$date":"2026-11-18T08:01:08.004+07:00"},"s":"I","c":"COMMAND","msg":"Slow query","attr":{"type":"command","errCode":13,' +
      '"errName":"OutOfDiskSpace","errMsg":"available disk space of 300974080 bytes is less than required minimum of 524288000","ok":0}}\n',
    medium: "memory",
    hinted: true,
  },
  "the log says an index build ran out of space": {
    code: 1,
    text: '{"msg":"Index build: aborted due to insufficient disk space"}\n',
    medium: "memory",
    hinted: true,
  },
  "the log says no space is left on the device": {
    code: 1,
    text: '{"msg":"write failed: No space left on device"}\n',
    medium: "memory",
    hinted: true,
  },
  "the log says nothing about space": { code: 1, text: '{"msg":"Connection accepted"}\n', medium: "memory", hinted: false },
  "the run passes": { code: 0, text: '{"msg":"insufficient disk space"}\n', medium: "memory", hinted: false },
  "the data folder is on disk": { code: 1, text: '{"msg":"insufficient disk space"}\n', medium: "disk", hinted: false },
})) {
  test(`runMongoTests > a run on an in-memory data folder, and ${what} > ${hinted ? "names the cause and MONGO_TEST_STORAGE=disk" : "adds no hint"}`, async (t) => {
    const run = runHarness(t, { testsExit: { code, signal: null } });
    const logFile = path.join(tempDir(t), "mongod.log");
    writeFileSync(logFile, text);
    const start = run.deps.start;
    run.deps.start = async (...args) => ({ ...(await start(...args)), logFile });
    const maker = memoryMaker([]);
    run.deps.makeStorage = (...args) => ({ ...maker.makeStorage(...args), medium });
    assert.equal(await runMongoTests([], run.deps), code);
    const hints = run.record.warnings.filter((line) => line.includes("MONGO_TEST_STORAGE=disk"));
    assert.equal(hints.length, hinted ? 1 : 0, run.record.warnings.join("\n"));
    if (hinted) {
      assert.match(hints[0], /ran out of space/);
      assert.match(hints[0], new RegExp(`in memory \\(${MEMORY_STORAGE_FULL_BYTES / (1024 * 1024)} MB\\)`));
    }
  });
}

test("runMongoTests > a failing run on an in-memory data folder whose mongod log cannot be read > still returns jest's code, with no hint", async (t) => {
  const run = runHarness(t, { testsExit: { code: 1, signal: null } });
  const start = run.deps.start;
  run.deps.start = async (...args) => ({ ...(await start(...args)), logFile: path.join(tempDir(t), "missing.log") });
  run.deps.makeStorage = memoryMaker([]).makeStorage;
  assert.equal(await runMongoTests([], run.deps), 1);
  assert.deepEqual(run.record.warnings.filter((line) => line.includes("MONGO_TEST_STORAGE")), []);
});

/** Runs a tool that macOS ships (hdiutil, plutil): not an npm binary, and only the macOS tests call it. */
const macTool = (tool, args, options = {}) => execFileSync(tool, args, { encoding: "utf8", ...options });

/** The RAM disks hdiutil lists, from the real hdiutil (macOS only). */
function realRamImages() {
  const xml = macTool("hdiutil", ["info", "-plist"], { stdio: ["ignore", "pipe", "ignore"] });
  const json = macTool("plutil", ["-convert", "json", "-o", "-", "-"], { input: xml });
  return JSON.parse(json).images.filter((image) => String(image["image-path"]).startsWith("ram://"));
}

/** The mount points of the RAM disks in `images`. */
const realMountsOf = (images) =>
  images.flatMap((image) => image["system-entities"].map((entity) => entity["mount-point"]).filter(Boolean));

/** Under load, hdiutil can briefly report a stale mount list. */
async function waitForRealRamMounts(condition) {
  const deadline = performance.now() + 2_000;
  let mounts = realMountsOf(realRamImages());
  while (!condition(mounts) && performance.now() < deadline) {
    await delay(100);
    mounts = realMountsOf(realRamImages());
  }
  return mounts;
}

/** Retry transient attach failures before the test falls back to skipping. */
async function makeRealRamStorage(dataDir) {
  const make = () =>
    storageWith(dataDir, {
      platform: process.platform,
      run: undefined,
      sizeBytes: 32 * MIB,
      totalMemory: os.totalmem(),
    });
  let result = make();
  for (let attempt = 1; attempt < 3 && result.storage.medium !== "memory"; attempt++) {
    result.storage.release();
    await delay(100);
    result = make();
  }
  return result;
}

test("createDataStorage > macOS, for real > the data folder is on a RAM disk named for the run, and release gives it back", { skip: process.platform !== "darwin", timeout: 120_000 }, async (t) => {
  const dataDir = namedDataDir(t);
  const { storage, reports, warnings } = await makeRealRamStorage(dataDir);
  t.after(() => storage.release());
  if (storage.medium !== "memory") return t.skip(`no RAM disk can be made here: ${reports.join(" ")}`);
  const mount = path.dirname(storage.dbPath);
  assert.equal(path.basename(mount), path.basename(dataDir));
  const mounted = await waitForRealRamMounts((mounts) => mounts.includes(mount));
  assert.ok(mounted.includes(mount), "hdiutil lists it as a mounted RAM disk");
  const size = statfsSync(storage.dbPath);
  assert.ok(Math.abs(size.blocks * size.bsize - 32 * MIB) < 4 * MIB, "a volume of the size asked for");
  writeFileSync(path.join(storage.dbPath, "data"), "kept in memory");
  assert.equal(readFileSync(path.join(storage.dbPath, "data"), "utf8"), "kept in memory");
  storage.release();
  const released = await waitForRealRamMounts((mounts) => !mounts.includes(mount));
  assert.equal(released.includes(mount), false, "no RAM disk of this run is left");
  assert.equal(existsSync(mount), false);
  assert.deepEqual(warnings, []);
});

test("sweepAbandonedMemoryStorage > macOS, for real > detaches the RAM disk a killed run left, and keeps a live run's", { skip: process.platform !== "darwin", timeout: 120_000 }, async (t) => {
  const live = await makeRealRamStorage(namedDataDir(t));
  t.after(() => live.storage.release());
  if (live.storage.medium !== "memory") return t.skip(`no RAM disk can be made here: ${live.reports.join(" ")}`);
  const liveMount = path.dirname(live.storage.dbPath);

  for (let attempt = 0; attempt < 3; attempt++) {
    const leaked = await makeRealRamStorage(namedDataDir(t, endedPid()));
    if (leaked.storage.medium !== "memory") return t.skip(`no RAM disk can be made here: ${leaked.reports.join(" ")}`);
    const leakedMount = path.dirname(leaked.storage.dbPath);
    const reports = [];
    try {
      // A killed runner never ran its cleanup: the next run's sweep does.
      sweepAbandonedMemoryStorage({ report: (message) => reports.push(message), warn: quiet });
      const mounts = await waitForRealRamMounts((listed) => !listed.includes(leakedMount) && listed.includes(liveMount));
      // Check the mount path too, since hdiutil can briefly omit a mounted disk.
      if (!existsSync(leakedMount) && !reports.some((report) => report.includes(leakedMount))) continue;
      assert.equal(mounts.includes(leakedMount), false, "the killed run's RAM disk is detached");
      assert.equal(mounts.includes(liveMount), true, "a live run's RAM disk is kept");
      assert.match(reports.join("\n"), new RegExp(path.basename(leakedMount)));
      return;
    } finally {
      if (existsSync(leakedMount)) leaked.storage.release();
    }
  }
  assert.fail("another run swept the killed run's RAM disk first in all 3 attempts");
});

test("createDataStorage > Linux, for real > the data folder is in /dev/shm, and release removes it", { skip: process.platform !== "linux" || !existsSync("/dev/shm") }, (t) => {
  const { storage, reports } = storageWith(namedDataDir(t), {
    platform: "linux",
    shmRoot: "/dev/shm",
    statfs: undefined,
    sizeBytes: 8 * MIB,
    totalMemory: os.totalmem(),
  });
  t.after(() => storage.release());
  if (storage.medium !== "memory") return t.skip(`no tmpfs with room at /dev/shm here: ${reports.join(" ")}`);
  const folder = path.dirname(storage.dbPath);
  assert.equal(path.dirname(folder), "/dev/shm");
  writeFileSync(path.join(storage.dbPath, "data"), "kept in memory");
  storage.release();
  assert.equal(existsSync(folder), false);
});
