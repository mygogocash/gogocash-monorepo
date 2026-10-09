import { describe, expect, it } from "vitest";

import { DESIGN_MIX_PIECES, parseDesignMix } from "@mobile/design/designMix";

describe("parseDesignMix", () => {
  it("parseDesignMix > given a release build > then no new-design piece is ever on", () => {
    expect(parseDesignMix("all", false).size).toBe(0);
    expect(parseDesignMix("shopPage,goLink", false).size).toBe(0);
  });

  it("parseDesignMix > given a dev build and 'all' > then every piece is on", () => {
    expect([...parseDesignMix("all", true)].sort()).toEqual([...DESIGN_MIX_PIECES].sort());
  });

  it("parseDesignMix > given a dev build and a list > then only the listed known pieces are on", () => {
    const pieces = parseDesignMix(" shopPage , goLink,notAPiece ", true);
    expect([...pieces].sort()).toEqual(["goLink", "shopPage"]);
  });

  it("parseDesignMix > given a dev build and nothing set > then no piece is on", () => {
    expect(parseDesignMix(undefined, true).size).toBe(0);
    expect(parseDesignMix("", true).size).toBe(0);
  });
});
