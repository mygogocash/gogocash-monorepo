import { describe, expect, it } from "vitest";

import { parseStoredNavDensityOverride } from "@mobile/navigation/navDensityPreference";

describe("parseStoredNavDensityOverride", () => {
  it("keeps a compact, full, or country choice", () => {
    expect(parseStoredNavDensityOverride("3")).toBe(3);
    expect(parseStoredNavDensityOverride(5)).toBe(5);
    expect(parseStoredNavDensityOverride("country")).toBe("country");
  });

  it("falls back to country when the stored value is unknown", () => {
    expect(parseStoredNavDensityOverride("4")).toBe("country");
    expect(parseStoredNavDensityOverride(null)).toBe("country");
    expect(parseStoredNavDensityOverride("")).toBe("country");
  });
});
