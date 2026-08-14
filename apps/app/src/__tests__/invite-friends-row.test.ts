import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { EN_VALUE_TO_KEY, MESSAGES } from "@mobile/i18n/messages";
import { countReferralInvites } from "@mobile/api/referralMapper";
import type { ReferralPointRecord } from "@mobile/api/referralTypes";

/*
 * Founder call 2026-08-14, option C of three shown in preview: the Invite your Friends row
 * stacks — the top row is the destination, Copy Link drops beneath it at full width.
 *
 * WHY IT READ AS UN-CLICKABLE: its neighbours are plain rows on white, while this one is a
 * blue card with a green button inside it, which reads as a banner CONTAINING an action. Its
 * left half was already a button, but carried no affordance on a phone — the only feedback
 * was a hover tint, and phones do not hover.
 *
 * AND THE COUNT WAS A LIE: `Invited : 2` was a hardcoded literal, so every member saw 2. It
 * was also absent from the catalog, so Thai members saw English. The template
 * `Invited : {count}` already existed WITH Thai and nothing used it.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const SCREEN = "src/screens/CustomerProfileScreen.tsx";
const source = fs.readFileSync(path.join(mobileRoot, SCREEN), "utf8");
const code = source
  .replace(/\/\/.*$/gm, "")
  .replace(/\/\*[\s\S]*?\*\//g, "");

const record = (
  referral: ReferralPointRecord["referral_id"],
  type = "add",
): ReferralPointRecord => ({ referral_id: referral, type }) as ReferralPointRecord;

describe("countReferralInvites", () => {
  it("counts people, not point records", () => {
    /*
     * A reversal is a SECOND record for a referral that already has an add. Counting records
     * would report two invites for one friend, which is how a number like this quietly
     * becomes wrong.
     */
    const count = countReferralInvites([
      record({ _id: "aaa", username: "One" }),
      record({ _id: "aaa", username: "One" }, "remove"),
      record({ _id: "bbb", username: "Two" }),
    ]);

    expect(count).toBe(2);
  });

  it("handles the populated and the bare-id shapes alike", () => {
    // The backend populates `referral_id` sometimes and returns a bare id other times.
    expect(countReferralInvites([record({ _id: "aaa" }), record("aaa")])).toBe(1);
  });

  it("ignores a record it cannot attribute to anyone", () => {
    expect(countReferralInvites([record(null), record(undefined)])).toBe(0);
  });

  it("is zero for an empty list", () => {
    expect(countReferralInvites([])).toBe(0);
  });
});

describe("the Invite your Friends row", () => {
  it("shows a real count, never the hardcoded one", () => {
    expect(code).not.toContain('tc("Invited : 2")');
    expect(code).toContain("countReferralInvites");
  });

  it("uses the catalog template that already had Thai", () => {
    expect(code).toContain("Invited : {count}");
  });

  it("says nothing at all until the count is known", () => {
    /*
     * A subtitle rendered before the list resolves would show a number that is merely the
     * default — which is the same defect in a new costume. It appears only once real.
     */
    expect(code).toMatch(/invitedCount !== null \?/);
  });

  it("stacks, with the destination above and Copy Link beneath at full width", () => {
    expect(code).toContain("inviteLinkRow");
    expect(code).toContain("inviteCopyButtonWide");
  });

  it("marks the destination with the app's own chevron", () => {
    // The affordance the row was missing. Its neighbours are plain rows, so this is what
    // distinguishes "goes somewhere" from "is a poster".
    expect(code).toContain("ChevronRightIcon");
  });

  it("keeps both tap targets, each named for assistive tech", () => {
    expect(code).toContain('tc("Open referral page")');
    expect(code).toContain("handleCopyLink");
  });
});

describe("the copy reaches Thai", () => {
  it("Invited : {count}", () => {
    // `tc()` resolves Thai by the ENGLISH string; the old literal was not in the catalog at
    // all, so Thai members read English.
    const key = EN_VALUE_TO_KEY.get("Invited : {count}");

    expect(key, '"Invited : {count}" is not in the catalog').toBeDefined();
    expect(MESSAGES.th[key!]).toBe("เชิญแล้ว : {count}");
  });
});
