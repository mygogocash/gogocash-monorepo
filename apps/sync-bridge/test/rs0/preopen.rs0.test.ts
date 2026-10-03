import assert from "node:assert/strict";

import { preOpenCheck } from "../../src/capture/preopen.ts";
import { marker, rs0Test } from "./harness.ts";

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
