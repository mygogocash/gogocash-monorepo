// @vitest-environment happy-dom
import { createElement, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { Offer } from "@/types/api";

const mocks = vi.hoisted(() => ({
  fetcher: vi.fn(),
  patch: vi.fn(),
  getBrandPage: vi.fn(),
  approveOffer: vi.fn(),
  rejectOffer: vi.fn(),
  apiRole: "viewer" as string,
  isHq: true,
  perms: new Set<string>(),
  rules: null as unknown,
  rulesRead: "done" as "done" | "pending" | "error",
}));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: mocks.patch, get: vi.fn() },
  fetcher: mocks.fetcher,
}));
vi.mock("@/lib/api", () => ({
  apiClient: {
    getBrandPage: mocks.getBrandPage,
    approveOffer: mocks.approveOffer,
    rejectOffer: mocks.rejectOffer,
  },
}));
vi.mock("@/lib/api/programmeRulesApi", () => ({
  useProgrammeRules: () => ({
    data: mocks.rulesRead === "done" ? mocks.rules : undefined,
    isPending: mocks.rulesRead === "pending",
    isError: mocks.rulesRead === "error",
    error: mocks.rulesRead === "error" ? new Error("Network Error") : null,
  }),
  useRecordProgrammeRules: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));
vi.mock("@/lib/api/activityApi", () => ({
  listAdminActivity: async () => ({ data: [] }),
}));
vi.mock("@/hooks/useSystemFeePercent", () => ({
  useSystemFeePercent: () => ({
    feePercent: 30,
    isFallback: false,
    isPending: false,
  }),
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: mocks.apiRole,
    countrySet: mocks.isHq ? "all" : ["VN"],
    isHq: mocks.isHq,
    can: (permission: string) => mocks.perms.has(permission),
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams("country=TH"),
  usePathname: () => "/brands/offer-1",
}));
vi.mock("./CashbackTermsHistory", () => ({
  default: (props: {
    offerId: string;
    maxCap: number | null;
    memberRate: number | null;
  }) =>
    createElement(
      "div",
      { "data-testid": "cashback-terms-history" },
      // #5438 review round 3, M1: no currency prop; each version carries its own.
      `${props.offerId}|${String(props.maxCap)}|${String(props.memberRate)}|${Object.keys(props).sort().join(",")}`,
    ),
}));

import ProgramPage from "./ProgramPage";
import { ACCEPT_UNCLEAR } from "./PartnerCurrencySection";

/*
 * #5438 slice 3 (founder decision C): a partner sync kept this capped
 * program out of the partner's new currency. The program page says so and,
 * for a Super Admin, accepts it in one step: each cap typed again in the new
 * cap currency, saved with the currency in one PATCH.
 */

const HELD = { currency: "VND", kept: "THB", since: "2026-11-05T05:00:00Z" };
const PATH = "/admin/offer/66f1c2a9e4b07d3a1c5e8f20/partner-currency";
const NOT_HELD =
  "This program no longer waits on that partner currency, so nothing was saved. Reload the program to see its currency now.";

function offer(over: Partial<Offer> = {}): Offer {
  return {
    _id: "66f1c2a9e4b07d3a1c5e8f20",
    offer_id: 5031,
    offer_name: "Shopee TH - CPS",
    offer_name_display: "Shopee TH - CPS",
    tracking_link: "https://invl.me/cl000001",
    lookup_value: "shopee_th",
    countries: "Thailand",
    countries_iso: ["TH"],
    currency: "THB",
    categories: "Marketplace",
    commissions: [{ Commission: "21.43%" }],
    disabled: false,
    status: "approved",
    commission_store: 7,
    max_cap: null,
    all_product_types: true,
    product_types: [],
    competitor_rates: [],
    cashback_allowed: true,
    brand_id: "brand-1",
    source: "involve",
    deeplink_store_id: "shopee_cps",
    merchant_domains: ["shopee.co.th"],
    tracking_period_mode: "auto",
    tracking_mode: "auto",
    confirm_mode: "auto",
    flow_type: "three_step",
    validation_terms: 30,
    payment_terms: 45,
    tracking_period: {
      tracking_days: 30,
      confirm_days: 45,
      source: "partner",
      tracking_source: "partner",
      confirm_source: "partner",
      flow_type: "three_step",
    },
    logo: "",
    logo_desktop: "",
    ...over,
  } as Offer;
}

function held(over: Partial<Offer> = {}): Offer {
  return offer({
    max_cap: 500,
    upsize_max_cap: 300,
    partner_currency_held: HELD,
    ...over,
  } as Partial<Offer>);
}

function renderPage(client = makeTestQueryClient()) {
  return render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(ProgramPage, {
        offerId: "66f1c2a9e4b07d3a1c5e8f20",
      }) as ReactNode,
    ),
  );
}

function programReads(): number {
  return mocks.fetcher.mock.calls.filter(
    ([url]) => url === "/offer/admin/66f1c2a9e4b07d3a1c5e8f20",
  ).length;
}

async function openAccept() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Edit partner currency" }),
  );
}

describe("ProgramPage > a partner currency a sync kept out (#5438 slice 3)", () => {
  beforeEach(() => {
    mocks.apiRole = "superadmin";
    mocks.isHq = true;
    mocks.perms = new Set();
    mocks.rules = null;
    mocks.rulesRead = "done";
    mocks.fetcher.mockResolvedValue(held());
    mocks.getBrandPage.mockResolvedValue({
      brand: { _id: "brand-1", name: "Shopee TH" },
      view: "TH",
      media: { logo: "" },
      programmes: [{ offer_id: "66f1c2a9e4b07d3a1c5e8f20", is_main: true }],
      link_total: 2,
    });
    mocks.patch.mockResolvedValue({ data: {} });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("P1: names the partner currency, the one kept and the hold on new purchases, and shows a viewer no Accept", async () => {
    mocks.apiRole = "viewer";
    renderPage();

    expect(
      await screen.findByRole("heading", { name: "Partner currency" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        /The partner now sends VND\. This program stays in THB, and its caps are in THB, so a new purchase in VND is held for review\. To accept VND, type the caps again in USD\./,
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Edit partner currency" }),
    ).toBeNull();
  });

  it.each([
    ["no record", { partner_currency_held: null }],
    ["a record a later sync made stale", { currency: "VND" }],
    [
      "a partner currency the caps count the same way",
      { partner_currency_held: { ...HELD, currency: "THB" } },
    ],
  ])("P2: shows nothing for %s", async (_label, over) => {
    mocks.fetcher.mockResolvedValue(held(over as Partial<Offer>));
    renderPage();

    expect(
      await screen.findByRole("heading", { name: "Shopee TH - CPS" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Partner currency" }),
    ).toBeNull();
  });

  it("P3: asks for each cap the program has again in the new cap currency, empty, and sends nothing until both are typed", async () => {
    renderPage();
    await openAccept();

    const max = screen.getByLabelText("Max cap (USD)") as HTMLInputElement;
    const upsize = screen.getByLabelText(
      "Upsize Max cap (USD)",
    ) as HTMLInputElement;
    expect(max.value).toBe("");
    expect(upsize.value).toBe("");
    expect(screen.getByText(/It was 500\.00 THB\./)).toBeTruthy();

    fireEvent.change(max, { target: { value: "15" } });
    fireEvent.click(screen.getByRole("button", { name: "Accept VND" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Upsize Max cap: A number up to 2 decimals. Type 0 to turn it off.",
    );
    expect(mocks.patch).not.toHaveBeenCalled();
  });

  it("P4: saves the currency and both caps in one PATCH, then reads the program again", async () => {
    renderPage();
    await openAccept();
    const readsBefore = programReads();

    fireEvent.change(screen.getByLabelText("Max cap (USD)"), {
      target: { value: "15.5" },
    });
    fireEvent.change(screen.getByLabelText("Upsize Max cap (USD)"), {
      target: { value: "0" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Accept VND" }));

    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    expect(mocks.patch).toHaveBeenCalledWith(PATH, {
      currency: "VND",
      max_cap: 15.5,
      upsize_max_cap: 0,
    });
    expect(
      await screen.findByText("VND accepted. The caps are in USD now."),
    ).toBeTruthy();
    await waitFor(() => expect(programReads()).toBeGreaterThan(readsBefore));
  });

  it("P5: shows the server's words when it refuses, and keeps the form open", async () => {
    mocks.patch.mockRejectedValue({
      status: 409,
      data: {
        statusCode: 409,
        code: "PARTNER_CURRENCY_NOT_HELD",
        message: NOT_HELD,
      },
    });
    renderPage();
    await openAccept();
    fireEvent.change(screen.getByLabelText("Max cap (USD)"), {
      target: { value: "15" },
    });
    fireEvent.change(screen.getByLabelText("Upsize Max cap (USD)"), {
      target: { value: "9" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Accept VND" }));

    expect((await screen.findByRole("alert")).textContent).toBe(NOT_HELD);
    expect(screen.getByLabelText("Max cap (USD)")).toBeTruthy();
    expect(screen.queryByText(/accepted\./)).toBeNull();
  });

  it("P6: a second click while the first save runs sends nothing more", async () => {
    let finish: (value: unknown) => void = () => undefined;
    mocks.patch.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    renderPage();
    await openAccept();
    fireEvent.change(screen.getByLabelText("Max cap (USD)"), {
      target: { value: "15" },
    });
    fireEvent.change(screen.getByLabelText("Upsize Max cap (USD)"), {
      target: { value: "9" },
    });
    const accept = screen.getByRole("button", { name: "Accept VND" });

    fireEvent.click(accept);
    fireEvent.click(accept);
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    finish({ data: {} });
    expect(
      await screen.findByText("VND accepted. The caps are in USD now."),
    ).toBeTruthy();
    expect(mocks.patch).toHaveBeenCalledTimes(1);
  });

  it("P7: a program with no cap now accepts the currency alone", async () => {
    mocks.fetcher.mockResolvedValue(held({ max_cap: null, upsize_max_cap: 0 }));
    renderPage();
    await openAccept();

    expect(screen.queryByLabelText("Max cap (USD)")).toBeNull();
    expect(
      screen.getByText(
        /This program has no cap now, so accepting changes only its currency\./,
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Accept VND" }));

    await waitFor(() =>
      expect(mocks.patch).toHaveBeenCalledWith(PATH, { currency: "VND" }),
    );
  });

  it("P8: a cap of a third decimal or text is refused on the page, before any request", async () => {
    renderPage();
    await openAccept();
    fireEvent.change(screen.getByLabelText("Max cap (USD)"), {
      target: { value: "15.555" },
    });
    fireEvent.change(screen.getByLabelText("Upsize Max cap (USD)"), {
      target: { value: "9" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Accept VND" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Max cap: A number up to 2 decimals.",
    );
    expect(mocks.patch).not.toHaveBeenCalled();
  });

  async function typeBoth() {
    fireEvent.change(screen.getByLabelText("Max cap (USD)"), {
      target: { value: "15" },
    });
    fireEvent.change(screen.getByLabelText("Upsize Max cap (USD)"), {
      target: { value: "9" },
    });
  }

  it.each([
    ["no answer at all", {}],
    ["a timeout", { status: 408, data: { message: "Request Timeout" } }],
    [
      "a server error",
      { status: 503, data: { message: "Service Unavailable" } },
    ],
  ])(
    "P9: %s says the currency may have been accepted and keeps Accept off until the program read again lands, then Accept and Cancel work again (review L1, round 3 L3)",
    async (_label, failure) => {
      mocks.patch.mockRejectedValue(failure);
      renderPage();
      await openAccept();
      await typeBoth();
      let land: () => void = () => undefined;
      mocks.fetcher.mockImplementation(
        () =>
          new Promise((resolve) => {
            land = () => resolve(held());
          }),
      );

      fireEvent.click(screen.getByRole("button", { name: "Accept VND" }));

      expect((await screen.findByRole("alert")).textContent).toBe(
        ACCEPT_UNCLEAR,
      );
      expect(
        screen
          .getByRole("button", { name: "Saving…" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(mocks.patch).toHaveBeenCalledTimes(1);

      await act(async () => {
        land();
      });

      await waitFor(() =>
        expect(
          screen
            .getByRole("button", { name: "Accept VND" })
            .hasAttribute("disabled"),
        ).toBe(false),
      );
      expect(
        screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled"),
      ).toBe(false);
    },
  );

  it("N7: the program page's terms history card is given no program currency to guess with, and the Cashback read view reads the caps in the currency they were typed in (review round 3, M1)", async () => {
    mocks.fetcher.mockResolvedValue(
      held({
        currency: "USD",
        cap_currency: "THB",
        partner_currency_held: null,
      } as Partial<Offer>),
    );
    renderPage();

    // Each version carries its caps' currency from the server
    // (CashbackTermsHistory.test.tsx); the card takes none of the program's.
    expect(
      (await screen.findByTestId("cashback-terms-history")).textContent,
    ).toMatch(/\|maxCap,memberRate,offerId$/);
    // The Cashback read view too.
    expect(screen.getByText("500.00 THB")).toBeTruthy();
  });

  it("P10: a 409 shows the server's words and reads the program again, so a gone record goes away (review L1)", async () => {
    mocks.patch.mockRejectedValue({
      status: 409,
      data: {
        statusCode: 409,
        code: "PARTNER_CURRENCY_NOT_HELD",
        message: NOT_HELD,
      },
    });
    renderPage();
    await openAccept();
    await typeBoth();
    const readsBefore = programReads();

    fireEvent.click(screen.getByRole("button", { name: "Accept VND" }));

    expect((await screen.findByRole("alert")).textContent).toBe(NOT_HELD);
    await waitFor(() => expect(programReads()).toBeGreaterThan(readsBefore));
  });

  it("P11: after an accept, focus lands on the Cashback heading, never on the page body (review L2)", async () => {
    renderPage();
    await openAccept();
    await typeBoth();
    mocks.fetcher.mockResolvedValue(
      held({ currency: "VND", partner_currency_held: null, max_cap: 15 }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Accept VND" }));

    await waitFor(() =>
      expect(document.activeElement?.id).toBe("program-cashback-title"),
    );
    expect(document.activeElement).not.toBe(document.body);
  });

  it("P12: Cancel then Edit opens the boxes empty again, with no old error (review L6)", async () => {
    renderPage();
    await openAccept();
    fireEvent.change(screen.getByLabelText("Max cap (USD)"), {
      target: { value: "15.555" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Accept VND" }));
    expect(await screen.findByRole("alert")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await openAccept();

    expect(
      (screen.getByLabelText("Max cap (USD)") as HTMLInputElement).value,
    ).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["approver", "support", "viewer"])(
    "P13: an %s sees the notice and no Edit, as the API's Super Admin floor refuses them (review L6)",
    async (role) => {
      mocks.apiRole = role;
      renderPage();

      expect(
        await screen.findByRole("heading", { name: "Partner currency" }),
      ).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Edit partner currency" }),
      ).toBeNull();
    },
  );

  it("P14: a country Super Admin outside the program's market sees Edit, and the API's refusal in its own words (review L6)", async () => {
    mocks.isHq = false;
    const outOfScope = "This record is outside your assigned markets.";
    mocks.patch.mockRejectedValue({
      status: 403,
      data: { statusCode: 403, message: outOfScope },
    });
    renderPage();
    await openAccept();
    await typeBoth();

    fireEvent.click(screen.getByRole("button", { name: "Accept VND" }));

    expect((await screen.findByRole("alert")).textContent).toBe(outOfScope);
    expect(
      screen
        .getByRole("button", { name: "Accept VND" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });
});
