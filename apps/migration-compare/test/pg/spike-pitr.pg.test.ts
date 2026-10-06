// The S4/S5 spike harness (#3017 K15) on a real postgres:18: back-to-back
// marker transactions with the server's microsecond clock, and a snapshot
// exported by a second session between two markers, imported through the
// local snapshot provider, judged as the restore it stands in for. PGlite
// cannot run this: it has one session and a millisecond clock.

import assert from "node:assert/strict";

import { exportSnapshot, localSnapshotProvider } from "../../src/point/local-snapshot.ts";
import type { ComparePoint } from "../../src/point/select.ts";
import { connectPg } from "../../src/sql/pg.ts";
import { writeMarkers, type Marker } from "../../spike/pitr/markers.ts";
import { judgeRestore, readRestored } from "../../spike/pitr/reader.ts";
import { timeUntilReady } from "../../spike/pitr/timer.ts";
import { freshDatabase, pgTest } from "./harness.ts";

/** The local provider ignores the point; this one names the group restored. */
function pointOf(markers: readonly Marker[], index: number): ComparePoint {
  const at = markers[index]!;
  const next = markers[index + 1]!;
  return {
    t0Key: 0n,
    expectedSeq: at.seq,
    nextSeq: next.seq,
    nextLsnBefore: next.lsnBefore,
    notBeforeUs: at.startUs,
    beforeUs: next.startUs,
    targetUs: next.startUs,
  };
}

pgTest("back-to-back markers, and a snapshot exported between two of them, judged at, before and after a commit", async () => {
  const db = await freshDatabase();
  const writer = await db.connect();
  const holder = await db.connect({ readOnly: true });
  const exported: Awaited<ReturnType<typeof exportSnapshot>>[] = [];
  try {
    // Zero gap: marker 4 begins as soon as marker 3's COMMIT returns, after
    // the snapshot is exported from the other session.
    const markers = await writeMarkers(writer, {
      count: 6,
      gapMs: 0,
      async onMarker(marker) {
        if (marker.seq === 3n) exported.push(await exportSnapshot(holder));
      },
    });
    assert.deepEqual(
      markers.map((m) => m.seq),
      [1n, 2n, 3n, 4n, 5n, 6n],
    );
    for (const [n, m] of markers.entries()) {
      // The INSERT runs between the start and the commit clock, and COMMIT
      // between the commit clock and the acknowledgement.
      assert.ok(m.startUs < m.commitClockUs, `marker ${n}: no time between its start and commit clock`);
      assert.ok(m.commitClockUs < m.ackedUs, `marker ${n}: no time between its commit clock and acknowledgement`);
      const next = markers[n + 1];
      if (next !== undefined) assert.ok(next.startUs >= m.ackedUs, `marker ${n + 1}: started before ${n} was acknowledged`);
    }
    assert.equal(exported.length, 1, "one snapshot is exported, after marker 3");
    const snapshotId = exported[0]!.snapshotId;

    const opened = await localSnapshotProvider({ connect: () => connectPg(db.url), snapshotId }).open(pointOf(markers, 2));
    let restored: Awaited<ReturnType<typeof readRestored>>;
    try {
      restored = await readRestored(opened.session);
    } finally {
      await opened.close();
    }
    const [m2, m3, m4] = [markers[1]!, markers[2]!, markers[3]!];
    assert.deepEqual(restored, { seq: m3.seq, startUs: m3.startUs });
    const at = (targetUs: bigint) => judgeRestore(markers, targetUs, restored);

    // After commit 3, and at the compare's own target for group 3.
    assert.equal(at(m3.ackedUs).verdict, "MATCH");
    const compareTarget = at(m4.startUs);
    assert.equal(compareTarget.verdict, "MATCH");
    assert.equal(compareTarget.target_minus_compare_target_us, "0");
    // Just before commit 3, and after commit 2: the snapshot holds a commit after the target.
    assert.equal(at(m3.commitClockUs - 1n).verdict, "MISMATCH");
    assert.equal(at(m2.ackedUs).verdict, "MISMATCH");
    // At commit 3: inside [commit_clock, acked), so either side is possible.
    const atCommit = at(m3.commitClockUs);
    assert.equal(atCommit.verdict, "UNCERTAIN");
    assert.equal(atCommit.included_at_target, true);
    assert.equal(atCommit.gap_to_nearest_commit_us, "0");
    // After commit 4: the snapshot is missing a commit before the target.
    assert.equal(at(m4.ackedUs).verdict, "MISMATCH");
  } finally {
    for (const snapshot of exported) await snapshot.release();
    await holder.end();
    await writer.end();
    await db.drop();
  }
});

pgTest("the timer sees a live server accept a read-only session on its first attempt", async () => {
  const db = await freshDatabase();
  try {
    const result = await timeUntilReady(
      {
        connect: () => connectPg(db.url),
        nowMs: () => Math.round(performance.now()),
        sleep: () => Promise.resolve(),
      },
      { intervalMs: 1_000, timeoutMs: 60_000 },
    );
    assert.equal(result.ready, true);
    assert.equal(result.attempts, 1);
    assert.equal(result.last_error, null);
    assert.ok(result.elapsed_ms >= 0);
  } finally {
    await db.drop();
  }
});
