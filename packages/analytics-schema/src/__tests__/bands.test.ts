import { describe, expect, it } from "vitest";
import {
  amountBand,
  ltvBand,
  pointsBand,
  queryLengthBand,
  referrerCohortBand,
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
