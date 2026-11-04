import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { mockOffers } from "@/app/api/mock/data";
import { formatPercentAmount } from "@/lib/commissionFee";
import { handleMockApiRequest } from "@/lib/mockApiCore";
import { membersGetAfterFee } from "@/redesign/commission/commissionModel";

import {
  bestPartnerRawFromCommissions,
  commissionFieldsFromPartnerRaw,
} from "./autoCommissionFromPartner";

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
const { memberCeiling: apiMemberCeiling, classifyMemberRates } = (await import(
  /* @vite-ignore */ resolve(apiDir, "offer/member-rate-rule.ts")
)) as {
  memberCeiling: (partner: number, feePercent: number) => number;
  classifyMemberRates: (
    row: { commissions: unknown[] },
    feePercent: number,
  ) => { percent_ceiling: number | null };
};

/** The member-rate limit for a programme's partner rows (null: none to read). */
const apiLimit = (commissions: unknown[], fee: number): number | null =>
  classifyMemberRates({ commissions }, fee).percent_ceiling;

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
    expect(membersGetAfterFee(apiBestRate(rows), 30)).toBe(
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
          const pageLine = membersGetAfterFee(apiBestRate(rows), fee);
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
});

describe("The admin mock's Get best rate answers as the API does (#5491)", () => {
  // `o4` is on Involve Asia.
  const offer = mockOffers.find((row) => row._id === "o4")!;
  const commissionsBefore = offer.commissions;

  afterEach(() => {
    offer.commissions = commissionsBefore;
  });

  async function mockAnswer(rows: unknown[]): Promise<number> {
    offer.commissions = rows as typeof offer.commissions;
    const result = await handleMockApiRequest({
      method: "POST",
      path: ["admin", "commission-management", "fetch-best"],
      searchParams: new URLSearchParams(),
      body: { offerId: "o4", affiliateNetworkId: "involve_asia" },
      role: "approver",
    });
    expect(result.status).toBe(200);
    return (result.body as { bestRatePercent: number }).bestRatePercent;
  }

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
