import assert from "node:assert/strict";

import type { Db } from "mongodb";

import { imagesOff } from "../../src/steps/images-off.ts";
import { imagesOn } from "../../src/steps/images-on.ts";
import { APPLY, DRY, EXIT, digestOf, openRs0, rs0Test } from "./harness.ts";

/** `changeStreamPreAndPostImages.enabled` per regular collection, as listCollections reports it. */
async function imageStates(db: Db): Promise<Record<string, boolean>> {
  const states: Record<string, boolean> = {};
  for (const info of await db.listCollections({}, { nameOnly: false }).toArray()) {
    if (info.type !== "collection" || info.name.startsWith("system.")) continue;
    const options = (info as { options?: { changeStreamPreAndPostImages?: { enabled?: boolean } } }).options;
    states[info.name] = options?.changeStreamPreAndPostImages?.enabled === true;
  }
  return states;
}

rs0Test("images-on/off on rs0: a stale digest is refused with no collMod, a fresh one applies, and a re-plan is empty", async () => {
  const rs0 = await openRs0("opsrun_images");
  try {
    for (const name of ["users", "offers", "wallets"]) await rs0.db.createCollection(name);
    // Skipped kinds: the server refuses collMod on both, so the step must not plan them.
    await rs0.db.createCollection("active_users", { viewOn: "users", pipeline: [] });
    await rs0.db.createCollection("metrics", { timeseries: { timeField: "t" } });

    // images-on: digest over three collections, then a fourth appears.
    const stale = digestOf((await rs0.run(["images-on", ...DRY])).stdout);
    assert.deepEqual(rs0.writesSent(), [], "a dry-run sends no write");
    await rs0.db.createCollection("payouts");

    const refused = await rs0.run(["images-on", ...APPLY, "--confirm-plan-digest", stale]);
    assert.equal(refused.code, EXIT.DIGEST_MISMATCH, refused.stderr);
    assert.deepEqual(rs0.writesSent(), [], "a stale digest sends no write");
    assert.deepEqual(await imageStates(rs0.db), { users: false, offers: false, wallets: false, payouts: false });
    const fresh = digestOf(refused.stdout);
    assert.notEqual(fresh, stale);
    assert.ok(refused.stderr.includes(fresh), "the refusal prints the fresh digest");

    assert.equal(digestOf((await rs0.run(["images-on", ...DRY])).stdout), fresh, "the fresh digest is reproducible");
    const applied = await rs0.run(["images-on", ...APPLY, "--confirm-plan-digest", fresh]);
    assert.equal(applied.code, EXIT.OK, applied.stderr);
    assert.deepEqual(rs0.writesSent(), ["collMod", "collMod", "collMod", "collMod"]);
    assert.deepEqual(await imageStates(rs0.db), { users: true, offers: true, wallets: true, payouts: true });

    const replan = await imagesOn.plan(rs0.ctx());
    assert.deepEqual(replan, { eligible: 4, enabled: 4, changes: [] });
    assert.deepEqual(await imagesOn.verify(rs0.ctx(), replan), { ok: true, reasons: [] });

    // images-off mirrors it: a collection created with images on moves the digest.
    const offStale = digestOf((await rs0.run(["images-off", ...DRY])).stdout);
    await rs0.db.createCollection("refunds", { changeStreamPreAndPostImages: { enabled: true } });
    const offRefused = await rs0.run(["images-off", ...APPLY, "--confirm-plan-digest", offStale]);
    assert.equal(offRefused.code, EXIT.DIGEST_MISMATCH, offRefused.stderr);
    assert.equal(rs0.writesSent().length, 4, "the refused images-off sent no write");
    assert.equal((await imageStates(rs0.db)).refunds, true);

    const offApplied = await rs0.run(["images-off", ...APPLY, "--confirm-plan-digest", digestOf(offRefused.stdout)]);
    assert.equal(offApplied.code, EXIT.OK, offApplied.stderr);
    assert.equal(rs0.writesSent().length, 9, "one collMod per enabled collection");
    assert.deepEqual(await imageStates(rs0.db), {
      users: false,
      offers: false,
      wallets: false,
      payouts: false,
      refunds: false,
    });
    assert.deepEqual((await imagesOff.plan(rs0.ctx())).changes, []);
  } finally {
    await rs0.close();
  }
});
