import { describe, expect, it } from "vitest";

import {
  adminGuideCorrection,
  adminGuideOpenHref,
  parseHowToId,
} from "./adminGuideAddress";

const params = (query: string) => new URLSearchParams(query);

describe("the open how-to in the address", () => {
  it("keeps a how-to id and drops a title, an email, a blank and an over-long word", () => {
    expect(parseHowToId("approve-withdraw")).toBe("approve-withdraw");
    expect(parseHowToId("pay-referral-payout")).toBe("pay-referral-payout");
    expect(adminGuideOpenHref(parseHowToId("approve-withdraw"))).toBe(
      "/support?open=approve-withdraw",
    );

    for (const bad of [
      null,
      "",
      " ",
      "Approve a withdraw request",
      "ada@example.com",
      "not an id",
      "a".repeat(65),
    ]) {
      expect(parseHowToId(bad)).toBeNull();
      expect(adminGuideOpenHref(bad)).toBe("/support");
    }
  });

  it("rewrites only a bad open and leaves every other key alone", () => {
    expect(adminGuideCorrection(params(""))).toEqual({});
    expect(
      adminGuideCorrection(params("open=approve-withdraw&kept=1")),
    ).toEqual({});
    expect(
      adminGuideCorrection(
        params("open=Approve%20a%20withdraw%20request&kept=1"),
      ),
    ).toEqual({ open: null });
    expect(
      adminGuideCorrection(params("open=ada%40example.com&page=2")),
    ).toEqual({ open: null });
    expect(adminGuideCorrection(params("kept=1"))).toEqual({});
  });
});
