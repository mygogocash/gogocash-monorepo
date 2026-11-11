// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Offer, OfferProductTypeEntry } from "@/types/api";

const mocks = vi.hoisted(() => ({
  fetcher: vi.fn(),
  patch: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: mocks.patch, get: vi.fn() },
  fetcher: mocks.fetcher,
}));

import CashbackSection from "./CashbackSection";

/*
 * #5512 review round 2: the one rule an Auto Cashback save keeps. In Auto,
 * members get the partner's rate after the fee, so a save that leaves the
 * program on Auto sends no member rate above the member-rate limit: here the
 * partner's 4% with the 30% fee taken off, 2.8. Rounds 1 and 2 each closed
 * one path to such a save, and the next review found another: a Manual
 * product type carried into Auto under All product types, then shown to
 * members by a later switch to Product types. So the rule is checked on the
 * body the save sends, and these tables drive every GoGoCash fee and Rates
 * combination, both ways, with nothing typed: the stored values unchanged.
 */

const OFFER_ID = "66f1c2a9e4b07d3a1c5e8f20";
const LIMIT = 2.8;

type FeeMode = "auto" | "manual";
type Rates = "all" | "types";

const VOUCHER: OfferProductTypeEntry = {
  name: "Voucher",
  pay_in: "cash",
  commission_info: "",
  amount: 100,
  currency: "THB",
  description: "",
};

function hotels(rate: string): OfferProductTypeEntry {
  return {
    name: "Hotels",
    pay_in: "cashback",
    commission_info: rate,
    description: "",
  };
}

type Stored = {
  stored: string;
  rate: number;
  lines: OfferProductTypeEntry[];
};

type Case = Stored & {
  opened: FeeMode;
  openedRates: Rates;
  mode: "kept" | "switched" | "switched and back";
  rates: "kept" | "switched";
};

function cases(stored: Stored[]): Case[] {
  return stored.flatMap((program) =>
    (["auto", "manual"] as const).flatMap((opened) =>
      (["all", "types"] as const).flatMap((openedRates) =>
        (["kept", "switched", "switched and back"] as const).flatMap((mode) =>
          (["kept", "switched"] as const).map((rates) => ({
            ...program,
            opened,
            openedRates,
            mode,
            rates,
          })),
        ),
      ),
    ),
  );
}

function otherMode(mode: FeeMode): FeeMode {
  return mode === "auto" ? "manual" : "auto";
}

/** The GoGoCash fee the program has once the save lands. */
function savedMode(c: Case): FeeMode {
  return c.mode === "switched" ? otherMode(c.opened) : c.opened;
}

function savedRates(c: Case): Rates {
  if (c.rates === "kept") return c.openedRates;
  return c.openedRates === "all" ? "types" : "all";
}

/** Drives the draft as the case says, saves, and reports what was sent. */
async function run(c: Case, commissions: unknown[]) {
  render(
    <CashbackSection
      offer={
        {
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
          commissions,
          disabled: false,
          status: "approved",
          fee_mode: c.opened,
          commission_store: c.rate,
          max_cap: null,
          all_product_types: c.openedRates === "all",
          product_types: c.lines.map((row) => ({ ...row })),
          competitor_rates: [],
          cashback_allowed: true,
          brand_id: "brand-1",
          source: "involve",
          logo: "",
          logo_desktop: "",
        } as unknown as Offer
      }
      feePercent={30}
      feeIsFallback={false}
      feePending={false}
      edit={{
        canEdit: true,
        open: true,
        blocked: false,
        onEdit: vi.fn(),
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }}
      upsizeOpen={false}
      onEditUpsize={vi.fn()}
    />,
  );
  const fee = screen.getByLabelText("GoGoCash fee");
  if (c.mode !== "kept") {
    fireEvent.change(fee, { target: { value: otherMode(c.opened) } });
  }
  if (c.mode === "switched and back") {
    fireEvent.change(fee, { target: { value: c.opened } });
  }
  if (c.rates === "switched") {
    fireEvent.change(screen.getByLabelText("Rates"), {
      target: { value: savedRates(c) },
    });
  }
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  });
  const body = mocks.patch.mock.calls[0]?.[1] as FormData | undefined;
  return { body, error: screen.queryByRole("alert")?.textContent ?? null };
}

/** Every member rate a body writes: the GoGoCash rate, then each cashback % product type. */
function memberRates(body: FormData): number[] {
  const rows = JSON.parse(String(body.get("product_types"))) as Array<{
    pay_in: string;
    commission_info: string;
    is_tagline?: boolean;
  }>;
  return [
    Number(body.get("commission_store")),
    ...rows
      .filter(
        (row) =>
          !row.is_tagline &&
          row.pay_in !== "cash" &&
          row.commission_info !== "",
      )
      .map((row) => Number(row.commission_info.replace(/%/g, ""))),
  ];
}

/** The stored member rates, as a Manual save sends them back. */
function storedRates(c: Case): number[] {
  return [
    c.rate,
    ...c.lines
      .filter((row) => row.pay_in !== "cash")
      .map((row) => Number(row.commission_info)),
  ];
}

function title(c: Case): string {
  return `${c.opened} program, ${c.openedRates === "all" ? "All product types" : "Product types"}, ${c.stored}: fee mode ${c.mode}, Rates ${c.rates}`;
}

describe("CashbackSection > no Auto save sends a member rate above the limit (#5512)", () => {
  beforeEach(() => {
    mocks.fetcher.mockReset();
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  describe("a partner with one rate, 4%: the limit is 2.8", () => {
    const TABLE = cases([
      { stored: "no product types, GoGoCash rate 3", rate: 3, lines: [] },
      { stored: "no product types, GoGoCash rate 2.8", rate: 2.8, lines: [] },
      { stored: "Hotels at 3", rate: 3, lines: [hotels("3")] },
      { stored: "Hotels at 2.8", rate: 2.8, lines: [hotels("2.8")] },
      {
        stored: "a cash product type, GoGoCash rate 3",
        rate: 3,
        lines: [VOUCHER],
      },
      {
        stored: "a cash product type, GoGoCash rate 2.8",
        rate: 2.8,
        lines: [VOUCHER],
      },
    ]);

    /**
     * Whether the save, left on Auto with nothing typed, would write a
     * member rate above 2.8. Every save sends every stored product type,
     * shown or hidden. The GoGoCash rate is the top product type, or the
     * stored rate when there is none (the two match here). Under All
     * product types it is the box: a draft that opened on Auto shows the
     * partner rate the stored rate came from, and one that opened on Manual
     * shows the partner's own 4%.
     */
    function keepsARateAbove(c: Case): boolean {
      if (
        c.lines.some(
          (row) => row.pay_in !== "cash" && Number(row.commission_info) > LIMIT,
        )
      ) {
        return true;
      }
      if (savedRates(c) === "all" && c.opened === "manual") return false;
      return c.rate > LIMIT;
    }

    it.each(TABLE.map((c) => [title(c), c] as const))(
      "%s",
      async (_title, c) => {
        const { body, error } = await run(c, [{ Commission: "4%" }]);

        if (savedMode(c) === "manual") {
          // Manual: members get exactly what was typed. Nothing typed, so
          // the stored member rates go back as they are.
          expect(error).toBeNull();
          expect(body && memberRates(body)).toEqual(storedRates(c));
          return;
        }
        if (keepsARateAbove(c)) {
          expect(body).toBeUndefined();
          expect(error).toMatch(
            /^In Auto, members get at most 2\.8%: the partner's 4% after the 30% fee\. /,
          );
          return;
        }
        expect(error).toBeNull();
        expect(body).toBeDefined();
        for (const rate of memberRates(body as FormData)) {
          expect(rate).toBeLessThanOrEqual(LIMIT);
        }
      },
    );

    it("holds Auto saves that go through as well as refused ones, so refusing every Auto save fails it", () => {
      const auto = TABLE.filter((c) => savedMode(c) === "auto");
      expect(auto.filter(keepsARateAbove).length).toBeGreaterThan(0);
      expect(auto.filter((c) => !keepsARateAbove(c)).length).toBeGreaterThan(0);
    });
  });

  // #5582: tiers have the API's limit, the top rate after the fee: 8% gives
  // 5.6. Every stored rate here is under it, so every save goes through,
  // typed in Manual or not. #5520 read tiers as no limit and refused the
  // Manual ones, which the API takes. A draft that opened on Manual starts
  // Auto from the top rate (#5525), so under All product types it sends 5.6.
  describe("a partner with tiers, 2% and 8%: the limit is 5.6 (#5582)", () => {
    const TABLE = cases([
      { stored: "no product types, GoGoCash rate 3", rate: 3, lines: [] },
      { stored: "Hotels at 3", rate: 3, lines: [hotels("3")] },
      {
        stored: "a cash product type, GoGoCash rate 3",
        rate: 3,
        lines: [VOUCHER],
      },
    ]);

    it.each(TABLE.map((c) => [title(c), c] as const))(
      "%s",
      async (_title, c) => {
        const { body, error } = await run(c, [
          { Commission: "2%" },
          { Commission: "8%" },
        ]);

        expect(error).toBeNull();
        expect(body).toBeDefined();
        if (savedMode(c) === "manual") {
          expect(memberRates(body as FormData)).toEqual(storedRates(c));
          return;
        }
        if (c.opened === "manual" && savedRates(c) === "all") {
          expect(memberRates(body as FormData)[0]).toBe(5.6);
        }
        for (const rate of memberRates(body as FormData)) {
          expect(rate).toBeLessThanOrEqual(5.6);
        }
      },
    );
  });

  // Where no partner percent can be read (here a fixed THB amount) there is
  // no limit to hold a rate to, as on the API. Then only a rate with a
  // partner rate behind it is kept in Auto: none of a draft that opened on
  // Manual (each was typed as a member rate), and each of one that opened on
  // Auto (an Auto save stored it from a partner rate). This is #5520's rule,
  // kept on #5582. Under All product types the Auto box starts empty, so the
  // save asks for the partner rate.
  describe("a partner with no percent, a fixed THB amount: no limit (#5582)", () => {
    const TABLE = cases([
      { stored: "no product types, GoGoCash rate 3", rate: 3, lines: [] },
      { stored: "Hotels at 3", rate: 3, lines: [hotels("3")] },
      {
        stored: "a cash product type, GoGoCash rate 3",
        rate: 3,
        lines: [VOUCHER],
      },
    ]);

    it.each(TABLE.map((c) => [title(c), c] as const))(
      "%s",
      async (_title, c) => {
        const { body, error } = await run(c, [{ Single: "THB 50" }]);

        if (savedMode(c) === "manual") {
          expect(error).toBeNull();
          expect(body && memberRates(body)).toEqual(storedRates(c));
          return;
        }
        if (c.opened === "manual") {
          expect(body).toBeUndefined();
          expect(error).toMatch(
            /^(Type the partner rate\. Auto takes the fee off it\.|In Auto, members get the partner's rate after the fee, and no partner rate is a plain percent\. )/,
          );
          return;
        }
        expect(error).toBeNull();
        expect(body && memberRates(body)).toEqual(storedRates(c));
      },
    );
  });
});
