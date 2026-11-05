import { describe, expect, it } from "vitest";

import {
  ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_MESSAGES,
  ADMIN_V2_REWARD_COMPENSATION_MESSAGE,
} from "@gogocash/contracts";

import { mockUsers } from "@/app/api/mock/data";
import { handleMockApiRequest } from "@/lib/mockApiCore";

/**
 * #4179: the mock single give (`POST /withdraw/create-conversion-reward`)
 * takes a compensation marked not for an order, with its support ticket in
 * `reference`, and answers as the API does with its reward record switch on:
 * the reward record, carrying the mark and the ticket. Every refusal uses
 * the contract's code and words (`adminV2CompensationNotForOrderProblem`), and
 * a compensation without the mark is refused with the API's words, as it is
 * on both API settings.
 */
const give = (body: Record<string, unknown>) =>
  handleMockApiRequest({
    method: "POST",
    path: ["withdraw", "create-conversion-reward"],
    searchParams: new URLSearchParams(),
    body,
    role: "super_admin",
  });

const NOT_FOR_ORDER = {
  reward_type: "Payout was three days late",
  reward_amount: 50,
  reward_currency: "THB",
  user: mockUsers[0].email,
  reward_kind: "compensation",
  reason: "Payout was three days late",
  reference: "CS-2041",
  not_for_order: true,
};

describe("mock single give: a compensation not for an order (#4179)", () => {
  it("gives it as the reward record, with the mark and the trimmed ticket", async () => {
    const res = await give({ ...NOT_FOR_ORDER, reference: "  CS-2041  " });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      record: "wallet_adjustment",
      type: "credit",
      amount: 50,
      currency: "THB",
      reward_kind: "compensation",
      reason: "Payout was three days late",
      reference: "CS-2041",
      not_for_order: true,
      user_id: mockUsers[0]._id,
    });
    expect(res.body).not.toHaveProperty("compensation_order");
  });

  it.each([
    ["no reference", { reference: undefined }, "COMPENSATION_TICKET_REQUIRED"],
    [
      "a reference with no digit",
      { reference: "n/a" },
      "COMPENSATION_TICKET_INVALID",
    ],
    [
      "an order number",
      { order_number: "LZ2410ABC123" },
      "COMPENSATION_NOT_FOR_ORDER_WITH_ORDER",
    ],
    [
      "a prize",
      { reward_kind: "prize" },
      "COMPENSATION_NOT_FOR_ORDER_UNEXPECTED",
    ],
    [
      "the mark as text",
      { not_for_order: "true" },
      "COMPENSATION_NOT_FOR_ORDER_INVALID",
    ],
  ] as const)(
    "refuses the mark with %s, with the API's code and words",
    async (_label, patch, code) => {
      const res = await give({ ...NOT_FOR_ORDER, ...patch });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        code,
        message: ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_MESSAGES[code],
      });
    },
  );

  it.each([
    ["without the mark", undefined],
    ["with the mark false", false],
  ])("refuses a compensation %s with the API's words", async (_label, mark) => {
    const res = await give({ ...NOT_FOR_ORDER, not_for_order: mark });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      code: "COMPENSATION_FROM_MEMBER_WALLET",
      message: `${ADMIN_V2_REWARD_COMPENSATION_MESSAGE} Nothing was credited.`,
    });
  });

  it("control: a prize is given as before", async () => {
    const res = await give({
      ...NOT_FOR_ORDER,
      reward_kind: "prize",
      not_for_order: undefined,
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      offer_name: "reward_conversion_quest",
      currency: "THB",
      payout: 50,
    });
  });
});
