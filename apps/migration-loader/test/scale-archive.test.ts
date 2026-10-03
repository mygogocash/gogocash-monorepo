import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { validateContract } from "../../../packages/db/src/validate-contract.ts";
import {
  applyDisposition,
  parseDispositionRegister,
} from "../../../packages/data-model/src/apply-disposition.ts";
import {
  archiveSource,
  readArchive,
} from "../../../packages/data-model/src/archive/index.ts";
import { equivalentV1 } from "../../../packages/data-model/src/equivalence.ts";
import { modelFor } from "../../../packages/data-model/src/transform/model.ts";
import { toMongo } from "../../../packages/data-model/src/transform/to-mongo.ts";
import {
  keyPassesCheck,
  toPg,
} from "../../../packages/data-model/src/transform/to-pg.ts";
import {
  DEFAULT_BLOCK_DOCS,
  scaleArchive,
  scaleCounts,
} from "../bench/scale-archive.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const BENCH = join(repoRoot, "apps/migration-loader/bench/d3-timing.ts");

async function census(stream: AsyncIterable<Uint8Array>) {
  const counts = new Map<string, number>();
  const docs: { collection: string; bytes: Uint8Array }[] = [];
  for await (const event of readArchive(archiveSource(stream))) {
    if (event.kind !== "document") continue;
    const ns = `${event.db}.${event.collection}`;
    counts.set(ns, (counts.get(ns) ?? 0) + 1);
    docs.push({ collection: event.collection, bytes: event.bytes });
  }
  return { counts, docs };
}

async function digest(stream: AsyncIterable<Uint8Array>) {
  const hash = createHash("sha256");
  let chunks = 0;
  let largest = 0;
  let total = 0;
  for await (const chunk of stream) {
    hash.update(chunk);
    chunks += 1;
    total += chunk.length;
    largest = Math.max(largest, chunk.length);
  }
  return { sha: hash.digest("hex"), chunks, largest, total };
}

test("N = 2000 streams to a readArchive count of exactly N, split over three collections", async () => {
  const { counts } = await census(scaleArchive({ docs: 2000 }));
  const split = scaleCounts(2000);
  assert.deepEqual(Object.fromEntries(counts), {
    "gogocash.users": split.users,
    "gogocash.usermycashbacks": split.usermycashbacks,
    "gogocash.withdraws": split.withdraws,
  });
  assert.equal([...counts.values()].reduce((a, b) => a + b, 0), 2000);
  assert.ok(split.users > 0 && split.withdraws > 0 && split.usermycashbacks > split.users);
});

test("the gzip stream reads back to the same documents", async () => {
  const plain = await census(scaleArchive({ docs: 600 }));
  const gz = await census(scaleArchive({ docs: 600, gzip: true }));
  assert.deepEqual(gz.counts, plain.counts);
  assert.equal(gz.docs.length, 600);
});

test("the archive is streamed block by block, never built whole", async () => {
  const { chunks, largest, total } = await digest(scaleArchive({ docs: 5000 }));
  // A prelude, one chunk per block of DEFAULT_BLOCK_DOCS documents, three EOFs.
  assert.ok(chunks >= Math.ceil(5000 / DEFAULT_BLOCK_DOCS) + 4, `chunks ${chunks}`);
  assert.ok(largest < 512 * 1024, `largest chunk ${largest}`);
  assert.ok(largest * 4 < total, "no chunk holds the archive");
});

test("the same seed gives the same bytes; another seed does not", async () => {
  const a = await digest(scaleArchive({ docs: 1000 }));
  const b = await digest(scaleArchive({ docs: 1000 }));
  const c = await digest(scaleArchive({ docs: 1000, seed: 7 }));
  assert.equal(a.sha, b.sha);
  assert.notEqual(a.sha, c.sha);
});

test("bad sizes are refused", () => {
  for (const docs of [0, 2, -1, 1.5, NaN]) {
    assert.throws(() => scaleArchive({ docs }), RangeError);
  }
});

test("every generated document passes the disposition, toPg's key CHECK and a v1 round trip", async () => {
  const register = parseDispositionRegister(
    JSON.parse(readFileSync(join(repoRoot, "docs/migration/disposition-register.json"), "utf8")),
  );
  const hmacKey = new Uint8Array(randomBytes(32));
  const models = new Map(
    ["users", "usermycashbacks", "withdraws"].map((collection) => {
      const checked = validateContract(
        JSON.parse(readFileSync(join(repoRoot, `packages/db/contracts/code/${collection}.json`), "utf8")),
      );
      assert.ok(checked.ok, `${collection} contract`);
      return [collection, modelFor(checked.contract)] as const;
    }),
  );
  const { docs } = await census(scaleArchive({ docs: 400 }));
  const linkIds = new Set<string>();
  let links = 0;
  for (const { collection, bytes } of docs) {
    const model = models.get(collection)!;
    const disposed = applyDisposition(bytes, register, { collection, hmacKey });
    const rows = toPg(model, disposed);
    assert.ok(keyPassesCheck(model, rows), `${collection} key`);
    const result = equivalentV1(disposed, toMongo(model, rows));
    assert.ok(result.equal, `${collection}: ${JSON.stringify(result.diffs.slice(0, 3))}`);
    for (const owner of rows.linkOwners) {
      links += 1;
      linkIds.add(owner.mycashback_id);
    }
  }
  assert.ok(links > 0, "some users carry link ids");
  assert.equal(linkIds.size, links, "no link id is owned twice");
});

test("the d3-timing bench on pglite writes the load report, the verify report and the record", () => {
  const out = mkdtempSync(join(tmpdir(), "d3-timing-"));
  rmSync(out, { recursive: true });
  try {
    const run = spawnSync(
      process.execPath,
      [BENCH, "--docs", "2000", "--target", "pglite", "--out", out],
      { cwd: repoRoot, encoding: "utf8", timeout: 140_000 },
    );
    assert.equal(run.status, 0, `bench exit ${run.status}\n${run.stdout}\n${run.stderr}`);
    for (const name of ["load-report.json", "verify-report.json", "rehearsal-record.md"]) {
      assert.ok(existsSync(join(out, name)), `${name} written`);
    }
    const load = JSON.parse(readFileSync(join(out, "load-report.json"), "utf8"));
    const verify = JSON.parse(readFileSync(join(out, "verify-report.json"), "utf8"));
    assert.equal(load.result, "PASS");
    assert.equal(verify.result, "PASS");
    assert.equal(verify.checked, 2000);
    const record = readFileSync(join(out, "rehearsal-record.md"), "utf8");
    assert.match(record, /^# D3 rehearsal record: synthetic$/m);
    assert.match(record, /`pglite-synthetic`/);
    assert.match(record, /T_etl \+ T_verify ≤ 1\/3 of the freeze window: \*\*(PASS|FAIL)\*\*/);
    assert.match(run.stdout, /T_etl \d+(\.\d+)? ms/);
    assert.match(run.stdout, /T_verify \d+(\.\d+)? ms/);
    assert.match(run.stdout, /budget (PASS|FAIL) \(pglite-synthetic, not budget evidence\)/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
