import { afterEach, describe, expect, it } from "vitest";

import { mockOffers } from "@/app/api/mock/data";
import { handleMockApiRequest } from "@/lib/mockApiCore";

// `o4` is on Involve Asia, where the mock adds 0.05 to the partner's rate.
const OFFER_ID = "o4";

describe("mock API > POST admin/commission-management/fetch-best (#5465)", () => {
  const offer = mockOffers.find((row) => row._id === OFFER_ID)!;
  const commissionsBefore = offer.commissions;

  afterEach(() => {
    offer.commissions = commissionsBefore;
  });

  const getBestRate = () =>
    handleMockApiRequest({
      method: "POST",
      path: ["admin", "commission-management", "fetch-best"],
      searchParams: new URLSearchParams(),
      body: { offerId: OFFER_ID, affiliateNetworkId: "involve_asia" },
      role: "approver",
    });

  it("answers the partner rate cut to 2 decimals, as the API does, never rounded up", async () => {
    // 4.2357% plus the mock's 0.05 is 4.2857%, the API's own example: the
    // admin's Auto mode would save 3.00 from a rounded 4.29 against a 2.99
    // member-rate limit at the 30% fee.
    offer.commissions = ["4.2357%"];

    const result = await getBestRate();

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      bestRatePercent: 4.28,
      affiliateNetworkId: "involve_asia",
    });
  });

  it("keeps a 2-decimal rate as it is", async () => {
    offer.commissions = ["4.3%"];

    const result = await getBestRate();

    expect((result.body as { bestRatePercent: number }).bestRatePercent).toBe(
      4.35,
    );
  });
});
