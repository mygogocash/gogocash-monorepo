// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #3107 follow-up 6: an order the API marks as waiting for the partner's
 * payment reads "Approved, waiting for partner payment" on the Conversions
 * page (table, phone card and quick view), never a plain Approved.
 */

const mocks = vi.hoisted(() => ({
  clearError: vi.fn(),
  getConversion: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  patch: vi.fn(),
  searchParams: new URLSearchParams(),
}));

vi.mock("@/hooks/useApi", () => ({
  useApi: () => ({
    loading: false,
    error: null,
    getConversion: mocks.getConversion,
    clearError: mocks.clearError,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    countrySet: "all",
    canMutateGlobal: true,
    isHq: true,
  }),
}));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: mocks.patch },
}));

import ConversionTable from "./ConversionTable";

const LABEL = "Approved, waiting for partner payment";

const APPROVED_ROW = {
  conversion_id: 670041412,
  offer_id: 42,
  aff_sub1: "u_1",
  aff_sub2: null,
  aff_sub3: null,
  aff_sub4: null,
  aff_sub5: null,
  adv_sub1: "order-1",
  adv_sub2: "",
  adv_sub3: "",
  adv_sub4: null,
  adv_sub5: "",
  datetime_conversion: new Date("2026-11-20T03:00:00.000Z"),
  conversion_status: "approved",
  affiliate_remarks: null,
  currency: "THB",
  sale_amount: "1200",
  payout: "24",
  base_payout: "24",
  bonus_payout: "0",
  merchant_id: 7,
  offer_name: "Shopee",
  createdAt: new Date("2026-11-20T03:00:00.000Z"),
  updatedAt: new Date("2026-11-20T03:00:00.000Z"),
  market: "TH",
};

const WAITING_ROW = {
  ...APPROVED_ROW,
  conversion_id: 670041413,
  offer_name: "Lazada",
  awaiting_partner_payment: true,
};

const page = (data: unknown[] = []) => ({
  data,
  pagination: { page: 1, limit: 10, total: data.length, totalPages: 1 },
});

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

describe("ConversionTable > waiting for partner payment (#3107 follow-up 6)", () => {
  beforeEach(() => {
    mocks.clearError.mockReset();
    mocks.replace.mockReset();
    mocks.push.mockReset();
    mocks.patch.mockReset();
    mocks.getConversion.mockReset().mockResolvedValue(page());
    mocks.searchParams = new URLSearchParams();
    setViewport(1280);
  });

  afterEach(() => {
    cleanup();
  });

  it("given a marked row > then the table Status reads the waiting label", async () => {
    mocks.getConversion.mockResolvedValue(page([WAITING_ROW]));
    render(<ConversionTable />);

    expect(await screen.findAllByText(LABEL)).toHaveLength(1);
  });

  it("given a marked row > then the quick view Status reads the waiting label too", async () => {
    mocks.getConversion.mockResolvedValue(page([WAITING_ROW]));
    const user = userEvent.setup();
    render(<ConversionTable />);

    await user.click(await screen.findByText(/Lazada/));

    expect(
      await screen.findByRole("button", { name: /^close$/i }),
    ).toBeTruthy();
    expect(screen.getAllByText(LABEL)).toHaveLength(2);
  });

  it("given a marked row on a phone > then the card shows the waiting label once", async () => {
    setViewport(390);
    mocks.getConversion.mockResolvedValue(page([WAITING_ROW]));
    render(<ConversionTable />);

    expect(await screen.findAllByText(LABEL)).toHaveLength(1);
  });

  it("given a marked row on a phone > then the card header keeps the short status and the full label sits outside it", async () => {
    setViewport(390);
    mocks.getConversion.mockResolvedValue(page([WAITING_ROW]));
    render(<ConversionTable />);

    const title = await screen.findByRole("heading", {
      level: 3,
      name: /Lazada/,
    });
    const card = title.closest("article") as HTMLElement;
    // #9005: the slot is found by its hook; on a phone it sits on the row
    // under the name, so it is no longer the title's next sibling. The full
    // label is the card's subtitle, so it must stay out of both the name and
    // the status slot (the two parts the old title-row check covered). Each
    // part's own text is read, so a label joined into the name's text fails
    // too, not only an element whose whole text is the label. The card count
    // reads the card's whole text too, so a second copy anywhere in the card
    // fails, even inside a longer line such as "View <label>".
    const statusSlot = card.querySelector<HTMLElement>('[data-slot="status"]');
    expect({
      statusSlot: statusSlot?.textContent ?? null,
      labelInTitle: (title.textContent ?? "").includes(LABEL),
      labelInStatusSlot: (statusSlot?.textContent ?? "").includes(LABEL),
      labelInCard: (card.textContent ?? "").split(LABEL).length - 1,
    }).toEqual({
      statusSlot: "Approved",
      labelInTitle: false,
      labelInStatusSlot: false,
      labelInCard: 1,
    });
  });

  it("given an approved row with no mark > then its Status still reads Approved and nothing reads the waiting label", async () => {
    mocks.getConversion.mockResolvedValue(page([APPROVED_ROW]));
    render(<ConversionTable />);

    const offer = await screen.findByText(/Shopee/);
    const tableRow = offer.closest("tr");
    expect(tableRow).not.toBeNull();
    expect(within(tableRow as HTMLElement).getByText("Approved")).toBeTruthy();
    expect(screen.queryByText(LABEL)).toBeNull();
  });

  it("given an approved row with no mark > then the quick view Status still reads its stored status", async () => {
    mocks.getConversion.mockResolvedValue(page([APPROVED_ROW]));
    const user = userEvent.setup();
    render(<ConversionTable />);

    await user.click(await screen.findByText(/Shopee/));

    expect(
      await screen.findByRole("button", { name: /^close$/i }),
    ).toBeTruthy();
    const term = screen
      .getAllByText("Status")
      .find((el) => el.tagName === "DT");
    expect({
      quickView: term?.nextElementSibling?.textContent?.trim() ?? null,
      label: screen.queryByText(LABEL),
    }).toEqual({ quickView: "approved", label: null });
  });

  it("given an approved row with no mark on a phone > then the card shows no waiting label", async () => {
    setViewport(390);
    mocks.getConversion.mockResolvedValue(page([APPROVED_ROW]));
    render(<ConversionTable />);

    await screen.findAllByText(/Shopee/);

    expect(screen.queryByText(LABEL)).toBeNull();
  });
});
