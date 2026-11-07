// @vitest-environment happy-dom
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NO_PARTNER_PERCENT_LINE } from "@/redesign/commission/commissionModel";
import type { Offer } from "@/types/api";

const mocks = vi.hoisted(() => ({ patch: vi.fn() }));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: mocks.patch, get: vi.fn() },
  fetcher: vi.fn(),
}));

import CashbackSection from "./CashbackSection";
import PartnerLinkSection from "./PartnerLinkSection";

/*
 * #5582 (founder, 5 Nov 2026, on #5525 / PR #5563): the program page's own
 * Auto limit and the Max beside the partner link read partner rates the way
 * the API's member-rate limit does (`partnerPercent`, member-rate-rule.ts):
 * the highest percent among the partner rows, each value read whole, on the
 * program's network, exactly as read, with the fee taken off once. The page
 * read them with `singlePartnerPercent`, which disagreed with the API on
 * several rates: Involve rows [5.5, "2%"] had the Auto box suggest 5.5 (3.85
 * for members) and then refused it against "the partner's 2%", while the API
 * limit is 3.85; and "Max 12%" sat beside an Auto box of 4.2857.
 *
 * #5520's "no single rate, no limit" rule is decided here: a partner with
 * several percents has the API's limit (its top rate after the fee). Only
 * where no percent can be read at all (the API's null limit) does the page
 * keep refusing a rate typed in Manual, with no partner rate behind it.
 *
 * The API's reading and refusal are loaded at run time from a computed path,
 * as autoCommissionFromPartner.parity.test.ts does, so each case below is
 * checked against the server's own answer, not a copy of it.
 */

const apiDir = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../api/src",
);
const {
  partnerPercent: apiPartnerPercent,
  memberCeiling: apiMemberCeiling,
  classifyMemberRates,
} = (await import(
  /* @vite-ignore */ resolve(apiDir, "offer/member-rate-rule.ts")
)) as {
  partnerPercent: (commissions: unknown, source?: unknown) => number | null;
  memberCeiling: (partner: number, feePercent: number) => number;
  classifyMemberRates: (
    row: { commissions: unknown[]; source?: string },
    feePercent: number,
  ) => { percent_ceiling: number | null };
};
const { memberRateRefusals } = (await import(
  /* @vite-ignore */ resolve(apiDir, "offer/member-rate-refusal.ts")
)) as {
  memberRateRefusals: (
    before: Record<string, unknown>,
    after: Record<string, unknown>,
    feePercent: number,
  ) => { refusals: unknown[] };
};

const OFFER_ID = "66f1c2a9e4b07d3a1c5e8f20";

type Shape = {
  name: string;
  source: "involve" | "accesstrade" | "impact";
  rows: unknown[];
};

/**
 * The partner-row shapes the API's tests read (member-rate-rule.spec.ts,
 * accesstrade-cpa-fixed-backfill.spec.ts, and the parity corpus): one rate,
 * tiers, words around a number, a range, mixed numbers and text, unitless
 * AccessTrade rewards, and fixed THB amounts after #5541.
 */
const SHAPES: readonly Shape[] = [
  { name: "one rate", source: "involve", rows: [{ Commission: "4.2%" }] },
  {
    name: "tiers 2% and 8%",
    source: "involve",
    rows: [{ Commission: "2%" }, { Commission: "8%" }],
  },
  {
    name: "tiers with a range",
    source: "involve",
    rows: [
      { Commission: "3.5%" },
      { Commission: "4.2857%" },
      { "New users": "0.49% - 1.47%" },
    ],
  },
  {
    name: 'a rate and "Up to 12%"',
    source: "involve",
    rows: [{ Commission: "4.2857%" }, { "New users": "Up to 12%" }],
  },
  { name: "a range", source: "involve", rows: [{ Commission: "3-5%" }] },
  {
    name: "a number and a percent",
    source: "involve",
    rows: [5.5, "2%"],
  },
  {
    name: "a percent and a USD amount",
    source: "involve",
    rows: [{ Team: "21%" }, { Single: "USD 9.10" }],
  },
  {
    name: "the AccessTrade live row",
    source: "accesstrade",
    rows: [{ CPA_SALES: "5%" }, { CPC: "100" }],
  },
  {
    name: "the same rows on Involve, where a bare number is a percent",
    source: "involve",
    rows: [{ CPA_SALES: "5%" }, { CPC: "70" }],
  },
  {
    name: "an AccessTrade THB amount after #5541",
    source: "accesstrade",
    rows: [{ CPA_SALES: "5%" }, { CPA_FIXED: "THB 50.00" }, { CPC: "100" }],
  },
  {
    name: "AccessTrade THB amounts only, after #5541",
    source: "accesstrade",
    rows: [{ CPA_FIXED: "THB 120.25" }, { CPA_FIXED: "THB 80.00" }],
  },
  {
    name: "an Impact flat amount stored bare",
    source: "impact",
    rows: [{ Commission: "5" }],
  },
  {
    name: "amounts and words only",
    source: "involve",
    rows: [{ Single: "USD 9.10" }, "12% for new users", "Flat 10 THB"],
  },
  { name: "a 0% rate", source: "involve", rows: [{ Commission: "0%" }] },
];

const WITH_PERCENT = SHAPES.filter(
  (shape) => apiPartnerPercent(shape.rows, shape.source) !== null,
);
const NO_PERCENT = SHAPES.filter(
  (shape) => apiPartnerPercent(shape.rows, shape.source) === null,
);

function program(shape: Shape, over: Partial<Offer> = {}): Offer {
  return {
    _id: OFFER_ID,
    offer_id: 4883,
    offer_name: "Agoda - CPS",
    offer_name_display: "Agoda",
    tracking_link: "https://invl.me/cl000002",
    lookup_value: "agoda_th",
    countries: "Thailand",
    countries_iso: ["TH"],
    currency: "THB",
    categories: "Travel",
    commissions: shape.rows,
    commission_tracking: "CPS",
    disabled: false,
    status: "approved",
    fee_mode: "auto",
    commission_store: 0,
    max_cap: null,
    all_product_types: true,
    product_types: [],
    competitor_rates: [],
    cashback_allowed: true,
    brand_id: "brand-1",
    source: shape.source,
    logo: "",
    logo_desktop: "",
    ...over,
  } as unknown as Offer;
}

const EDIT = {
  canEdit: true,
  open: true,
  blocked: false,
  onEdit: vi.fn(),
  onClose: vi.fn(),
  onSaved: vi.fn(),
};

function renderCashback(offer: Offer, feePercent: number) {
  render(
    <CashbackSection
      offer={offer}
      feePercent={feePercent}
      feeIsFallback={false}
      feePending={false}
      edit={EDIT}
      upsizeOpen={false}
      onEditUpsize={vi.fn()}
    />,
  );
}

async function save(): Promise<{
  body: FormData | undefined;
  error: string | null;
}> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  });
  return {
    body: mocks.patch.mock.calls[0]?.[1] as FormData | undefined,
    error: screen.queryByRole("alert")?.textContent ?? null,
  };
}

/** Whether the API refuses a GoGoCash rate raised from nothing to `member`. */
function apiRefuses(shape: Shape, member: number, fee: number): boolean {
  const row = { source: shape.source, commissions: shape.rows };
  return (
    memberRateRefusals(
      { ...row, commission_store: 0 },
      { ...row, commission_store: member },
      fee,
    ).refusals.length > 0
  );
}

/** The partner rates an admin types in the Auto box for one shape. */
function typedPartnerRates(shape: Shape): number[] {
  const partner = apiPartnerPercent(shape.rows, shape.source);
  const rates = [5, 50];
  if (partner !== null && partner > 0) rates.push(partner);
  if (partner !== null && partner + 1 <= 100) rates.push(partner + 1);
  return [...new Set(rates)];
}

describe("CashbackSection > the page's Auto limit is the API's limit (#5582)", () => {
  beforeEach(() => {
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  const BOX_CASES = SHAPES.flatMap((shape) =>
    [30, 5].flatMap((fee) =>
      typedPartnerRates(shape).map((typed) => ({ shape, fee, typed })),
    ),
  );

  it.each(
    BOX_CASES.map(
      (c) =>
        [
          `${c.shape.name}, a ${c.fee} percent fee, ${c.typed} typed`,
          c,
        ] as const,
    ),
  )(
    "%s: the page refuses the Auto save exactly when the API refuses it",
    async (_title, { shape, fee, typed }) => {
      renderCashback(program(shape), fee);
      fireEvent.change(screen.getByLabelText("Partner rate"), {
        target: { value: String(typed) },
      });
      const member = apiMemberCeiling(typed, fee);
      const refused = apiRefuses(shape, member, fee);

      const { body, error } = await save();

      if (!refused) {
        expect(error).toBeNull();
        expect(body?.get("commission_store")).toBe(String(member));
        return;
      }
      const partner = apiPartnerPercent(shape.rows, shape.source)!;
      const limit = classifyMemberRates(
        { commissions: shape.rows, source: shape.source },
        fee,
      ).percent_ceiling;
      expect(body).toBeUndefined();
      expect(error).toBe(
        `In Auto, members get at most ${limit}%: the partner's ${partner}% after the ${fee}% fee. Above it: the GoGoCash rate at ${member}%. Type the partner rate, or set GoGoCash fee to Manual.`,
      );
    },
  );

  it("holds saves the API refuses as well as ones it takes, so refusing or taking every save fails it", () => {
    const refused = BOX_CASES.filter((c) =>
      apiRefuses(c.shape, apiMemberCeiling(c.typed, c.fee), c.fee),
    );
    expect(refused.length).toBeGreaterThan(0);
    expect(refused.length).toBeLessThan(BOX_CASES.length);
    expect(NO_PERCENT.length).toBeGreaterThan(0);
    expect(WITH_PERCENT.length).toBeGreaterThan(0);
  });

  // The card's own example: the box suggests the partner's 5.5, and the
  // page saves what members get from it, 3.85, the API's limit, instead of
  // refusing it against "the partner's 2%".
  it('given Involve rows [5.5, "2%"] on a Manual program > then Auto starts from 5.5 and saves 3.85, the API limit', async () => {
    renderCashback(
      program(
        SHAPES.find((shape) => shape.name === "a number and a percent")!,
        {
          fee_mode: "manual",
          commission_store: 1,
        },
      ),
      30,
    );

    fireEvent.change(screen.getByLabelText("GoGoCash fee"), {
      target: { value: "auto" },
    });
    expect(screen.getByLabelText("Partner rate")).toHaveValue("5.5");
    const { body, error } = await save();

    expect(error).toBeNull();
    expect(body?.get("fee_mode")).toBe("auto");
    expect(body?.get("commission_store")).toBe("3.85");
  });

  // The refusal names the partner rate exactly as read, so the limit it
  // names is the partner's rate with the fee taken off once.
  it("given a partner rate with 4 decimals > then the refusal names it as read, not cut to 2", async () => {
    renderCashback(
      program({
        name: "four decimals",
        source: "involve",
        rows: [{ Commission: "4.2857%" }],
      }),
      30,
    );
    fireEvent.change(screen.getByLabelText("Partner rate"), {
      target: { value: "4.3" },
    });

    const { body, error } = await save();

    expect(body).toBeUndefined();
    expect(error).toBe(
      "In Auto, members get at most 2.99%: the partner's 4.2857% after the 30% fee. Above it: the GoGoCash rate at 3.01%. Type the partner rate, or set GoGoCash fee to Manual.",
    );
  });
});

/*
 * A member rate typed in Manual has no partner rate behind it. With a limit,
 * Auto holds it to the limit, as the API does; a rate well under every
 * limit (1%) is kept. Where no percent can be read, there is no limit to
 * hold it to, so the page keeps #5520's refusal (decided on #5582).
 */
describe("CashbackSection > a rate typed in Manual, kept in Auto (#5582, #5520)", () => {
  beforeEach(() => {
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  function manualProgram(shape: Shape): Offer {
    return program(shape, {
      fee_mode: "manual",
      commission_store: 1,
      all_product_types: false,
      product_types: [
        {
          name: "Flights",
          pay_in: "cashback",
          commission_info: "1",
          description: "",
        },
      ],
    });
  }

  async function switchAndSave() {
    fireEvent.change(screen.getByLabelText("GoGoCash fee"), {
      target: { value: "auto" },
    });
    return save();
  }

  it.each(
    WITH_PERCENT.filter(
      (shape) => apiPartnerPercent(shape.rows, shape.source)! > 0,
    ).map((shape) => [shape.name, shape] as const),
  )(
    "%s: a product type typed in Manual at 1%, under the limit, is saved in Auto",
    async (_name, shape) => {
      renderCashback(manualProgram(shape), 30);

      const { body, error } = await switchAndSave();

      expect(error).toBeNull();
      expect(body?.get("fee_mode")).toBe("auto");
      expect(body?.get("commission_store")).toBe("1");
    },
  );

  it.each(NO_PERCENT.map((shape) => [shape.name, shape] as const))(
    "%s: no percent, no limit, so a product type typed in Manual is refused in Auto",
    async (_name, shape) => {
      renderCashback(manualProgram(shape), 30);

      const { body, error } = await switchAndSave();

      expect(body).toBeUndefined();
      expect(error).toBe(
        "In Auto, members get the partner's rate after the fee, and no partner rate is a plain percent. Typed in Manual: Flights at 1%. Remove each one and add it again with its partner rate, or set GoGoCash fee to Manual.",
      );
    },
  );

  it("given tiers 2% and 8% > then a product type typed in Manual above 5.6 is refused against the top rate", async () => {
    renderCashback(
      program(
        SHAPES.find((shape) => shape.name === "tiers 2% and 8%")!,
        {
          fee_mode: "manual",
          commission_store: 6,
          all_product_types: false,
          product_types: [
            {
              name: "Hotels",
              pay_in: "cashback",
              commission_info: "6",
              description: "",
            },
          ],
        },
      ),
      30,
    );

    const { body, error } = await switchAndSave();

    expect(body).toBeUndefined();
    expect(error).toBe(
      "In Auto, members get at most 5.6%: the partner's 8% after the 30% fee. Above it: Hotels at 6%. Remove each one and add it again with its partner rate, or set GoGoCash fee to Manual.",
    );
  });
});

/*
 * The Max beside the partner link is the partner rate the Auto box starts
 * from and the limit is taken from: the API's `partnerPercent`. Before, the
 * row read "Max 12%" beside an Auto box of 4.2857.
 */
describe("PartnerLinkSection > the partner rate's Max is the Auto box's partner rate (#5582)", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  function partnerRateShown(): string {
    const term = screen.getByText("Partner rate", { selector: "dt" });
    return term.nextElementSibling?.textContent ?? "";
  }

  it.each(SHAPES.map((shape) => [shape.name, shape] as const))(
    "%s",
    (_name, shape) => {
      const offer = program(shape, { fee_mode: "manual", commission_store: 1 });
      render(
        <PartnerLinkSection offer={offer} edit={{ ...EDIT, open: false }} />,
      );
      const shown = partnerRateShown();
      cleanup();
      renderCashback(offer, 30);
      fireEvent.change(screen.getByLabelText("GoGoCash fee"), {
        target: { value: "auto" },
      });
      const box = (screen.getByLabelText("Partner rate") as HTMLInputElement)
        .value;
      const partner = apiPartnerPercent(shape.rows, shape.source);

      if (partner === null) {
        expect(shown).toBe(NO_PARTNER_PERCENT_LINE);
        expect(box).toBe("");
        return;
      }
      const max = /(?:Max )?([\d.]+)%$/.exec(shown)?.[1];
      expect(max).toBe(String(partner));
      if (partner > 0) expect(box).toBe(String(partner));
    },
  );

  it('given rows [4.2857%, "Up to 12%"] > then the row shows 4.2857%, never Max 12%', () => {
    render(
      <PartnerLinkSection
        offer={program(
          SHAPES.find((shape) => shape.name === 'a rate and "Up to 12%"')!,
        )}
        edit={{ ...EDIT, open: false }}
      />,
    );

    expect(partnerRateShown()).toBe("4.2857%");
  });

  it('given Involve rows [5.5, "2%"] > then the row shows Min 2% and Max 5.5%', () => {
    render(
      <PartnerLinkSection
        offer={program(
          SHAPES.find((shape) => shape.name === "a number and a percent")!,
        )}
        edit={{ ...EDIT, open: false }}
      />,
    );

    expect(partnerRateShown()).toBe("Min 2% · Max 5.5%");
  });

  it("given no partner rows > then the row shows a dash", () => {
    render(
      <PartnerLinkSection
        offer={program({ name: "none", source: "involve", rows: [] })}
        edit={{ ...EDIT, open: false }}
      />,
    );

    expect(partnerRateShown()).toBe("—");
  });
});
