import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

import { DAILY_BONUS_COPY } from "./dailyBonusCopy";

describe("Daily Bonus overlay copy", () => {
  it("has Thai and Vietnamese for every customer-facing string", () => {
    const strings = Object.values(DAILY_BONUS_COPY);
    expect(strings.filter((value) => translateCopy(value, "th") === value)).toEqual(
      [],
    );
    expect(strings.filter((value) => translateCopy(value, "vi") === value)).toEqual(
      [],
    );
  });
});
