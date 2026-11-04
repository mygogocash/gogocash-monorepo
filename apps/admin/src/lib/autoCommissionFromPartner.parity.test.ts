import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { commissionFieldsFromPartnerRaw } from "./autoCommissionFromPartner";

// The API's Get best rate answer and its member-rate limit. Admin code must
// not import the API package, so the parity check lives in this test only,
// and it loads the API files at run time from a computed path, as
// memberCashbackRate.parity.test.ts does: a static import is type-checked by
// `next build`, and the admin image's build context has no apps/api
// (buildContextImports.test.ts).
const apiDir = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../api/src",
);
const { bestRatePercentFromPartnerRates: apiBestRate } = (await import(
  /* @vite-ignore */ resolve(
    apiDir,
    "admin/commission-management/commission-partner.util.ts",
  )
)) as { bestRatePercentFromPartnerRates: (commissions: unknown[]) => number };
const { memberCeiling: apiMemberCeiling } = (await import(
  /* @vite-ignore */ resolve(apiDir, "offer/member-rate-rule.ts")
)) as { memberCeiling: (partner: number, feePercent: number) => number };

/*
 * #5465: the classic offer form's Auto mode asks Get best rate
 * (`POST /admin/commission-management/fetch-best`) for the partner rate,
 * takes the Fee Structure fee off its `bestRatePercent`, and saves the result
 * as the member rate. The API's one member-rate rule caps a member rate at
 * partner x (1 - fee), cut to 2 decimals (`memberCeiling`). The answer used to
 * be rounded, so a 4.2857% partner went out as 4.29 and Auto saved 3.00
 * against a 2.99 limit at a 30% fee: flagged while
 * MEMBER_RATE_CEILING_REFUSE_ENABLED is off, refused while it is on.
 */

/** Partner rates with more than 2 decimals, and the fees Fee Structure takes. */
const CORPUS: ReadonlyArray<readonly [partner: number, fee: number]> = [
  [4.2857, 30],
  [4.2857, 0],
  [4.2857, 20],
  [14.2857, 30],
  [9.999, 45],
  [9.999, 30],
  [2.857, 30],
  [6.666, 10],
  [0.715, 12.5],
  [5.005, 12.5],
  [11.4286, 0],
  [4.35, 30],
  [8.25, 30],
];
const CASES = CORPUS.map(([partner, fee]) => ({ partner, fee }));

describe("Auto mode on Get best rate's answer (#5465)", () => {
  it("a 4.2857% partner rate at the 30% fee: Auto saves 2.99, the member-rate limit, not 3.00", () => {
    const answer = apiBestRate([{ Commission: "4.2857%" }]);

    expect(apiMemberCeiling(4.2857, 30)).toBe(2.99);
    expect(commissionFieldsFromPartnerRaw(answer, 30)).toEqual({
      commissionRaw: "4.28",
      commission_store: 2.99,
    });
  });

  it.each(CASES)(
    "a $partner% partner rate at a $fee% fee: Auto saves a member rate at or below the limit",
    ({ partner, fee }) => {
      const answer = apiBestRate([{ Commission: `${partner}%` }]);
      const auto = commissionFieldsFromPartnerRaw(answer, fee);

      expect(auto).not.toBeNull();
      expect(auto!.commission_store).toBeLessThanOrEqual(
        apiMemberCeiling(partner, fee),
      );
    },
  );

  // The API's own spec reads the Auto rate as `memberCeiling` of the answer
  // (commission-partner.util.spec.ts). That holds only while Auto takes the
  // fee off the way the limit does: partner x (1 - fee), cut, never rounded.
  it.each(CASES)(
    "a $partner% partner rate at a $fee% fee: Auto takes the fee off the answer exactly as the limit does",
    ({ partner, fee }) => {
      const answer = apiBestRate([{ Commission: `${partner}%` }]);

      expect(
        commissionFieldsFromPartnerRaw(answer, fee)?.commission_store,
      ).toBe(apiMemberCeiling(answer, fee));
    },
  );
});
