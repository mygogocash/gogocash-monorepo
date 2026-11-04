import { describe, expect, it } from "vitest";

import {
  feeSaveBody,
  hasProcessingDays,
  withdrawProcessingDaysError,
} from "./withdrawProcessingDays";

const NEED_BOTH = "withdrawal processing days need both from and to";
const WHOLE = "withdrawal processing days must be whole numbers";
const FROM_RANGE = "withdrawal processing days from must be between 1 and 30";
const TO_RANGE = "withdrawal processing days to must be between 2 and 30";
const FROM_ABOVE_TO = "withdrawal processing days from cannot be more than to";

describe("withdrawProcessingDaysError", () => {
  it("accepts neither value sent", () => {
    expect(withdrawProcessingDaysError(undefined, undefined)).toBeNull();
  });

  it("accepts 3 to 5", () => {
    expect(withdrawProcessingDaysError(3, 5)).toBeNull();
  });

  it("accepts from equal to", () => {
    expect(withdrawProcessingDaysError(3, 3)).toBeNull();
  });

  it("needs both values when one is missing", () => {
    expect(withdrawProcessingDaysError(3, undefined)).toBe(NEED_BOTH);
    expect(withdrawProcessingDaysError(undefined, 5)).toBe(NEED_BOTH);
  });

  it("needs whole numbers", () => {
    expect(withdrawProcessingDaysError(2.5, 5)).toBe(WHOLE);
  });

  it("keeps from within 1 to 30", () => {
    expect(withdrawProcessingDaysError(0, 5)).toBe(FROM_RANGE);
    expect(withdrawProcessingDaysError(31, 31)).toBe(FROM_RANGE);
  });

  it("keeps to within 2 to 30", () => {
    expect(withdrawProcessingDaysError(1, 1)).toBe(TO_RANGE);
    expect(withdrawProcessingDaysError(3, 31)).toBe(TO_RANGE);
  });

  it("refuses from above to", () => {
    expect(withdrawProcessingDaysError(6, 5)).toBe(FROM_ABOVE_TO);
  });
});

describe("the save payload follows the loaded fee", () => {
  const payload = {
    system: 30,
    withdraw_processing_days_min: 3,
    withdraw_processing_days_max: 5,
  };

  it("drops both keys when the loaded fee lacked them", () => {
    const loaded = { system: 30 };
    const body = feeSaveBody(payload, hasProcessingDays(loaded));

    expect(body).toEqual({ system: 30 });
    expect(body).not.toHaveProperty("withdraw_processing_days_min");
    expect(body).not.toHaveProperty("withdraw_processing_days_max");
  });

  it("keeps both keys when the loaded fee had them", () => {
    const loaded = {
      withdraw_processing_days_min: 3,
      withdraw_processing_days_max: 5,
    };

    expect(feeSaveBody(payload, hasProcessingDays(loaded))).toEqual(payload);
  });

  it("counts a fee as loaded only when it carries both fields", () => {
    const loaded = { withdraw_processing_days_min: 3 };

    expect(hasProcessingDays(loaded)).toBe(false);
  });

  it("leaves the payload it was given unchanged", () => {
    feeSaveBody(payload, false);

    expect(payload.withdraw_processing_days_min).toBe(3);
  });
});
