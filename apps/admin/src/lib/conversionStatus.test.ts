import { describe, expect, it } from "vitest";

import {
  canonicalConversionStatus,
  isApprovedConversionStatus,
  isConfirmedConversionStatus,
  isReleasableOriginalConversionStatus,
} from "./conversionStatus";

describe("conversionStatus (#3107)", () => {
  it("keeps paid distinct from approved (no fold)", () => {
    expect(canonicalConversionStatus("paid")).toBe("paid");
    expect(canonicalConversionStatus("  PAID  ")).toBe("paid");
    expect(canonicalConversionStatus("approved")).toBe("approved");
  });

  it("Confirmed is paid only; approved-not-paid is not Confirmed", () => {
    expect(isConfirmedConversionStatus("paid")).toBe(true);
    expect(isConfirmedConversionStatus("approved")).toBe(false);
    expect(isApprovedConversionStatus("approved")).toBe(true);
    expect(isApprovedConversionStatus("paid")).toBe(true);
  });

  it("quarantine release allowlist includes paid", () => {
    expect(isReleasableOriginalConversionStatus("paid")).toBe(true);
    expect(isReleasableOriginalConversionStatus("approved")).toBe(true);
    expect(isReleasableOriginalConversionStatus("rejected")).toBe(false);
  });
});
