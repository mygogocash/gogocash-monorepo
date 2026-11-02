import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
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
  assertArchiveHash,
  assertPrivateDir,
  buildPathFor,
  ensureMongod,
  fetchStrict,
  isMongodEntry,
  parsePublishedSha256,
  sha256OfFile,
  startReplicaSet,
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

test("ensureMongod > verified archive > extracts only bin/mongod, then re-checks the cached binary on every run", async (t) => {
  const dir = tempDir(t);
  const { bytes, archiveSha, mongodSha } = buildArchive(dir);
  const cacheRoot = path.join(dir, "cache");
  const tar = spyTar();
  const deps = {
    cacheRoot,
    fetchImpl: fakeFetch(bytes, archiveSha).impl,
    runTar: tar.run,
    archivePins: { [BUILD]: archiveSha },
    mongodPins: { [BUILD]: mongodSha },
    report: quiet,
  };

  const mongod = await ensureMongod(BUILD, deps);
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
