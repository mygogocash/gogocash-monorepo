import { afterEach, describe, expect, it } from "vitest";

import { mockOffers } from "@/app/api/mock/data";
import { handleMockApiRequest } from "@/lib/mockApiCore";

// `o4` is on Involve Asia.
const OFFER_ID = "o4";

/*
 * #5491: the mock answers as the API does. Get best rate reads the partner's
 * rows the way the member-rate limit reads them and answers the rate exactly,
 * never cut and never rounded: the admin's Auto mode takes the fee off it
 * once, so it lands on the limit. `autoCommissionFromPartner.parity.test.ts`
 * runs the mock and the API over one corpus.
 */
describe("mock API > POST admin/commission-management/fetch-best (#5491)", () => {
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

  it("answers the partner rate the member-rate limit reads, exactly: rows [4.2857%, Up to 12%] answer 4.2857", async () => {
    offer.commissions = ["4.2857%", "Up to 12%"];

    const result = await getBestRate();

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      bestRatePercent: 4.2857,
      affiliateNetworkId: "involve_asia",
    });
  });

  it("keeps a 2-decimal rate as it is", async () => {
    offer.commissions = ["4.3%"];

    const result = await getBestRate();

    expect((result.body as { bestRatePercent: number }).bestRatePercent).toBe(
      4.3,
    );
  });

  it("answers 0 when no partner rate the limit can read is on file (#5125)", async () => {
    offer.commissions = ["Up to 12%", "THB 50"];

    const result = await getBestRate();

    expect((result.body as { bestRatePercent: number }).bestRatePercent).toBe(
      0,
    );
  });
});
