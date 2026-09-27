import { describe, expect, it } from "vitest";
import {
  amountBand,
  ltvBand,
  pointsBand,
  queryLengthBand,
  referrerCohortBand,
  SUPPORT_MESSAGE_LENGTH_BANDS,
  supportMessageLengthBand,
  UNREAD_COUNT_BANDS,
  unreadCountBand,
} from "../bands";

describe("amountBand", () => {
  it("buckets amounts into PDPA-safe ranges instead of exact values", () => {
    expect(amountBand(0)).toBe("0-100");
    expect(amountBand(50)).toBe("0-100");
    expect(amountBand(100)).toBe("100-500");
    expect(amountBand(499.99)).toBe("100-500");
    expect(amountBand(500)).toBe("500-1000");
    expect(amountBand(1000)).toBe("1000-5000");
    expect(amountBand(5000)).toBe("5000+");
    expect(amountBand(999999)).toBe("5000+");
  });

  it('returns "unknown" for non-finite / missing amounts (never leaks a raw value)', () => {
    expect(amountBand(undefined)).toBe("unknown");
    expect(amountBand(null)).toBe("unknown");
    expect(amountBand(Number.NaN)).toBe("unknown");
    expect(amountBand(-5)).toBe("unknown");
  });
});

describe("pointsBand", () => {
  it("buckets point totals into PDPA-safe ranges instead of exact values", () => {
    expect(pointsBand(0)).toBe("0-100");
    expect(pointsBand(50)).toBe("0-100");
    expect(pointsBand(100)).toBe("100-500");
    expect(pointsBand(499.99)).toBe("100-500");
    expect(pointsBand(500)).toBe("500-1000");
    expect(pointsBand(1000)).toBe("1000-5000");
    expect(pointsBand(5000)).toBe("5000-25000");
    expect(pointsBand(24999)).toBe("5000-25000");
    expect(pointsBand(25000)).toBe("25000+");
    expect(pointsBand(999999)).toBe("25000+");
  });

  it('returns "unknown" for non-finite / missing points (never leaks a raw value)', () => {
    expect(pointsBand(undefined)).toBe("unknown");
    expect(pointsBand(null)).toBe("unknown");
    expect(pointsBand(Number.NaN)).toBe("unknown");
    expect(pointsBand(-5)).toBe("unknown");
  });
});

describe("ltvBand", () => {
  it("buckets predicted LTV into PDPA-safe ranges instead of exact values", () => {
    expect(ltvBand(0)).toBe("0-100");
    expect(ltvBand(50)).toBe("0-100");
    expect(ltvBand(100)).toBe("100-500");
    expect(ltvBand(499.99)).toBe("100-500");
    expect(ltvBand(500)).toBe("500-1000");
    expect(ltvBand(1000)).toBe("1000-5000");
    expect(ltvBand(5000)).toBe("5000+");
    expect(ltvBand(999999)).toBe("5000+");
  });

  it('returns "unknown" for non-finite / missing LTV (never leaks a raw value)', () => {
    expect(ltvBand(undefined)).toBe("unknown");
    expect(ltvBand(null)).toBe("unknown");
    expect(ltvBand(Number.NaN)).toBe("unknown");
    expect(ltvBand(-5)).toBe("unknown");
  });
});

describe("referrerCohortBand", () => {
  it("bands a referrer id into a 16-bucket cohort without returning the raw id", () => {
    const id = "68bf99fed9667685c1637607";
    expect(referrerCohortBand(id)).toBe("r7");
    expect(referrerCohortBand(id)).not.toContain(id);
  });

  it('returns "unknown" for empty / non-hex input', () => {
    expect(referrerCohortBand("")).toBe("unknown");
    expect(referrerCohortBand(undefined)).toBe("unknown");
    expect(referrerCohortBand("!!!")).toBe("unknown");
  });
});

describe("queryLengthBand", () => {
  it("buckets query lengths into PDPA-safe ranges instead of the raw term", () => {
    expect(queryLengthBand(0)).toBe("0");
    expect(queryLengthBand(1)).toBe("1-2");
    expect(queryLengthBand(2)).toBe("1-2");
    expect(queryLengthBand(3)).toBe("3-5");
    expect(queryLengthBand(6)).toBe("6-10");
    expect(queryLengthBand(11)).toBe("11-20");
    expect(queryLengthBand(21)).toBe("21+");
  });

  it('returns "unknown" for non-finite / missing lengths', () => {
    expect(queryLengthBand(undefined)).toBe("unknown");
    expect(queryLengthBand(null)).toBe("unknown");
    expect(queryLengthBand(Number.NaN)).toBe("unknown");
    expect(queryLengthBand(-1)).toBe("unknown");
  });
});

describe("unreadCountBand (chat hub / updates feed, §15)", () => {
  it("buckets unread counts into 0 / 1 / 2-5 / 6+ instead of the exact count", () => {
    expect(unreadCountBand(0)).toBe("0");
    expect(unreadCountBand(1)).toBe("1");
    expect(unreadCountBand(2)).toBe("2-5");
    expect(unreadCountBand(5)).toBe("2-5");
    expect(unreadCountBand(6)).toBe("6+");
    expect(unreadCountBand(99)).toBe("6+");
  });

  it('returns "unknown" for non-finite / missing / negative counts (never leaks a raw value)', () => {
    expect(unreadCountBand(undefined)).toBe("unknown");
    expect(unreadCountBand(null)).toBe("unknown");
    expect(unreadCountBand(Number.NaN)).toBe("unknown");
    expect(unreadCountBand(Number.POSITIVE_INFINITY)).toBe("unknown");
    expect(unreadCountBand(-1)).toBe("unknown");
  });

  it("only ever returns a declared band", () => {
    for (const n of [undefined, -1, 0, 1, 3, 6, 1000]) {
      expect(UNREAD_COUNT_BANDS).toContain(unreadCountBand(n));
    }
  });
});

describe("supportMessageLengthBand (support_message_sent, §15)", () => {
  it("buckets message length into 1-20 / 21-100 / 101-500 / 500+ instead of the text", () => {
    expect(supportMessageLengthBand(1)).toBe("1-20");
    expect(supportMessageLengthBand(20)).toBe("1-20");
    expect(supportMessageLengthBand(21)).toBe("21-100");
    expect(supportMessageLengthBand(100)).toBe("21-100");
    expect(supportMessageLengthBand(101)).toBe("101-500");
    expect(supportMessageLengthBand(500)).toBe("101-500");
    expect(supportMessageLengthBand(501)).toBe("500+");
    expect(supportMessageLengthBand(2000)).toBe("500+");
  });

  it('returns "unknown" for an empty, non-finite, missing or negative length', () => {
    expect(supportMessageLengthBand(0)).toBe("unknown");
    expect(supportMessageLengthBand(undefined)).toBe("unknown");
    expect(supportMessageLengthBand(null)).toBe("unknown");
    expect(supportMessageLengthBand(Number.NaN)).toBe("unknown");
    expect(supportMessageLengthBand(-3)).toBe("unknown");
  });

  it("only ever returns a declared band", () => {
    for (const n of [undefined, 0, 1, 50, 300, 1999]) {
      expect(SUPPORT_MESSAGE_LENGTH_BANDS).toContain(supportMessageLengthBand(n));
    }
  });
});
