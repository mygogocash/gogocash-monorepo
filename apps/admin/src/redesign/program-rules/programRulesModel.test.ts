import { describe, expect, it } from "vitest";

import type { ProgrammeRulesReportRow } from "@/lib/api/programmeRulesApi";

import {
  cashbackAnswer,
  DEFAULT_PROGRAM_RULE_FRAME,
  emptyCopyFor,
  isProgramRuleFrameKey,
  partnerIdLine,
  partnerTermsLine,
  PROGRAM_RULE_FRAMES,
  programsUnit,
  recordedRulesLine,
  rowMatchesSearch,
} from "./programRulesModel";

function row(
  patch: Partial<ProgrammeRulesReportRow> = {},
): ProgrammeRulesReportRow {
  return {
    offer_id: "o1",
    name: "Lazada TH",
    source: "involve",
    programme_id: "4648",
    countries: ["TH"],
    cashback_allowed: true,
    checked_on: "2026-09-12",
    rules_cashback: "allowed",
    partner_terms_cashback: "allowed",
    partner_terms_from: "sync",
    prohibited_methods: [],
    has_rules: true,
    go_live_block: null,
    terms_changed_since_check: false,
    recheck_due: false,
    prohibits_cashback: false,
    ...patch,
  };
}

describe("programRulesModel (#4225)", () => {
  it("keeps four frames and picks prohibit-cashback first", () => {
    expect(PROGRAM_RULE_FRAMES).toHaveLength(4);
    expect(DEFAULT_PROGRAM_RULE_FRAME).toBe("prohibit-cashback");
    expect(PROGRAM_RULE_FRAMES[0]?.key).toBe(DEFAULT_PROGRAM_RULE_FRAME);
    expect(isProgramRuleFrameKey("check-again")).toBe(true);
    expect(isProgramRuleFrameKey("all")).toBe(false);
  });

  it("matches each frame against the row flags the server sends", () => {
    const prohibit = row({ prohibits_cashback: true });
    const terms = row({ terms_changed_since_check: true });
    const missing = row({ has_rules: false });
    const recheck = row({ recheck_due: true });

    expect(PROGRAM_RULE_FRAMES[0]?.match(prohibit)).toBe(true);
    expect(PROGRAM_RULE_FRAMES[1]?.match(terms)).toBe(true);
    expect(PROGRAM_RULE_FRAMES[2]?.match(missing)).toBe(true);
    expect(PROGRAM_RULE_FRAMES[3]?.match(recheck)).toBe(true);
    expect(PROGRAM_RULE_FRAMES[0]?.match(terms)).toBe(false);
  });

  it("makes No bold and keeps Yes / Not clear calm", () => {
    expect(cashbackAnswer("prohibited")).toEqual({ label: "No", bold: true });
    expect(cashbackAnswer("allowed")).toEqual({ label: "Yes", bold: false });
    expect(cashbackAnswer("unknown")).toEqual({
      label: "Not clear",
      bold: false,
    });
    expect(cashbackAnswer(null)).toEqual({ label: "Not clear", bold: false });
  });

  it("formats recorded rules and partner terms with the check date", () => {
    const recorded = recordedRulesLine(
      row({ rules_cashback: "prohibited", checked_on: "2026-09-12" }),
    );
    expect(recorded.answer).toEqual({ label: "No", bold: true });
    expect(recorded.detail).toBe("Checked 12/09/2026");

    expect(recordedRulesLine(row({ has_rules: false })).answer.label).toBe(
      "None yet",
    );

    const terms = partnerTermsLine(
      row({
        partner_terms_cashback: "prohibited",
        partner_terms_from: "stored_text",
      }),
    );
    expect(terms.answer).toEqual({ label: "No", bold: true });
    expect(terms.detail).toBe("Stored text");

    expect(
      partnerTermsLine(
        row({ partner_terms_cashback: null, partner_terms_from: null }),
      ).answer.label,
    ).toBe("No partner text");
  });

  it("builds the partner id line and searches name / id / source", () => {
    expect(partnerIdLine(row())).toBe("involve:4648");
    expect(partnerIdLine(row({ programme_id: null, source: "impact" }))).toBe(
      "impact",
    );

    expect(rowMatchesSearch(row(), "lazada")).toBe(true);
    expect(rowMatchesSearch(row(), "4648")).toBe(true);
    expect(rowMatchesSearch(row(), "involve")).toBe(true);
    expect(rowMatchesSearch(row(), "missing")).toBe(false);
  });

  it("names the empty copy per frame and pluralises programs", () => {
    expect(emptyCopyFor("prohibit-cashback").title).toBe(
      "No live program prohibits cashback",
    );
    expect(emptyCopyFor("check-again").title).toMatch(/check again/i);
    expect(programsUnit(1)).toBe("program");
    expect(programsUnit(2)).toBe("programs");
  });
});
