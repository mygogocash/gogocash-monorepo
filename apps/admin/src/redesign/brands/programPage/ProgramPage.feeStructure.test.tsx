// @vitest-environment happy-dom
import { createElement, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { Offer, ResponseFee } from "@/types/api";

/*
 * #5512, item 1: the program page with the real Fee Structure read
 * (`useSystemFeePercent`), so its loading and failed states really render.
 * A Cashback draft opened before Fee Structure answered showed the stored
 * rate through the 30% fallback, and the real fee then turned a stored 2.94
 * into 3.99 with nothing typed. Cashback's Edit now waits for the answer.
 */

const mocks = vi.hoisted(() => ({
  fetcher: vi.fn(),
  patch: vi.fn(),
  getBrandPage: vi.fn(),
  getFee: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: mocks.patch, get: vi.fn() },
  fetcher: mocks.fetcher,
}));
vi.mock("@/lib/api", () => ({
  apiClient: {
    getBrandPage: mocks.getBrandPage,
    getFee: mocks.getFee,
    approveOffer: vi.fn(),
    rejectOffer: vi.fn(),
  },
}));
vi.mock("@/lib/api/programmeRulesApi", () => ({
  useProgrammeRules: () => ({
    data: null,
    isPending: false,
    isError: false,
    error: null,
  }),
  useRecordProgrammeRules: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));
vi.mock("@/lib/api/activityApi", () => ({
  listAdminActivity: async () => ({ data: [] }),
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: "superadmin",
    countrySet: "all",
    isHq: true,
    can: () => true,
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams("country=TH"),
  usePathname: () => "/brands/offer-1",
}));
vi.mock("./CashbackTermsHistory", () => ({
  default: () => null,
}));

import ProgramPage from "./ProgramPage";

const OFFER_ID = "66f1c2a9e4b07d3a1c5e8f20";

function offer(over: Partial<Offer> = {}): Offer {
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
    commissions: [{ Commission: "3.1%" }],
    disabled: false,
    status: "approved",
    commission_store: 2.94,
    max_cap: null,
    all_product_types: true,
    product_types: [],
    competitor_rates: [],
    cashback_allowed: true,
    brand_id: "brand-1",
    source: "involve",
    logo: "",
    logo_desktop: "",
    ...over,
  } as Offer;
}

/** Fee Structure's answer, held until the test lands it. */
function feeStructureOnItsWay() {
  let land: (system: number) => void = () => {};
  mocks.getFee.mockImplementation(
    () =>
      new Promise<ResponseFee[]>((resolve) => {
        land = (system) => resolve([{ system } as ResponseFee]);
      }),
  );
  return { land: (system: number) => land(system) };
}

/** The text a screen reader announces as the element's description. */
function announcedReason(element: HTMLElement): string {
  return (element.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
    .join(" ");
}

function renderPage() {
  return render(
    createElement(
      QueryClientProvider,
      { client: makeTestQueryClient() },
      createElement(ProgramPage, { offerId: OFFER_ID }) as ReactNode,
    ),
  );
}

async function savedBody(): Promise<FormData> {
  await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
  expect(mocks.patch.mock.calls[0]?.[0]).toBe(
    `/admin/update-offer/${OFFER_ID}`,
  );
  return mocks.patch.mock.calls[0]?.[1] as FormData;
}

/** Cashback's Edit once Fee Structure has answered, then opened. */
async function openCashbackOnceTheFeeLands(fee: { land: (n: number) => void }) {
  fee.land(5);
  const edit = screen.getByRole("button", { name: "Edit cashback" });
  await waitFor(() => expect(edit).toHaveProperty("disabled", false));
  fireEvent.click(edit);
}

describe("ProgramPage > Cashback waits for Fee Structure (#5512)", () => {
  beforeEach(() => {
    mocks.fetcher.mockResolvedValue(offer());
    mocks.getBrandPage.mockResolvedValue({
      brand: { _id: "brand-1", name: "Agoda" },
      view: "TH",
      media: { logo: "" },
      programmes: [{ offer_id: OFFER_ID, is_main: true }],
      link_total: 1,
    });
    mocks.patch.mockResolvedValue({ data: {} });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("given Fee Structure still loading > then Cashback's Edit and Plan an upsize event are off and say why, and the other sections are not held", async () => {
    feeStructureOnItsWay();
    renderPage();

    const edit = await screen.findByRole("button", { name: "Edit cashback" });
    expect(edit).toHaveProperty("disabled", true);
    expect(announcedReason(edit)).toBe("Loading the fee structure.");
    const upsize = screen.getByRole("button", { name: "Plan an upsize event" });
    expect(upsize).toHaveProperty("disabled", true);
    expect(announcedReason(upsize)).toBe("Loading the fee structure.");
    fireEvent.click(edit);
    expect(screen.queryByLabelText("GoGoCash fee")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Edit partner and tracking link" }),
    ).toHaveProperty("disabled", false);
  });

  it("given Fee Structure landed > then the draft opens on its fee and a save with nothing typed keeps the stored member rate", async () => {
    const fee = feeStructureOnItsWay();
    renderPage();
    await screen.findByRole("button", { name: "Edit cashback" });

    await openCashbackOnceTheFeeLands(fee);
    expect(
      screen.getByRole("option", { name: "Auto · 5%" }),
    ).toBeInTheDocument();
    // 2.94 worked back at 5%: 3.0947, up to the next hundredth.
    expect(screen.getByLabelText("Partner rate")).toHaveProperty(
      "value",
      "3.1",
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    const body = await savedBody();
    expect(body.has("fee_mode")).toBe(false);
    expect(body.get("commission_store")).toBe("2.94");
  });

  it("given Fee Structure landed and the draft switched to Manual with nothing typed > then Manual saves the stored member rate", async () => {
    const fee = feeStructureOnItsWay();
    renderPage();
    await screen.findByRole("button", { name: "Edit cashback" });

    await openCashbackOnceTheFeeLands(fee);
    fireEvent.change(screen.getByLabelText("GoGoCash fee"), {
      target: { value: "manual" },
    });
    expect(screen.getByLabelText("Members get")).toHaveProperty(
      "value",
      "2.94",
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    const body = await savedBody();
    expect(body.get("fee_mode")).toBe("manual");
    expect(body.get("commission_store")).toBe("2.94");
  });

  // Unchanged: when Fee Structure cannot be read, Cashback opens on the 30%
  // fallback and says so, as before. The fee does not change under the draft.
  it("given Fee Structure failed > then Cashback opens on the 30% fallback and says so", async () => {
    mocks.getFee.mockRejectedValue(new Error("fee structure is down"));
    renderPage();

    const edit = await screen.findByRole("button", { name: "Edit cashback" });
    await waitFor(() => expect(edit).toHaveProperty("disabled", false));
    fireEvent.click(edit);
    expect(
      screen.getByRole("option", { name: "Auto · 30%" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("GoGoCash fee")).toHaveAccessibleDescription(
      "Fee structure has not loaded, so 30% is used.",
    );
  });
});
