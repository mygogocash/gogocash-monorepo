import assert from "node:assert/strict";

import { CommandRefusedError } from "../../src/commands.ts";
import { openRs0, rs0Test } from "./harness.ts";

/** A record whose BSON encoding comes from `toBSON`, which `Object.keys` never shows. */
function encodesAs(visible: Record<string, unknown>, wire: Record<string, unknown>): Record<string, unknown> {
  return Object.defineProperty({ ...visible }, "toBSON", { value: () => wire, enumerable: false });
}

rs0Test("the guard on rs0: a Map stage, a toBSON stage and a top-level toBSON never reach the server", async () => {
  const rs0 = await openRs0("opsrun_guard");
  try {
    const users = rs0.db.collection("users");
    await users.insertOne({ email: "a@example.invalid" });
    const disguised: Array<[string, Record<string, unknown>]> = [
      ["a Map $out stage", { aggregate: "users", pipeline: [new Map([["$out", "copy_map"]])], cursor: {} }],
      ["a toBSON $merge stage", { aggregate: "users", pipeline: [encodesAs({ $match: {} }, { $merge: { into: "copy_merge" } })], cursor: {} }],
      ["a top-level toBSON update", encodesAs({ ping: 1 }, { update: "users", updates: [{ q: {}, u: { $set: { touched: true } }, multi: true }] })],
    ];
    for (const [label, doc] of disguised) {
      await assert.rejects(rs0.ctx().db.command("target", doc), CommandRefusedError, label);
    }
    const names = (await rs0.db.listCollections({}, { nameOnly: true }).toArray()).map((entry) => entry.name);
    assert.deepEqual(names, ["users"], "no $out or $merge target was created");
    assert.equal(await users.countDocuments({ touched: true }), 0, "no document was updated");

    // A Map that encodes as a plain read still runs, as the plain document it encodes.
    const reply = await rs0.ctx().db.command("target", {
      aggregate: "users",
      pipeline: [new Map([["$count", "n"]])],
      cursor: {},
    });
    assert.deepEqual((reply.cursor as { firstBatch: unknown[] }).firstBatch, [{ n: 1 }]);
  } finally {
    await rs0.close();
  }
});
