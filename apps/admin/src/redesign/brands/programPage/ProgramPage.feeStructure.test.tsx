// @vitest-environment happy-dom
import { createElement, type ReactNode } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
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

/** The page on the app's query client: a new one, or one from an earlier visit. */
function renderPage(client: QueryClient = makeTestQueryClient()) {
  return render(
    createElement(
      QueryClientProvider,
      { client },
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

/** The Cashback section's read view, with no draft open. */
function cashbackSection(): HTMLElement {
  return screen.getByRole("region", { name: "Cashback" });
}

/** The value next to a label in the Cashback read view. */
function shownInCashback(label: string): string {
  const term = within(cashbackSection())
    .getAllByText(label)
    .find((node) => node.tagName.toLowerCase() === "dt");
  expect(term).toBeTruthy();
  return term?.nextElementSibling?.textContent?.trim() ?? "";
}

/*
 * #5527: the read view of an Auto program works its Default rate back
 * through Fee Structure's fee. Until Fee Structure answers that fee is the
 * 30% fallback, so the read view showed "Auto · 30%" and a stored 2.94 as
 * 4.2% for a moment, then 5% and 3.1%. After a failed read it kept showing
 * 30% as if it were the configured fee.
 */
describe("ProgramPage > the Cashback read view waits for Fee Structure (#5527)", () => {
  beforeEach(() => {
    mocks.getBrandPage.mockResolvedValue({
      brand: { _id: "brand-1", name: "Agoda" },
      view: "TH",
      media: { logo: "" },
      programmes: [{ offer_id: OFFER_ID, is_main: true }],
      link_total: 1,
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("given an Auto program while Fee Structure loads > then it shows no fee and no Default rate until the fee lands, then the fee and the rate worked back with it", async () => {
    mocks.fetcher.mockResolvedValue(offer());
    const fee = feeStructureOnItsWay();
    renderPage();
    await screen.findByRole("button", { name: "Edit cashback" });

    expect(shownInCashback("GoGoCash fee")).toBe(
      "Auto · Loading the fee structure.",
    );
    expect(shownInCashback("Default rate")).toBe("Loading the fee structure.");
    // Neither the fallback nor 2.94 worked back through it (4.2%).
    expect(cashbackSection().textContent).not.toContain("30%");
    expect(cashbackSection().textContent).not.toContain("4.2%");
    // Not a fee figure: the stored member rate, as before.
    expect(shownInCashback("GoGoCash rate")).toBe("2.94%");

    fee.land(5);
    await waitFor(() =>
      expect(shownInCashback("GoGoCash fee")).toBe("Auto · 5%"),
    );
    // 2.94 worked back at 5%: 3.0947, up to the next hundredth.
    expect(shownInCashback("Default rate")).toBe("3.1%");
  });

  it("given an Auto program and Fee Structure failed > then the read view says the 30% is a fallback, on the fee and on the Default rate worked back with it", async () => {
    mocks.fetcher.mockResolvedValue(offer());
    mocks.getFee.mockRejectedValue(new Error("fee structure is down"));
    renderPage();
    await screen.findByRole("button", { name: "Edit cashback" });

    await waitFor(() =>
      expect(shownInCashback("GoGoCash fee")).toBe(
        "Auto · Fee structure has not loaded, so 30% is used.",
      ),
    );
    expect(shownInCashback("Default rate")).toBe(
      "4.2% at the 30% fallback fee",
    );
  });

  it("given an Auto program and a Fee Structure answer with no usable fee > then the read view says the 30% is a fallback", async () => {
    mocks.fetcher.mockResolvedValue(offer());
    mocks.getFee.mockResolvedValue([{ system: 140 } as ResponseFee]);
    renderPage();
    await screen.findByRole("button", { name: "Edit cashback" });

    await waitFor(() =>
      expect(shownInCashback("GoGoCash fee")).toBe(
        "Auto · Fee structure has not loaded, so 30% is used.",
      ),
    );
    expect(shownInCashback("Default rate")).toBe(
      "4.2% at the 30% fallback fee",
    );
  });

  it("given a Manual program while Fee Structure loads and after it lands > then the read view is the same: Manual and the member rate as typed", async () => {
    mocks.fetcher.mockResolvedValue(offer({ fee_mode: "manual" }));
    const fee = feeStructureOnItsWay();
    renderPage();
    await screen.findByRole("button", { name: "Edit cashback" });

    expect(shownInCashback("GoGoCash fee")).toBe("Manual");
    expect(shownInCashback("Default rate")).toBe("2.94%");

    fee.land(5);
    const edit = screen.getByRole("button", { name: "Edit cashback" });
    // Fee Structure has answered once Edit is on again.
    await waitFor(() => expect(edit).toHaveProperty("disabled", false));
    expect(shownInCashback("GoGoCash fee")).toBe("Manual");
    expect(shownInCashback("Default rate")).toBe("2.94%");
  });

  it("given a Manual program and Fee Structure failed > then the read view is Manual and the member rate as typed, with no fallback", async () => {
    mocks.fetcher.mockResolvedValue(offer({ fee_mode: "manual" }));
    mocks.getFee.mockRejectedValue(new Error("fee structure is down"));
    renderPage();

    const edit = await screen.findByRole("button", { name: "Edit cashback" });
    // Fee Structure has answered (with a failure) once Edit is on again.
    await waitFor(() => expect(edit).toHaveProperty("disabled", false));
    expect(shownInCashback("GoGoCash fee")).toBe("Manual");
    expect(shownInCashback("Default rate")).toBe("2.94%");
    expect(cashbackSection().textContent).not.toContain("30%");
  });
});

/*
 * #5538: `makeQueryClient()` never refetches on mount, so a program opened
 * again after the fee changed in Fee Structure showed the fee cached on the
 * earlier visit as the configured one, and its Cashback draft opened on it.
 */
describe("ProgramPage > the fee is read again on every visit (#5538)", () => {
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

  it("given a 30% fee cached on an earlier visit and Fee Structure now at 5% > then the read view and Edit wait for the read again, and the draft opens on 5%", async () => {
    const client = makeTestQueryClient();
    mocks.getFee.mockResolvedValue([{ system: 30 } as ResponseFee]);
    const earlier = renderPage(client);
    await waitFor(() =>
      expect(shownInCashback("GoGoCash fee")).toBe("Auto · 30%"),
    );
    earlier.unmount();

    const fee = feeStructureOnItsWay();
    renderPage(client);
    const edit = await screen.findByRole("button", { name: "Edit cashback" });
    expect(shownInCashback("GoGoCash fee")).toBe(
      "Auto · Loading the fee structure.",
    );
    expect(edit).toHaveProperty("disabled", true);
    expect(announcedReason(edit)).toBe("Loading the fee structure.");

    await openCashbackOnceTheFeeLands(fee);
    expect(
      screen.getByRole("option", { name: "Auto · 5%" }),
    ).toBeInTheDocument();
    // 2.94 worked back at 5%, not at the 30% of the earlier visit (4.2).
    expect(screen.getByLabelText("Partner rate")).toHaveProperty(
      "value",
      "3.1",
    );
  });
});
