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
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  MONGODB_VERSION,
  PINNED_MONGOD_SHA256,
  PINNED_SHA256,
  URI_VARIABLES,
  assertArchiveHash,
  assertBinary,
  assertPrivateDir,
  buildPathFor,
  ensureMongod,
  fetchStrict,
  findMongoSpecs,
  isMongodEntry,
  parsePublishedSha256,
  pickSpecs,
  runMongoTests,
  sha256OfFile,
  startReplicaSet,
  stopReplicaSet,
  summarizeJestReport,
  sweepAbandonedDataDirs,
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
