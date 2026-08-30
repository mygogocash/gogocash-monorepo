import { describe, expect, it } from "vitest";

import {
  buildRegionPickerOptions,
  filterRegionPickerOptions,
  regionCodeToFlagEmoji,
} from "@mobile/i18n/regionPickerOptions";
import { isSupportedRegion, SEA_REGION_CODE } from "@mobile/i18n/regionTypes";

describe("isSupportedRegion (global launch)", () => {
  it("accepts any ISO-2 and SEA", () => {
    expect(isSupportedRegion("TH")).toBe(true);
    expect(isSupportedRegion("br")).toBe(true);
    expect(isSupportedRegion(SEA_REGION_CODE)).toBe(true);
  });

  it("rejects non-ISO tokens", () => {
    expect(isSupportedRegion("SEA1")).toBe(false);
    expect(isSupportedRegion("")).toBe(false);
    expect(isSupportedRegion(null)).toBe(false);
  });
});

describe("buildRegionPickerOptions", () => {
  it("keeps brand-shell order and appends registry countries", () => {
    const options = buildRegionPickerOptions([
      { iso2: "BR", name: "Brazil" },
      { iso2: "TH", name: "Thailand (live)" },
    ]);
    expect(options[0]?.code).toBe("TH");
    expect(options.find((o) => o.code === "TH")?.label).toBe("Thailand (live)");
    expect(options.find((o) => o.code === "BR")).toEqual({
      code: "BR",
      label: "Brazil",
      flag: regionCodeToFlagEmoji("BR"),
    });
    expect(options.some((o) => o.code === SEA_REGION_CODE)).toBe(true);
  });

  it("filters by label or ISO code", () => {
    const options = buildRegionPickerOptions([{ iso2: "BR", name: "Brazil" }]);
    expect(filterRegionPickerOptions(options, "braz").map((o) => o.code)).toContain(
      "BR",
    );
    expect(filterRegionPickerOptions(options, "th").some((o) => o.code === "TH")).toBe(
      true,
    );
  });
});
