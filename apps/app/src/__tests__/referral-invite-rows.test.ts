import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { mapReferralPointsToInviteRows } from "@mobile/api/referralMapper";
import type { ReferralPointRecord } from "@mobile/api/referralTypes";

/*
 * Founder call 2026-08-14: the invitation table becomes a mobile list — option B from the
 * preview, with the invitee and the points swapped.
 *
 * The four-column table was built at desktop scale (18pt cells, 28pt row padding, 22pt
 * gutters) and squeezed onto a phone, so "7/12/2026 ***????  50 pts  Success" fought for
 * ~85pt a column. Each invite is now one row: who at the top, `date · points` beneath in one
 * grey line, and the status on the right.
 *
 * REUSED, NOT INVENTED: the row rhythm is the Wallet transaction list's and the tag is the
 * shared `StatusPill`. The founder asked for existing design and elements.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

const SCREEN = "src/screens/CustomerReferralScreen.tsx";
const source = read(SCREEN);
const code = source
  .replace(/\/\/.*$/gm, "")
  .replace(/\/\*[\s\S]*?\*\//g, "");

const record = (overrides: Partial<ReferralPointRecord> = {}): ReferralPointRecord =>
  ({
    createdAt: "2026-03-28T00:00:00.000Z",
    point: 120,
    referral_id: { _id: "abcd1234", username: "FriendInvite" },
    type: "add",
    ...overrides,
  }) as ReferralPointRecord;

describe("the invitation list", () => {
  it("drops the four-column table", () => {
    for (const dead of [
      "styles.tableHeader",
      "styles.tableHeaderText",
      "styles.tableRow",
      "styles.tableCell",
    ]) {
      expect(code, `${dead} should be gone`).not.toContain(dead);
    }
    // The column headings only made sense as a table.
    expect(code).not.toContain("invitation.columns");
  });

  it("leads each row with the invitee, not the reward", () => {
    // The person is still the headline. What sits beneath changed: the owner
    // removed quest points from this row (2026-09-10), so the grey line is now
    // the day they joined and the stage beneath it is the ten-purchase count.
    expect(code).toMatch(/styles\.inviteUser[\s\S]{0,120}row\.user/);
    expect(code).toMatch(/styles\.inviteMeta[\s\S]{0,160}Joined \{date\}/);
    expect(code, "quest points left this row").not.toMatch(/row\.point\b/);
  });

  it("keeps the meta line uniform, per the founder's pick", () => {
    // "Plain, same as the date" — the points get no separate emphasis in the row.
    const meta = source.match(/\n(\s*)inviteMeta: \{([\s\S]*?)\n\1\},/);

    expect(meta).toBeTruthy();
    expect(meta![2]).toContain("color: colors.muted");
    expect(meta![2]).not.toContain("fontWeight");
  });

  it("uses the shared StatusPill rather than its own green tag", () => {
    expect(code).toContain("<StatusPill");
    expect(code).not.toContain("invitationStatusPill");
    // The redesign nearly re-introduced the copy this guard exists to stop: a
    // hand-rolled outline pill for "Not shopped". The shared control grew an
    // `outline` tone instead.
    expect(code).not.toContain("inviteNotShopped");
  });

  it("shows money the member actually kept, not a reward that was taken back", () => {
    /*
     * The original defect: every status rendered in the same green pill, so a
     * points reward that had been clawed back read as one the member kept.
     *
     * Quest points left this row on 2026-09-10 and took the status word with
     * them — "Reversed" described a points reversal and had nothing left to
     * describe. The guard survives in the form that still matters: the row's
     * number is CASH that was actually paid. The API sums the payout ledger, so
     * a bonus that was never paid is simply not in the total.
     */
    expect(code).toContain("formatReferralEarned(row.bonusEarned");
    expect(code, "no points figure on this row").not.toMatch(/row\.point\b/);
  });

  it("still filters by tab and still shows the empty state", () => {
    expect(code).toContain("REFERRAL_TAB_CATEGORIES[activeTab]");
    // #1864: the bespoke empty block became the shared CustomerRouteState.
    expect(code).toContain("showEmptyInvites");
    expect(code).toContain("<CustomerRouteState");
  });
});

describe("the point wording", () => {
  it("spells points out in full", () => {
    // Founder call: "pts" -> "points" on this list.
    const [row] = mapReferralPointsToInviteRows([record()]);

    expect(row.point).toBe("120 points");
  });

  it("reports a reversed reward as zero, because none was kept", () => {
    /*
     * A "remove" record carries the point value that was TAKEN BACK. Echoing it would tell a
     * member they earned 80 from an invite that paid nothing — the number and the red tag
     * would contradict each other. Founder call: show what they actually netted.
     */
    const [row] = mapReferralPointsToInviteRows([
      record({ point: 80, type: "remove" }),
    ]);

    expect(row.point).toBe("0 points");
    expect(row.status).toBe("Reversed");
  });

  it("leaves the rest of the app on 'pts'", () => {
    /*
     * The Rating screen and the shared `pointsSuffix` still read "pts". Sweeping those would
     * be a copy change across a screen the founder was not looking at, and each of those
     * strings is translated — so it is flagged rather than done quietly.
     */
    expect(read("src/design/webDesignParity.ts")).toContain('pointsSuffix: "pts"');
  });

  it("keeps the fixtures in step with the mapper", () => {
    // The screen renders fixtures when the backend list is empty; a mismatch here would show
    // "120 pts" and "120 points" in the same list depending on the data source.
    expect(code).not.toMatch(/\d+ pts/);
  });
});
