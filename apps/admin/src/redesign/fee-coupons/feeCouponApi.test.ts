/**
 * #5157: the redesign's writes leave exactly as built. An edit PATCHes only
 * the keys it is given, and a row switch sends `{ disabled }` alone.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), post: vi.fn() }));

vi.mock("@/lib/axios/client", () => ({ default: api }));

import { updateFeeCoupon } from "./feeCouponApi";
import { FIXTURE_FEE_COUPONS } from "./feeCouponFixtures";

afterEach(() => {
  vi.clearAllMocks();
});

describe("fee coupon writes (#5157)", () => {
  it("an edit PATCHes only the keys it is given", async () => {
    api.patch.mockResolvedValue({ data: FIXTURE_FEE_COUPONS[1] });
    await expect(
      updateFeeCoupon("wfc-percent", { name: "Half fee two" }),
    ).resolves.toEqual(FIXTURE_FEE_COUPONS[1]);
    expect(api.patch.mock.calls).toStrictEqual([
      ["/admin/withdraw-fee-coupons/wfc-percent", { name: "Half fee two" }],
    ]);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("a switch PATCHes { disabled } alone", async () => {
    api.patch.mockResolvedValue({ data: FIXTURE_FEE_COUPONS[1] });
    await updateFeeCoupon("wfc-percent", { disabled: true });
    expect(api.patch.mock.calls).toStrictEqual([
      ["/admin/withdraw-fee-coupons/wfc-percent", { disabled: true }],
    ]);
  });
});
