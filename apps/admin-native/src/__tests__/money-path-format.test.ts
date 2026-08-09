import { describe, expect, it } from "vitest";

import {
  ABSENT,
  formatAmount,
  formatStatus,
  formatText,
} from "@admin/money-path/formatMoney";

describe("formatAmount", () => {
  it("groups thousands", () => {
    expect(formatAmount(1234567)).toBe("1,234,567");
    expect(formatAmount(999)).toBe("999");
  });

  it("keeps two decimals only when there is a fraction", () => {
    // 500 must not render "500.00" — the web screen shows "500", and a
    // parallel run compares the strings.
    expect(formatAmount(500)).toBe("500");
    expect(formatAmount(500.5)).toBe("500.50");
    expect(formatAmount(1234.567)).toBe("1,234.57");
  });

  it("renders an ABSENT amount as a dash, NEVER as zero", () => {
    // `?? 0` here would state that a payout is zero. That is a claim about
    // money, not a missing value.
    for (const value of [undefined, null, "", "500", NaN, Infinity]) {
      expect(formatAmount(value), String(value)).toBe(ABSENT);
    }
    expect(ABSENT).not.toBe("0");
  });

  it("renders a real zero as zero", () => {
    // Absent and zero must stay distinguishable in both directions.
    expect(formatAmount(0)).toBe("0");
  });

  it("appends the currency when one is given", () => {
    // A bare "500" beside a USD payout is a 30x misread against THB.
    expect(formatAmount(500, "USD")).toBe("500 USD");
    expect(formatAmount(undefined, "USD")).toBe(ABSENT);
  });

  it("groups negatives without splitting the sign", () => {
    expect(formatAmount(-1234567)).toBe("-1,234,567");
  });

  it("does not vary by locale", () => {
    // Deliberately not Intl.NumberFormat: a device set to th-TH must render
    // the same string as the web screen it is reconciled against.
    expect(formatAmount(1234.5)).toBe("1,234.50");
  });
});

describe("formatStatus", () => {
  it("passes the server's word through untouched", () => {
    // Relabelling "pending" to "Awaiting review" makes the native screen
    // disagree with the web screen, and a reconciliation that has to account
    // for relabelling stops catching real differences.
    expect(formatStatus("pending")).toBe("pending");
    expect(formatStatus("REJECTED")).toBe("REJECTED");
  });

  it("marks a missing status rather than inventing one", () => {
    for (const value of [undefined, null, "", "   ", 3]) {
      expect(formatStatus(value), String(value)).toBe(ABSENT);
    }
  });
});

describe("formatText", () => {
  it("shows what is there and marks what is not", () => {
    expect(formatText("ops@gogocash.co")).toBe("ops@gogocash.co");
    expect(formatText(0)).toBe("0");
    expect(formatText("  ")).toBe(ABSENT);
    expect(formatText(undefined)).toBe(ABSENT);
    expect(formatText(NaN)).toBe(ABSENT);
  });
});
