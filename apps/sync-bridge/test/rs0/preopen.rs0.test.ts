import assert from "node:assert/strict";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { preOpenCheck } from "../../src/capture/preopen.ts";
import { marker, rs0Test, type Rs0 } from "./harness.ts";

rs0Test("an archive start of Timestamp(1,1) is before the oplog: RESEED", async (rs) => {
  assert.deepEqual(await preOpenCheck(rs.client, { kind: "archive", startAt: { t: 1, i: 1 } }, new Date()), {
    ok: false,
    code: "START_BEFORE_OPLOG",
    reseed: true,
  });
});

rs0Test("a fresh archive start passes with marginSeconds 0, and fails the default 24 h margin", async (rs) => {
  const db = rs.database("preopen");
  const start = (await marker(db)).at;
  // Throwaway set only: a numeric expiry makes the image window checkable.
  await rs.setImageExpiry(3600);
  assert.deepEqual(await preOpenCheck(rs.client, { kind: "archive", startAt: start }, new Date(), { marginSeconds: 0 }), {
    ok: true,
  });
  // Negative control: a set minutes old cannot hold 24 h of oplog before the start.
  assert.deepEqual(await preOpenCheck(rs.client, { kind: "archive", startAt: start }, new Date()), {
    ok: false,
    code: "START_MARGIN_TOO_SMALL",
    reseed: true,
  });
  await rs.setImageExpiry("off");
  assert.deepEqual(await preOpenCheck(rs.client, { kind: "archive", startAt: start }, new Date(), { marginSeconds: 0 }), {
    ok: false,
    code: "PREIMAGE_EXPIRY_OFF",
    reseed: false,
  });
});

rs0Test("a resume start passes the always-on checks on a real 8.0 replica set", async (rs) => {
  const db = rs.database("preopen_resume");
  await marker(db);
  const token = new Uint8Array([5, 0, 0, 0, 0]);
  assert.deepEqual(await preOpenCheck(rs.client, { kind: "resume", token }, new Date()), { ok: true });
});

/** The ts of the live oplog's first entry. */
async function firstOplogEntry(rs: Rs0): Promise<OplogTs> {
  const reply = await rs.client.db("local").command({
    find: "oplog.rs",
    filter: {},
    sort: { $natural: 1 },
    projection: { ts: 1, _id: 0 },
    limit: 1,
    singleBatch: true,
  });
  const ts = reply.cursor?.firstBatch?.[0]?.ts as { t: number; i: number } | undefined;
  assert.ok(ts, "the replica set has an oplog entry");
  return { t: ts.t, i: ts.i };
}

rs0Test("clear-halt's resume check: resumeAt against the real oplog and image window", async (rs) => {
  const db = rs.database("preopen_resume_at");
  const at = (await marker(db)).at;
  const first = await firstOplogEntry(rs);
  // Throwaway set only: a numeric expiry, an hour longer than the set's
  // oplog, makes the image window checkable at every resume point below.
  const expiry = Math.max(3600, Math.floor(Date.now() / 1000) - first.t + 3600);
  await rs.setImageExpiry(expiry);
  const resume = { kind: "resume", token: new Uint8Array([5, 0, 0, 0, 0]) } as const;

  // Before the first oplog entry the stored token can no longer resume.
  assert.deepEqual(await preOpenCheck(rs.client, resume, new Date(), { resumeAt: { t: 1, i: 1 } }), {
    ok: false,
    code: "RESUME_BEFORE_OPLOG",
    reseed: true,
  });
  // At the first entry, or at a later write, with margin 0: inside both windows.
  for (const resumeAt of [first, at]) {
    assert.deepEqual(await preOpenCheck(rs.client, resume, new Date(), { resumeAt, marginSeconds: 0 }), { ok: true });
  }
  // The default 24 h margin: a fresh set holds less than that before the
  // resume point. Still a pass, flagged for the margin-low page.
  assert.deepEqual(await preOpenCheck(rs.client, resume, new Date(), { resumeAt: at }), { ok: true, marginLow: true });
  // expireAfterSeconds after the resume point its images have expired.
  const expired = new Date((at.t + expiry) * 1000);
  assert.deepEqual(await preOpenCheck(rs.client, resume, expired, { resumeAt: at, marginSeconds: 0 }), {
    ok: false,
    code: "RESUME_TOO_OLD_FOR_IMAGES",
    reseed: true,
  });
  // With expiry off the images live as long as the oplog, which still covers it.
  await rs.setImageExpiry("off");
  assert.deepEqual(await preOpenCheck(rs.client, resume, expired, { resumeAt: at, marginSeconds: 0 }), { ok: true });
});
