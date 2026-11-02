import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  MONGODB_VERSION,
  PINNED_SHA256,
  assertArchiveHash,
  buildPathFor,
  parsePublishedSha256,
  sha256OfFile,
} from "./mongo-test-replset.mjs";

// The runner downloads and executes a database server, so the property that
// matters is that nothing unverified is ever extracted. These run offline.
const UBUNTU_2404 = 'NAME="Ubuntu"\nID=ubuntu\nVERSION_ID="24.04"\n';
const DEBIAN_12 = 'NAME="Debian GNU/Linux"\nID=debian\nVERSION_ID="12"\n';

test("buildPathFor > each supported host > maps to a pinned official build", () => {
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
  }
});

test("buildPathFor > an unsupported host > then null, never a guessed build", () => {
  assert.equal(buildPathFor({ platform: "linux", arch: "x64", osRelease: DEBIAN_12 }), null);
  assert.equal(buildPathFor({ platform: "linux", arch: "x64", osRelease: "" }), null);
  assert.equal(buildPathFor({ platform: "win32", arch: "x64", osRelease: "" }), null);
  assert.equal(buildPathFor({ platform: "darwin", arch: "ia32", osRelease: "" }), null);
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

test("sha256OfFile > hashes the bytes on disk", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mongo-test-replset-"));
  try {
    const file = path.join(dir, "archive.tgz");
    writeFileSync(file, "abc");
    assert.equal(
      await sha256OfFile(file),
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
