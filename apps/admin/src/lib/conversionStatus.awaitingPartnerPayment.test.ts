import { describe, expect, it } from "vitest";

import {
  AWAITING_PARTNER_PAYMENT_LABEL,
  isAwaitingPartnerPayment,
} from "./conversionStatus";

describe("conversionStatus > awaiting partner payment (#3107 follow-up 6)", () => {
  it("given the API's mark true > reads as waiting", () => {
    expect(isAwaitingPartnerPayment({ awaiting_partner_payment: true })).toBe(
      true,
    );
  });

  it("given false, a string, a number, no field or no row > reads as not waiting", () => {
    expect([
      isAwaitingPartnerPayment({ awaiting_partner_payment: false }),
      isAwaitingPartnerPayment({ awaiting_partner_payment: "true" }),
      isAwaitingPartnerPayment({ awaiting_partner_payment: 1 }),
      isAwaitingPartnerPayment({}),
      isAwaitingPartnerPayment(null),
      isAwaitingPartnerPayment(undefined),
    ]).toEqual([false, false, false, false, false, false]);
  });

  it("the label says approved and waiting for the partner's payment", () => {
    expect(AWAITING_PARTNER_PAYMENT_LABEL).toBe(
      "Approved, waiting for partner payment",
    );
  });
});
