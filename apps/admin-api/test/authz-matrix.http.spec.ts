import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { allCasesFor, httpCases, matrixApp, replayCase } from "./support/authz-matrix.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

// The S1 golden authorization matrix (recorded from Nest's real guards),
// replayed over HTTP through the admin-api pipeline for every W1 role-gated
// GET op: each case's useradmins and admin_roles rows are written the
// bridge's way, read back by identity.admin_session_snapshot, decoded, and
// judged by authorizeAdminRequest behind the freshness gate. Every case must
// get Nest's answer. Non-GET ops wait for the body parsers (S3).

/** The eight W1a reads S2 serves: home layout, app chrome, auth-provider availability, app-open popups, floating widget, flash sales, countries, landing rails. */
const S2_READS = [288, 285, 282, 279, 589, 583, 78, 307];
/** The other W1 role-gated GET ops: market availability, top brands and the three banner reads. */
const OTHER_W1_READS = [76, 305, 333, 335, 337];

let database: AdminDatabase;
beforeAll(async () => {
  database = await adminDatabase();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterAll(async () => {
  vi.restoreAllMocks();
  await database.close();
});

for (const [title, indexes] of [
  ["the eight S2 reads", S2_READS],
  ["the other W1 GET ops", OTHER_W1_READS],
] as const) {
  const cases = httpCases(indexes);
  const app = matrixApp([...new Set(cases.map((entry) => `${entry.op.method} ${entry.op.path}`))]);

  describe(`golden authorization matrix over HTTP and SQL: ${title}`, () => {
    it("replays every case of these ops that an HTTP request can carry", () => {
      const all = allCasesFor(indexes);
      expect(new Set(cases.map((entry) => entry.op.index))).toEqual(new Set(indexes));
      // Only headers with leading or trailing whitespace are left to the kernel's direct replay.
      expect(all.length - cases.length).toBeLessThanOrEqual(2 * indexes.length);
    });
    for (const entry of cases) {
      it(entry.id, async () => {
        await replayCase(app, database, entry);
      });
    }
  });
}
