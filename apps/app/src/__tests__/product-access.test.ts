import { describe, expect, it } from "vitest";

import { parseProductAccessMe } from "@mobile/productAccess";

describe("parseProductAccessMe", () => {
  it("accepts the me overlay and rejects junk", () => {
    expect(parseProductAccessMe({ spend: false, compare: true })).toEqual({
      spend: false,
      compare: true,
    });
    expect(parseProductAccessMe({ spend: 1, compare: false })).toBeNull();
    expect(parseProductAccessMe(null)).toBeNull();
  });
});
