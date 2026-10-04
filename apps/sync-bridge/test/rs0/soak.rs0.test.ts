// A short kill-and-resume soak in the rs0 tier (#3020 S5): the same runner
// as `npm run soak` (test/soak/soak.ts), 40 s with a kill every 5 to 12 s, on
// a file-backed PGlite. The 1 h done-when run is the documented opt-in
// command, never part of a tier. The second test proves the oracle is not
// vacuous: a tampered raw.docs byte, a dropped raw.docs row and a dropped
// typed row must FAIL the verdict.

import assert from "node:assert/strict";

import { runSoak } from "../soak/soak.ts";
import { rs0Test } from "./harness.ts";

rs0Test(
  "a 40 s kill-and-resume soak: at least 3 kills, every kill restarted, and the mirror equals the source with 0 diffs",
  async (rs) => {
    const report = await runSoak(rs, { durationS: 40, seed: 7, killMinS: 5, killMaxS: 12 });
    assert.deepEqual(report.reasons, []);
    assert.equal(report.verdict, "PASS");
    assert.ok(report.kills >= 3, `${report.kills} kills`);
    assert.equal(report.restarts, report.kills);
    assert.equal(report.oracle.diffs, 0);
    assert.ok(report.oracle.compared > 0);
    assert.ok(report.oracle.rebuilt > 0, "the collection without images was applied through the delta rebuild");
    assert.ok(report.writes.transactions > 0);
  },
  { timeout: 300_000 },
);

rs0Test(
  "the soak's oracle is not vacuous: a tampered raw.docs byte, a dropped raw.docs row and a dropped typed row FAIL",
  async (rs) => {
    const report = await runSoak(rs, {
      durationS: 15,
      seed: 11,
      killMinS: 4,
      killMaxS: 8,
      beforeOracle: (scenario) =>
        scenario.backend.read(async (sql) => {
          const { rows } = await sql.query<{ ns: string; id: Uint8Array; doc: Uint8Array }>(
            "SELECT ns, id, doc FROM raw.docs WHERE ns LIKE '%.docs' ORDER BY id LIMIT 2",
          );
          assert.equal(rows.length, 2, "the soak mirrored at least two documents");
          const [tampered, dropped] = rows as [(typeof rows)[number], (typeof rows)[number]];
          const doc = new Uint8Array(tampered.doc);
          // A byte of the first field's name: still well-formed, no longer equal.
          doc[5] = doc[5]! ^ 0x01;
          await sql.query("UPDATE raw.docs SET doc = $1::bytea WHERE ns = $2::text AND id = $3::bytea", [doc, tampered.ns, tampered.id]);
          await sql.query("DELETE FROM raw.docs WHERE ns = $1::text AND id = $2::bytea", [dropped.ns, dropped.id]);
          const typed = await sql.query("DELETE FROM identity.siwenonces WHERE id = (SELECT min(id) FROM identity.siwenonces)");
          assert.equal(typed.rowCount, 1, "the soak wrote at least one typed row");
        }),
    });
    assert.equal(report.verdict, "FAIL");
    assert.equal(report.oracle.diffs, 1);
    assert.equal(report.oracle.missing, 1);
    assert.ok(report.oracle.typedMismatches >= 1);
    assert.ok(report.reasons!.some((reason) => reason.startsWith("1 documents differ")));
  },
  { timeout: 300_000 },
);
