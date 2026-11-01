import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { tryMockAdminFeaturesRequest } from "@/lib/mockAdminFeatures";

/**
 * 18B (#4812, R119) slice 3b: the admin reads the fields the API sends for a
 * paid referral bonus the clawback took back, and the mock serves them under
 * the same names. `apps/admin` does not depend on the API, so each rule is
 * pinned to the one API site that writes the field: the block is captured
 * from source, must match exactly once, and the field is asserted inside it.
 * A rename or a removal at that site fails here, even when the same name is
 * still written somewhere else in the file. No capture leans on a comment.
 */

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const read = (path: string) => readFileSync(resolve(REPO_ROOT, path), "utf8");

const SERVICE = read("apps/api/src/admin/referrals/referrals.service.ts");
const RECEIPT = read("apps/api/src/admin/referrals/referral-receipt.ts");
const REWARD_RECORD = read("apps/api/src/admin/rewards/reward-record.ts");
const PARSER = read("apps/admin/src/lib/api/adminModulesApi.ts");
const CONVERSION_TYPE = read("apps/admin/src/lib/conversionType.ts");

type Obj = Record<string, unknown>;

/** R119 pins: the single block `pattern` captures in `source`, never 0 or 2. */
function block(source: string, pattern: RegExp, label: string): string {
  const matches = [...source.matchAll(new RegExp(pattern.source, "g"))];
  expect(matches.length, `${label} must match exactly once`).toBe(1);
  return matches[0]![0];
}

/** R119 pins: the one capture `pattern` finds in `site`, or a failure. */
function onlyCapture(site: string, pattern: RegExp, label: string): string[] {
  const matches = [...site.matchAll(new RegExp(pattern.source, "g"))];
  expect(matches.length, `${label} must be set exactly once`).toBe(1);
  return matches[0]!.slice(1);
}

/**
 * (a, R119) The field the ledger row of `listPayouts` sets from its take-back.
 */
function ledgerField(): string {
  const method = block(
    SERVICE,
    /\n {2}async listPayouts\([\s\S]*?\n {2}\}\n/,
    "listPayouts",
  );
  const row = block(
    method,
    /data: rows\.map\(\(r\) => \{[\s\S]*?\n {6}\}\),/,
    "listPayouts ledger row",
  );
  // R119: read from the same input as the row's own state.
  expect(row).toMatch(/state: referralBonusStateOf\(input\),/);
  const [field] = onlyCapture(
    row,
    /\{ (\w+): referralBonusTakenBackOf\(input\) \}/,
    "the ledger row's taken-back field",
  );
  return field!;
}

/**
 * (b, R119) The field each line of `buildReferralReceipt` sets from its
 * take-back.
 */
function receiptField(): string {
  const fn = block(
    RECEIPT,
    /\nexport function buildReferralReceipt\([\s\S]*?\n\}\n/,
    "buildReferralReceipt",
  );
  expect(fn).toMatch(/const takenBack = referralBonusTakenBackOf\(input\);/);
  const line = block(
    fn,
    /const line: ReferralReceiptLine = \{[\s\S]*?\n {4}\};/,
    "receipt line",
  );
  const [field] = onlyCapture(
    line,
    /\.\.\.\(takenBack \? \{ (\w+): takenBack \} : \{\}\),/,
    "the receipt line's taken-back field",
  );
  return field!;
}

/**
 * (c, R119) The fields the answer of `getInsights` counts taken-back bonuses
 * in: the THB bonuses inside Bonus paid, and each other currency's line.
 */
function insightsFields(): { thb: string; list: string; other: string } {
  const method = block(
    SERVICE,
    /\n {2}async getInsights\([\s\S]*?\n {2}\}\n/,
    "getInsights",
  );
  expect(method).toMatch(
    /const takenBack = takenBackByCurrencyOf\(withStates\);/,
  );
  const answer = block(
    method,
    /\n {4}return \{\n {6}range: window\.range,[\s\S]*?\n {4}\};/,
    "getInsights return",
  );
  // R119: Bonus paid stays gross; nothing taken back is subtracted from it.
  expect(answer).toMatch(/\n {6}bonus_paid: paid\.thbSatang \/ 100,\n/);
  const [thb] = onlyCapture(
    answer,
    /\{ (\w+): takenBack\.get\(REFERRAL_CURRENCY\) \}/,
    "the THB taken-back count",
  );
  const [list, other] = onlyCapture(
    answer,
    /(\w+): paid\.others\.map\(\(other\) => \(\{[\s\S]*?\{ (\w+): takenBack\.get\(other\.currency\) \}[\s\S]*?\}\)\),/,
    "each other currency's taken-back count",
  );
  return { thb: thb!, list: list!, other: other! };
}

function mock(path: string[], query: Record<string, string> = {}): Obj {
  const result = tryMockAdminFeaturesRequest({
    method: "GET",
    path,
    searchParams: new URLSearchParams(query),
    body: undefined,
  });
  expect(result?.status, path.join("/")).toBe(200);
  return result?.body as Obj;
}

describe("taken-back referral bonus: API, parser and mock agree (18B #4812, R119)", () => {
  it("(a) listPayouts' ledger row sets taken_back from referralBonusTakenBackOf(input) (R119)", () => {
    expect(ledgerField()).toBe("taken_back");
  });

  it("(b) buildReferralReceipt's line sets taken_back from referralBonusTakenBackOf(input) (R119)", () => {
    expect(receiptField()).toBe("taken_back");
  });

  it("(c) getInsights' answer counts the THB bonuses taken back in bonus_paid_taken_back and each other currency's in taken_back_count (R119)", () => {
    expect(insightsFields()).toEqual({
      thb: "bonus_paid_taken_back",
      list: "bonus_paid_other_currencies",
      other: "taken_back_count",
    });
  });

  it("(d) partnerReversalRowFromAdjustment marks a referral bonus line partner_reversal_subject: 'referral_bonus', which the admin reads (R119)", () => {
    const fn = block(
      REWARD_RECORD,
      /\nexport function partnerReversalRowFromAdjustment\([\s\S]*?\n\}\n/,
      "partnerReversalRowFromAdjustment",
    );
    expect(fn).toMatch(/row_kind: 'partner_reversal',/);
    expect(fn).toMatch(/partner_reversal_kind: kind,/);
    const [subject, key, value] = onlyCapture(
      fn,
      /line\.subject === '(\w+)'\s*\?\s*\{ (\w+): '(\w+)' \}/,
      "the line's subject mark",
    );
    expect([subject, key, value]).toEqual([
      "referral_bonus",
      "partner_reversal_subject",
      "referral_bonus",
    ]);
    // R119: the admin's one reading of it, which every row title goes through.
    const title = block(
      CONVERSION_TYPE,
      /\nexport function referralBonusLineTitle\([\s\S]*?\n\}\n/,
      "referralBonusLineTitle",
    );
    expect(title).toContain(`row.${key} !== "${value}"`);
  });

  it("(e) the admin mock serves the field names the parser reads, which are the API's (R119)", () => {
    const ledger = ledgerField();
    const receipt = receiptField();
    const insights = insightsFields();

    // R119: the parser reads those names, each in its own reader.
    expect(
      block(
        PARSER,
        /\nexport async function getReferralPayouts\([\s\S]*?\n\}\n/,
        "getReferralPayouts",
      ),
    ).toContain(`takenBackOf(row.${ledger})`);
    expect(
      block(
        PARSER,
        /\nexport async function getReferralReceipt\([\s\S]*?\n\}\n/,
        "getReferralReceipt",
      ),
    ).toContain(`takenBackOf(line.${receipt})`);
    const insightsReader = block(
      PARSER,
      /\nexport async function getReferralInsights\([\s\S]*?\n\}\n/,
      "getReferralInsights",
    );
    expect(insightsReader).toContain(`data?.${insights.thb}`);
    expect(insightsReader).toContain(`data?.${insights.list}`);
    expect(insightsReader).toContain(`other.${insights.other}`);

    // R119: the mock serves them, one open and one final take-back in the
    // ledger.
    const rows = (
      mock(["admin", "referral-payouts"], { page: "1", limit: "1000" })
        .data as Obj[]
    ).filter((row) => ledger in row);
    expect(rows.map((row) => row[ledger]).sort()).toEqual(["final", "open"]);
    expect(rows.every((row) => row.state === "paid")).toBe(true);

    // R119: the same two on that friend's receipt.
    const friendId = String((rows[0]!.friend as Obj)._id);
    const lines = (
      mock(["admin", "referrals", friendId, "receipt"]).lines as Obj[]
    ).filter((line) => receipt in line);
    expect(lines.map((line) => line[receipt]).sort()).toEqual([
      "final",
      "open",
    ]);

    // R119: and their counts in the insights, whole numbers above 0: the THB
    // ones, and one other currency's line.
    const answer = mock(["admin", "referral-insights"], { range: "30d" });
    expect(answer[insights.thb]).toBe(2);
    const counted = (answer[insights.list] as Obj[]).filter(
      (line) => insights.other in line,
    );
    expect(counted.map((line) => line[insights.other])).toEqual([1]);
  });
});
