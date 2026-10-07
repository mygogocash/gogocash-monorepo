// Pre-flip re-seed runbook automation (#3020 plan §7.3; ops.reseed-runbooks;
// d4-production-runbook.md section 12): fresh archive → load into a new
// target → stream → exact verify, with the Hyperdrive switch left PENDING
// for the founder. Uses the rs0 source and an in-process PGlite target;
// synthetic data only; never touches Hyperdrive, Cloudflare or live DBs.

import assert from "node:assert/strict";

import { PGlite } from "@electric-sql/pglite";
import { BSON } from "mongodb";

import { createApplier } from "../../src/apply/applier.ts";
import { createTransformRegistry } from "../../src/apply/transform-registry.ts";
import { createSnapshotImageReader } from "../../src/capture/image-read.ts";
import { runReseedRunbook } from "../../src/reseed/runbook.ts";
import { applySyncSchema, createCheckpointStore } from "../../src/state/store.ts";
import { pgliteSqlClient } from "../support/pglite.ts";
import { capture, endMarker, hasMarker, marker, rs0Test } from "./harness.ts";

const COLL = "docs";

rs0Test(
  "re-seed runbook: load, stream and exact verify on a new target; Hyperdrive switch stays PENDING",
  async (rs) => {
    const source = rs.database("reseed_runbook_src");
    await rs.createCollection(source, COLL);
    await rs.createCollection(source, "_markers");
    const ns = `${source.databaseName}.${COLL}`;
    const marked = await marker(source);
    const bounds = { startAt: marked.at, t0: marked.at };

    for (let n = 0; n < 4; n += 1) {
      await source.collection(COLL).insertOne({ _id: `reseed-${n}` as never, n });
    }

    const targetPg = new PGlite();
    const target = pgliteSqlClient(targetPg);
    const input = {
      environment: "preview" as const,
      pgFingerprint: "0123456789abcdef",
      operator: "ops.synthetic",
      archiveKey: "archives/synthetic-reseed-runbook.archive",
      oldTargetFingerprint: "0123456789abcdef",
      newTargetFingerprint: "fedcba9876543210",
    };

    const dry = await runReseedRunbook(target, input);
    assert.equal(dry.result, "dry-run");
    assert.equal(dry.hyperdrivePending, true);
    assert.ok(dry.steps.some((step) => step.id === "5" && step.status === "PENDING"));

    const registry = createTransformRegistry();
    const images = createSnapshotImageReader(source);

    const applied = await runReseedRunbook(target, input, {
      apply: true,
      hooks: {
        async loadArchive(sql) {
          await applySyncSchema(sql);
          await createCheckpointStore(sql).init({ startAt: bounds.startAt, t0: bounds.t0 });
          return bounds;
        },
        async stream(sql) {
          const applier = createApplier({ sql, registry, images });
          const end = await endMarker(source);
          const { groups } = await capture(
            source,
            { kind: "archive", startAt: bounds.startAt },
            (seen) => hasMarker(seen, source, end.id),
          );
          for (const group of groups) await applier.apply(group);
        },
        async verify(sql) {
          const sourceDocs = (await source
            .collection(COLL)
            .find({}, { raw: true, sort: { _id: 1 } })
            .toArray()) as unknown as Uint8Array[];
          const mirrored = await sql.query<{ id: Uint8Array; doc: Uint8Array }>(
            "SELECT id, doc FROM raw.docs WHERE ns = $1::text ORDER BY id",
            [ns],
          );
          let diffs = Math.abs(mirrored.rows.length - sourceDocs.length);
          for (const raw of sourceDocs) {
            const bytes = new Uint8Array(raw);
            const key = BSON.serialize({ _id: BSON.deserialize(bytes)._id });
            const row = mirrored.rows.find((candidate) =>
              Buffer.from(candidate.id).equals(Buffer.from(key)),
            );
            if (row === undefined || !Buffer.from(row.doc).equals(Buffer.from(bytes))) diffs += 1;
          }
          return { diffs };
        },
      },
    });

    assert.equal(applied.result, "applied", `${applied.code} ${applied.detail}`);
    assert.equal(applied.diffs, 0);
    assert.equal(applied.hyperdrivePending, true);
    assert.ok(
      applied.steps.some((step) => step.id === "5" && step.status === "PENDING" && step.owner === "founder"),
    );
    assert.equal((await createCheckpointStore(target).load())?.state, "STREAMING");

    await targetPg.close();
  },
);
