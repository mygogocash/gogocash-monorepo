import { describe, expect, it } from "vitest";

import { payoutAccountNameRows } from "./payoutAccountName";

describe("payoutAccountNameRows", () => {
  it("splits a Thai | English account_name so each half can be copied alone", () => {
    expect(payoutAccountNameRows("สมชาย ใจดี | Somchai Jaidee")).toEqual([
      {
        copyTitle: "Copy Thai name",
        label: "Thai Name",
        value: "สมชาย ใจดี",
      },
      {
        copyTitle: "Copy English name",
        label: "English Name",
        value: "Somchai Jaidee",
      },
    ]);
  });

  it("keeps a legacy single name on one Account Name row", () => {
    expect(payoutAccountNameRows("Pholchavate")).toEqual([
      {
        copyTitle: "Copy account name",
        label: "Account Name",
        value: "Pholchavate",
      },
    ]);
  });

  it("does not offer the joined pipe string as a copy value", () => {
    const values = payoutAccountNameRows("สมชาย ใจดี | Somchai Jaidee").map(
      (row) => row.value,
    );
    expect(values.some((value) => value.includes("|"))).toBe(false);
  });
});
