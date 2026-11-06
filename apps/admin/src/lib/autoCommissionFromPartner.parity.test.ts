import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { mockOffers } from "@/app/api/mock/data";
import { formatPercentAmount } from "@/lib/commissionFee";
import { handleMockApiRequest } from "@/lib/mockApiCore";
import { memberNet } from "@/redesign/brands/programPage/fields";
import { membersGetAfterFee } from "@/redesign/commission/commissionModel";

import {
  bestPartnerRawFromCommissions,
  commissionFieldsFromPartnerRaw,
} from "./autoCommissionFromPartner";

/** Fee Structure's configured fee, as `useSystemFeePercent()` gives it (#5538). */
function configured(feePercent: number) {
  return { feePercent, isFallback: false, isPending: false };
}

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
)) as {
  bestRatePercentFromPartnerRates: (
    commissions: unknown[],
    source?: string,
  ) => number;
};
const { memberCeiling: apiMemberCeiling, classifyMemberRates } = (await import(
  /* @vite-ignore */ resolve(apiDir, "offer/member-rate-rule.ts")
)) as {
  memberCeiling: (partner: number, feePercent: number) => number;
  classifyMemberRates: (
    row: { commissions: unknown[]; source?: string },
    feePercent: number,
  ) => { percent_ceiling: number | null };
};

/** The member-rate limit for a programme's partner rows (null: none to read). */
const apiLimit = (
  commissions: unknown[],
  fee: number,
  source?: string,
): number | null =>
  classifyMemberRates({ commissions, source }, fee).percent_ceiling;

/*
 * #5491: Get best rate (`POST /admin/commission-management/fetch-best`) and
 * the member-rate limit read a programme's partner rows with one reading
 * (`partnerPercent`, offer/member-rate-rule.ts), and Get best rate answers the
 * partner rate exactly as read. The admin works the member rate out once from
 * it: partner x (1 - fee), cut to 2 decimals (`applyPlatformFee`), which is
 * the limit's own formula (`memberCeiling`). Two admin pages use the answer:
 *
 * - the classic offer form's Auto mode saves it as the member rate, from Get
 *   best rate's answer, or from the rows on file when the programme is not
 *   saved yet or the partner cannot be reached;
 * - the redesign Commission page says what members get after the fee.
 *
 * Before, Get best rate took the largest N% anywhere in a value, so rows
 * [4.2857%, "Up to 12%"] answered 12 and Auto suggested 8.40 against a 2.99
 * limit at a 30% fee; and it cut its answer, so Auto cut twice and could land
 * 0.01 under the limit (1.4286% at 30%: 0.99 against 1.00).
 */

/** Every x/7 rate from 0.01% to 25%: x in hundredths, from 0.07 to 175. */
const X7_RATES: readonly number[] = Array.from(
  { length: 17500 - 7 + 1 },
  (_, index) => (index + 7) / 700,
);

/** A rate as a partner writes it: to 4 decimals (1.4286%), and in full. */
const writings = (rate: number): string[] => [rate.toFixed(4), String(rate)];

const FEES = [0, 30, 50] as const;

/** Partner rows the readers used to disagree on, and rows they agree on. */
const ROWS_CORPUS: ReadonlyArray<unknown[]> = [
  [{ Commission: "4.2857%" }, { "New users": "Up to 12%" }],
  [{ Commission: "Up to 12%" }],
  [{ Commission: "3% - 5%" }],
  [{ "Successful Sales": "0.49% - 1.479%" }],
  [{ Commission: "3-5%" }],
  [{ Commission: "3–5%" }],
  // A range reads as its top, whichever end comes first; a bare range with
  // no % is not a rate at all (#5491 review).
  [{ Commission: "5% - 3%" }],
  [{ Commission: "3-5" }],
  [{ Commission: "5 - 3" }],
  [{ Commission: "7.25" }],
  [{ Commission: "12% for new users" }, { Commission: "2.8%" }],
  [{ Team: "21%" }, { Single: "USD 9.10" }],
  [{ Single: "THB 50" }],
  ["Flat 10 THB"],
  ["3% CPA", "7%"],
  [{ Commission: "4.35%" }, { Commission: "8.25%" }],
  [{ Commission: " 6.5 % " }],
  [{ Commission: "1.4286%", Category: "Electronics" }],
  [{ Commission: "" }, { Commission: "n/a" }],
  [5.5, "2%"],
  [],
];

/*
 * #5491 review (H1): partner rows with the network that wrote them.
 * AccessTrade writes a percent with its sign and a fixed reward as a plain
 * number, which its mapper stores as sent. Impact writes a percent with its
 * sign too, and its bulk import stored a flat amount with no currency bare
 * before #5176 (review round 2). On an AccessTrade or Impact row a value
 * without % is not a percent; other networks read a bare number as a percent.
 */
const SOURCED_CORPUS: ReadonlyArray<{ source: string; rows: unknown[] }> = [
  // The AccessTrade live item as its mapper stores it, and a row holding the
  // fixed reward as an amount.
  { source: "accesstrade", rows: [{ CPA_SALES: "5%" }, { CPC: "100" }] },
  { source: "accesstrade", rows: [{ CPA_SALES: "5%" }, { CPC: "THB 100" }] },
  { source: "accesstrade", rows: [{ CPC: 100 }] },
  { source: "accesstrade", rows: [{ CPL: "7.25" }, { CPA_SALES: "3-5%" }] },
  { source: "accesstrade", rows: [{ CPA_SALES: "4.2857%" }, { CPC: "2 THB" }] },
  // Impact: a flat amount the bulk import stored bare before #5176, and the
  // forms its writers store (bulk import, seed, catalogue refresh).
  { source: "impact", rows: [{ Commission: "5" }] },
  { source: "impact", rows: [{ Commission: 5 }] },
  { source: "impact", rows: [{ Commission: "9.1 USD" }] },
  { source: "impact", rows: [{ Commission: "4.25%" }] },
  { source: "impact", rows: [{ Commission: "35% - 45%" }] },
  {
    source: "impact",
    rows: [{ Commission: "8%" }, { Commission: "USD 50.00" }],
  },
  { source: "optimise", rows: [{ payout: "CPS 5%" }, { commission: "5" }] },
  { source: "involve", rows: [{ Commission: "7.25" }, { Single: "THB 50" }] },
  { source: "involve", rows: [{ CPA_SALES: "5%" }, { CPC: "100" }] },
];

describe("Auto mode on Get best rate's answer (#5491)", () => {
  it('rows [4.2857%, "Up to 12%"] at a 30% fee: Auto suggests 2.99, the member-rate limit', () => {
    const rows = [{ Commission: "4.2857%" }, { "New users": "Up to 12%" }];

    expect(apiLimit(rows, 30)).toBe(2.99);
    // The classic offer form, on Get best rate's answer.
    expect(commissionFieldsFromPartnerRaw(apiBestRate(rows), 30)).toEqual({
      commissionRaw: "4.2857",
      commission_store: 2.99,
    });
    // The classic offer form, on the rows on file.
    expect(
      commissionFieldsFromPartnerRaw(bestPartnerRawFromCommissions(rows), 30),
    ).toEqual({ commissionRaw: "4.2857", commission_store: 2.99 });
    // The redesign Commission page.
    expect(membersGetAfterFee(apiBestRate(rows), configured(30))).toBe(
      "Members get 2.99% after the fee",
    );
  });

  // One percent sign in this title, the fee's: vitest reads each as a format
  // specifier.
  it.each(FEES)(
    "every x/7 rate from 0.01 to 25 percent at a %s percent fee: both pages land on the member-rate limit exactly",
    (fee) => {
      const misses: string[] = [];
      for (const rate of X7_RATES) {
        for (const text of writings(rate)) {
          const rows = [{ Commission: `${text}%` }];
          const limit = apiLimit(rows, fee);
          const onAnswer = commissionFieldsFromPartnerRaw(
            apiBestRate(rows),
            fee,
          )?.commission_store;
          const onFile = commissionFieldsFromPartnerRaw(
            bestPartnerRawFromCommissions(rows),
            fee,
          )?.commission_store;
          const pageLine = membersGetAfterFee(
            apiBestRate(rows),
            configured(fee),
          );
          if (
            limit !== apiMemberCeiling(Number(text), fee) ||
            onAnswer !== limit ||
            onFile !== limit ||
            pageLine !==
              `Members get ${formatPercentAmount(limit)}% after the fee`
          ) {
            misses.push(
              `${text}%: limit ${limit}, Auto ${onAnswer}, on file ${onFile}, page "${pageLine}"`,
            );
          }
        }
      }

      expect({ misses: misses.length, first: misses.slice(0, 5) }).toEqual({
        misses: 0,
        first: [],
      });
    },
  );

  // #5525: the redesign program page's Auto box starts from the partner rate
  // Get best rate answers, exactly as read (`bestPartnerRawFromCommissions`
  // on the rows on file, the same number), and takes the fee off it once.
  // It cut the rate to 2 decimals first and landed 0.01 under the limit.
  it.each(FEES)(
    "every x/7 rate from 0.01 to 25 percent at a %s percent fee: the program page's Auto box lands on the member-rate limit exactly (#5525)",
    (fee) => {
      const misses: string[] = [];
      for (const rate of X7_RATES) {
        for (const text of writings(rate)) {
          const rows = [{ Commission: `${text}%` }];
          const limit = apiLimit(rows, fee);
          const box = String(bestPartnerRawFromCommissions(rows));
          const auto = memberNet("auto", box, fee);
          if (box !== String(apiBestRate(rows)) || auto !== limit) {
            misses.push(`${text}%: limit ${limit}, box ${box}, Auto ${auto}`);
          }
        }
      }

      expect({ misses: misses.length, first: misses.slice(0, 5) }).toEqual({
        misses: 0,
        first: [],
      });
    },
  );

  it.each(ROWS_CORPUS.map((rows) => ({ rows })))(
    "rows $rows: the classic form reads the rows on file as Get best rate does, and Auto lands on the limit",
    ({ rows }) => {
      expect(bestPartnerRawFromCommissions(rows)).toBe(apiBestRate(rows));
      for (const fee of FEES) {
        const limit = apiLimit(rows, fee);
        expect([
          fee,
          commissionFieldsFromPartnerRaw(apiBestRate(rows), fee)
            ?.commission_store ?? null,
        ]).toEqual([fee, limit]);
      }
    },
  );

  // #5491 review (H1): the AccessTrade live item, as its mapper stores it.
  // Read as a percent, the 100 put Get best rate at 100 and Auto at 70.00
  // against a partner paying 5%, and the limit agreed at 70.
  it("the AccessTrade live row [5%, CPC 100] at a 30% fee: Get best rate answers 5, and Auto suggests 3.50, the limit, never 70 (#5491 review)", () => {
    const rows = [{ CPA_SALES: "5%" }, { CPC: "100" }];

    expect(apiBestRate(rows, "accesstrade")).toBe(5);
    expect(apiLimit(rows, 30, "accesstrade")).toBe(3.5);
    // The classic offer form, on Get best rate's answer.
    expect(
      commissionFieldsFromPartnerRaw(apiBestRate(rows, "accesstrade"), 30),
    ).toEqual({ commissionRaw: "5", commission_store: 3.5 });
    // The classic offer form, on the rows on file.
    expect(
      commissionFieldsFromPartnerRaw(
        bestPartnerRawFromCommissions(rows, "accesstrade"),
        30,
      ),
    ).toEqual({ commissionRaw: "5", commission_store: 3.5 });
    // The redesign Commission page.
    expect(
      membersGetAfterFee(apiBestRate(rows, "accesstrade"), configured(30)),
    ).toBe("Members get 3.5% after the fee");
  });

  // #5491 review round 2 (M1): an Impact row the bulk import stored before
  // #5176 holds a flat amount bare. Read as a percent, the 5 put Get best
  // rate at 5 and Auto at 3.50 on a programme that pays a flat amount, and
  // the limit agreed, so nothing flagged it.
  it("an Impact row with a flat amount stored bare [5]: Get best rate answers 0, Auto suggests nothing, and the limit has no percent (#5491 review round 2)", () => {
    const rows = [{ Commission: "5" }];

    expect(apiBestRate(rows, "impact")).toBe(0);
    expect(apiLimit(rows, 30, "impact")).toBeNull();
    // The classic offer form, on Get best rate's answer and on the rows on
    // file.
    expect(
      commissionFieldsFromPartnerRaw(apiBestRate(rows, "impact"), 30),
    ).toBeNull();
    expect(bestPartnerRawFromCommissions(rows, "impact")).toBe(0);
    // The redesign Commission page.
    expect(
      membersGetAfterFee(apiBestRate(rows, "impact"), configured(30)),
    ).toBe(
      "No partner rate is a plain percent. Check the partner terms by hand.",
    );
  });

  it.each(SOURCED_CORPUS)(
    "$source rows $rows: the classic form reads the rows on file as Get best rate does, and Auto lands on the limit",
    ({ source, rows }) => {
      expect(bestPartnerRawFromCommissions(rows, source)).toBe(
        apiBestRate(rows, source),
      );
      for (const fee of FEES) {
        expect([
          fee,
          commissionFieldsFromPartnerRaw(apiBestRate(rows, source), fee)
            ?.commission_store ?? null,
        ]).toEqual([fee, apiLimit(rows, fee, source)]);
      }
    },
  );
});

describe("The admin mock's Get best rate answers as the API does (#5491)", () => {
  // The mock puts offers on networks by id: `o4` is on Involve Asia, `o5` on
  // Optimise, `o6` on AccessTrade and `o7` on Impact.
  const MOCK_PROGRAM: Record<string, { offerId: string; network: string }> = {
    involve: { offerId: "o4", network: "involve_asia" },
    optimise: { offerId: "o5", network: "optimise" },
    accesstrade: { offerId: "o6", network: "accesstrade" },
    impact: { offerId: "o7", network: "impact" },
  };
  const offers = Object.values(MOCK_PROGRAM).map(({ offerId }) =>
    mockOffers.find((row) => row._id === offerId)!,
  );
  const commissionsBefore = offers.map((row) => row.commissions);

  afterEach(() => {
    offers.forEach((row, index) => {
      row.commissions = commissionsBefore[index];
    });
  });

  async function mockAnswer(
    rows: unknown[],
    source: keyof typeof MOCK_PROGRAM = "involve",
  ): Promise<number> {
    const { offerId, network } = MOCK_PROGRAM[source];
    const offer = mockOffers.find((row) => row._id === offerId)!;
    offer.commissions = rows as typeof offer.commissions;
    const result = await handleMockApiRequest({
      method: "POST",
      path: ["admin", "commission-management", "fetch-best"],
      searchParams: new URLSearchParams(),
      body: { offerId, affiliateNetworkId: network },
      role: "approver",
    });
    expect(result.status).toBe(200);
    return (result.body as { bestRatePercent: number }).bestRatePercent;
  }

  // #5491 review (H1, and M1 of round 2): on an AccessTrade or Impact program
  // the mock reads a value without % as no percent, as the API does.
  it("answers the API's number for every row with the network that wrote it", async () => {
    const misses: string[] = [];
    for (const { source, rows } of SOURCED_CORPUS) {
      const answer = await mockAnswer(
        rows,
        source as keyof typeof MOCK_PROGRAM,
      );
      if (answer !== apiBestRate(rows, source)) {
        misses.push(
          `${source} ${JSON.stringify(rows)}: mock ${answer}, API ${apiBestRate(rows, source)}`,
        );
      }
    }

    expect({ misses: misses.length, first: misses.slice(0, 5) }).toEqual({
      misses: 0,
      first: [],
    });
  });

  it("answers the API's number for every corpus row and every whole x/7 rate", async () => {
    const misses: string[] = [];
    const cases: unknown[][] = [...ROWS_CORPUS];
    for (let x = 1; x <= 175; x += 1) {
      for (const text of writings(x / 7)) {
        cases.push([{ Commission: `${text}%` }]);
      }
    }
    for (const rows of cases) {
      const answer = await mockAnswer(rows);
      if (answer !== apiBestRate(rows)) {
        misses.push(
          `${JSON.stringify(rows)}: mock ${answer}, API ${apiBestRate(rows)}`,
        );
      }
    }

    expect({ misses: misses.length, first: misses.slice(0, 5) }).toEqual({
      misses: 0,
      first: [],
    });
  });
});
