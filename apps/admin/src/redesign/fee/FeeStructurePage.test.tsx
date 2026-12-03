// @vitest-environment happy-dom
/**
 * Fee structure (redesign tab 8): every state of the page and every save,
 * wired to the real client calls with the exact bodies. The API layer is
 * mocked; the kit components are real.
 */
import React from "react";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setViewportWidth } from "@/redesign/testing/narrowViewport";
import {
  expectCardParts,
  expectCards,
  expectShown,
  usePhoneWindow,
} from "@/redesign/testing/stackedCards";
import { formatDateTimeLine } from "@/redesign/format";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  chooseShow,
  findPagerNav,
  pagerRange,
} from "@/redesign/testing/pagerControls";
import type { FeeRateHistoryResponse, ResponseFee } from "@/types/api";

const api = vi.hoisted(() => ({
  getFee: vi.fn(),
  patchFee: vi.fn(),
  getFeeRateHistory: vi.fn(),
}));

vi.mock("@/lib/api", () => ({ default: api, apiClient: api }));

const perms = vi.hoisted(() => ({
  apiRole: "superadmin" as string,
  manage: true,
  global: true,
  globalSetting: true,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: perms.apiRole,
    can: (permission: string) =>
      permission === "fee:manage" ? perms.manage : true,
    canMutateGlobal: perms.global,
    canChangeGlobalSetting: perms.globalSetting,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import FeeStructurePage from "./FeeStructurePage";

const region = (
  id: string,
  countryCode: string,
  currency: string,
  feeWithdraw: number,
  minimumWithdraw: number,
) => ({
  id,
  countryCode,
  currency,
  feeWithdraw,
  minimumWithdraw,
  max_cap_mode: "percent" as const,
  max_cap_percent: 30,
  max_cap_amount: 0,
  max_cap_currency: currency,
});

function liveFee(overrides: Partial<ResponseFee> = {}): ResponseFee {
  return {
    _id: "fee-1",
    system: 30,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-10-02T09:42:00.000Z"),
    __v: 0,
    minimum_withdraw_thb: 50,
    minimum_withdraw_usd: 5,
    fee_withdraw_thb: 20,
    fee_withdraw_usd: 1,
    global_withdraw_fee: 20,
    global_minimum_withdraw: 50,
    global_withdraw_currency: "THB",
    global_max_cap_mode: "percent",
    global_max_cap_percent: 30,
    referral_bonus_percent: 10,
    withdraw_regions: [
      region("r-th", "TH", "THB", 20, 50),
      region("r-us", "US", "USD", 1, 5),
      region("r-vn", "VN", "USD", 1, 5),
    ],
    ...overrides,
  };
}

const HISTORY: FeeRateHistoryResponse = {
  data: [
    {
      id: "evt-1",
      occurred_at: "2026-10-02T09:42:00.000Z",
      actor: { id: "a-1", label: "ploy.k", role: "superadmin" },
      changes: [
        {
          field: "withdraw_regions.minimumWithdraw",
          country: "TH",
          from: 100,
          to: 50,
          from_unit: "THB",
          to_unit: "THB",
        },
      ],
    },
  ],
  total: 1,
  page: 1,
  limit: 25,
};

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <FeeStructurePage />
    </QueryClientProvider>,
  );
}

async function settle() {
  await act(async () => {});
}

beforeEach(() => {
  perms.apiRole = "superadmin";
  perms.manage = true;
  perms.global = true;
  perms.globalSetting = true;
  api.getFee.mockResolvedValue([liveFee()]);
  api.getFeeRateHistory.mockResolvedValue(HISTORY);
  api.patchFee.mockImplementation(async (_id: string, patch: object) => ({
    ...liveFee(),
    ...patch,
  }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("1A · Fee structure (page 8, #4200)", () => {
  it("shows the three frames, both sections, the country table and the history", async () => {
    renderPage();

    expect(
      screen.getByRole("heading", { level: 1, name: "Fee structure" }),
    ).toBeTruthy();
    expect(
      await screen.findByText(
        "Members get 70% of every partner payout. GoGoCash keeps 30%.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Out of each withdrawal. On a 50.00 THB withdrawal, the member gets 30.00 THB.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "The default and Thailand. The other 2 countries: 5.00 USD.",
      ),
    ).toBeTruthy();

    const cashback = screen.getByRole("region", { name: "Cashback fee" });
    expect(within(cashback).getByText("Applied to all brands and programs"));
    expect(within(cashback).getByText("70%")).toBeTruthy();
    expect(
      within(cashback)
        .getByRole("link", { name: /Open Referral program/ })
        .getAttribute("href"),
    ).toBe("/referral-programme");

    const countries = screen.getByRole("table", { name: "Countries" });
    expect(within(countries).getByText("Thailand")).toBeTruthy();
    expect(within(countries).getAllByText("5.00 USD")).toHaveLength(2);
    expect(
      screen.getByText(
        /3 countries have their own fee and minimum\. Every other country uses the default\./,
      ),
    ).toBeTruthy();

    const history = await screen.findByRole("table", {
      name: "Change history",
    });
    expect(within(history).getByText("ploy.k")).toBeTruthy();
    expect(within(history).getByText("Super Admin")).toBeTruthy();
    expect(
      within(history).getByText("Minimum withdrawal · Thailand"),
    ).toBeTruthy();
    expect(within(history).getByText("100.00 THB → 50.00 THB")).toBeTruthy();
    expect(api.getFeeRateHistory).toHaveBeenCalledWith({ page: 1, limit: 25 });
  });

  it("history: Show on page 1 reads page 1 again at the size picked (#5707)", async () => {
    api.getFeeRateHistory.mockResolvedValue({ ...HISTORY, total: 80 });
    renderPage();
    const nav = await findPagerNav("Change history pages");
    chooseShow(nav, 50);
    await waitFor(() =>
      expect(api.getFeeRateHistory).toHaveBeenLastCalledWith({
        page: 1,
        limit: 50,
      }),
    );
    expect(pagerRange(nav)).toBe("Showing 1 to 50 of 80 results");
  });

  it("loading: grey frames while the fee record is on its way", () => {
    api.getFee.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Loading the fee structure")).toBeTruthy();
    expect(
      screen.getByRole("heading", { level: 1, name: "Fee structure" }),
    ).toBeTruthy();
  });

  it("no record: says the server returned none and offers no edit", async () => {
    api.getFee.mockResolvedValue([]);
    renderPage();
    expect(
      await screen.findByText(/The server returned no fee record/),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
  });

  it("history empty and history failed are their own states", async () => {
    api.getFeeRateHistory.mockResolvedValueOnce({
      data: [],
      total: 0,
      page: 1,
      limit: 25,
    });
    renderPage();
    expect(
      await screen.findByText(/No fee changes are recorded yet/),
    ).toBeTruthy();
    cleanup();

    api.getFeeRateHistory.mockRejectedValueOnce(new Error("Not found"));
    renderPage();
    expect(
      await screen.findByText(
        "The change history could not be loaded: Not found",
      ),
    ).toBeTruthy();
  });

  it("view only: without fee:manage, or on a country account, shows the HQ line and no Edit", async () => {
    perms.manage = false;
    renderPage();
    await screen.findByText("Withdrawal minimum amount");
    expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
    expect(
      screen.getByText("Only a head-office Super Admin can change fees"),
    ).toBeTruthy();
    cleanup();

    perms.manage = true;
    perms.global = false;
    renderPage();
    await screen.findByText("Withdrawal minimum amount");
    expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
    expect(
      screen.getByText("Only a head-office Super Admin can change fees"),
    ).toBeTruthy();
  });

  it("FeeStructurePage > given an HQ Admin with fee:manage > then no Edit, because the server saves fees for a Super Admin only (#6548)", async () => {
    perms.apiRole = "approver";
    renderPage();
    await screen.findByText("Withdrawal minimum amount");
    expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
    expect(
      screen.getByText("Only a head-office Super Admin can change fees"),
    ).toBeTruthy();
  });
});

describe("1F · Could not load (page 8, #4200)", () => {
  it("shows the StateBlock error with the server's reason and Try again reads again", async () => {
    api.getFee.mockRejectedValueOnce(new Error("Fee service is down"));
    renderPage();

    expect(
      await screen.findByRole("heading", { level: 1, name: "Fee structure" }),
    ).toBeTruthy();
    expect(
      await screen.findByText("Could not load fee structure"),
    ).toBeTruthy();
    expect(screen.getByText("Fee service is down")).toBeTruthy();
    await settle();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Withdrawal minimum amount")).toBeTruthy();
    expect(api.getFee).toHaveBeenCalledTimes(2);
  });
});

describe("1B · Cashback fee on edit mode (page 8, #4200)", () => {
  it("opens only the cashback fee with members get and the worked example", async () => {
    renderPage();
    await settle();
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit cashback fee" }),
    );

    expect(
      screen.getByRole("textbox", { name: "GoGoCash keeps (%)" }),
    ).toBeTruthy();
    expect(screen.getByText("Members get")).toBeTruthy();
    expect(screen.getByText("70%")).toBeTruthy();
    expect(
      screen.getByText("Partner pays 10.00% → members get 7.00%"),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Save cashback fee" }),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Default fee (THB)" })).toBe(
      null,
    );
  });

  it("refuses more than 2 decimals and above 100, and an unchanged fee, with the tick held off", async () => {
    renderPage();
    await settle();
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit cashback fee" }),
    );
    const checkbox = screen.getByRole("checkbox") as HTMLInputElement;
    expect(checkbox.disabled).toBe(true); // unchanged: 30

    const input = screen.getByRole("textbox", { name: "GoGoCash keeps (%)" });
    await userEvent.clear(input);
    await userEvent.type(input, "28.555");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("From 0 to 100, up to 2 decimals")).toBeTruthy();
    expect(checkbox.disabled).toBe(true);

    await userEvent.clear(input);
    await userEvent.type(input, "101");
    expect(checkbox.disabled).toBe(true);
    expect(api.patchFee).not.toHaveBeenCalled();
  });

  it("a refused save keeps the edit open with the reason, and unticks for a retry", async () => {
    api.patchFee.mockRejectedValueOnce(
      new Error("system fee must be between 0 and 100"),
    );
    renderPage();
    await settle();
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit cashback fee" }),
    );
    const input = screen.getByRole("textbox", { name: "GoGoCash keeps (%)" });
    await userEvent.clear(input);
    await userEvent.type(input, "28");
    await userEvent.click(screen.getByRole("checkbox"));
    await settle();
    await userEvent.click(
      screen.getByRole("button", { name: "Save cashback fee" }),
    );

    expect(
      await screen.findByText(
        "The cashback fee was not saved: system fee must be between 0 and 100",
      ),
    ).toBeTruthy();
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
      false,
    );
    expect(
      (
        screen.getByRole("textbox", {
          name: "GoGoCash keeps (%)",
        }) as HTMLInputElement
      ).value,
    ).toBe("28");
  });

  it("Cancel closes the section without a request, and only one section opens at a time", async () => {
    renderPage();
    await settle();
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit cashback fee" }),
    );
    const withdrawalEdit = screen.getByRole("button", {
      name: "Edit withdrawal fee",
    }) as HTMLButtonElement;
    expect(withdrawalEdit.disabled).toBe(true);
    expect(withdrawalEdit.title).toBe("Save or cancel the cashback fee first");

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("textbox", { name: "GoGoCash keeps (%)" })).toBe(
      null,
    );
    expect(api.patchFee).not.toHaveBeenCalled();
  });
});

describe("1D · Confirm before save (page 8, #4200)", () => {
  it("holds Save off until the tick is checked, then a press is final", async () => {
    renderPage();
    await settle();
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit cashback fee" }),
    );

    const input = screen.getByRole("textbox", { name: "GoGoCash keeps (%)" });
    await userEvent.clear(input);
    await userEvent.type(input, "28");

    const save = screen.getByRole("button", { name: "Save cashback fee" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(
      screen.getByText(
        "I checked the new cashback fee: 28%. Every brand's GoGoCash rate changes when I save.",
      ),
    ).toBeTruthy();

    await userEvent.click(screen.getByRole("checkbox"));
    await settle();
    expect((save as HTMLButtonElement).disabled).toBe(false);
    expect(api.patchFee).not.toHaveBeenCalled();
  });
});

describe("1E · Saved (page 8, #4200)", () => {
  it("saves only the cashback fee after the tick, then shows the confirmation", async () => {
    renderPage();
    await settle();
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit cashback fee" }),
    );

    const input = screen.getByRole("textbox", { name: "GoGoCash keeps (%)" });
    await userEvent.clear(input);
    await userEvent.type(input, "28");
    expect(screen.getByText("72%")).toBeTruthy();
    expect(
      screen.getByText("Partner pays 10.00% → members get 7.20%"),
    ).toBeTruthy();

    const save = screen.getByRole("button", { name: "Save cashback fee" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole("checkbox"));
    await settle();
    await userEvent.click(save);

    expect(api.patchFee).toHaveBeenCalledTimes(1);
    expect(api.patchFee).toHaveBeenCalledWith("fee-1", { system: 28 });
    expect(
      await screen.findByText(
        "You changed the cashback fee from 30% to 28%. Every brand's GoGoCash rate follows it now.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "GoGoCash keeps (%)" })).toBe(
      null,
    );
    await waitFor(() =>
      expect(api.getFeeRateHistory.mock.calls.length).toBeGreaterThan(1),
    );
  });
});

describe("1C · Withdrawal fee on edit mode (page 8, #4200)", () => {
  it("edits a row, adds a highlighted country, removes one from its Action menu, and saves the exact body", async () => {
    renderPage();
    await settle();
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit withdrawal fee" }),
    );

    const thMin = screen.getByRole("textbox", {
      name: "Minimum withdrawal for Thailand",
    });
    await userEvent.clear(thMin);
    await userEvent.type(thMin, "100.50");

    await userEvent.click(
      screen.getByRole("button", { name: "Add a country" }),
    );
    const table = screen.getByRole("table", { name: "Countries" });
    const newRow = within(table)
      .getByRole("combobox", { name: "Country for new row 1" })
      .closest("tr") as HTMLElement;
    expect(newRow.className).toContain("bg-ggc-accent-tint");
    await userEvent.selectOptions(
      within(newRow).getByRole("combobox", { name: "Country for new row 1" }),
      "KH",
    );
    await userEvent.type(
      within(newRow).getByRole("textbox", {
        name: "Withdrawal fee for Cambodia",
      }),
      "1.00",
    );
    await userEvent.type(
      within(newRow).getByRole("textbox", {
        name: "Minimum withdrawal for Cambodia",
      }),
      "5.00",
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Action for Vietnam" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Remove Vietnam" }),
    );

    expect(screen.getByText("3 changes to save")).toBeTruthy();
    expect(
      screen.getByText("Thailand minimum: 50.00 THB → 100.50 THB"),
    ).toBeTruthy();
    expect(
      screen.getByText("Add Cambodia: 1.00 USD fee, 5.00 USD minimum"),
    ).toBeTruthy();
    expect(
      screen.getByText("Remove Vietnam: it uses the default after the save"),
    ).toBeTruthy();

    await userEvent.click(screen.getByRole("checkbox"));
    await settle();
    await userEvent.click(
      screen.getByRole("button", { name: "Save withdrawal fees" }),
    );

    expect(api.patchFee).toHaveBeenCalledTimes(1);
    const [id, body] = api.patchFee.mock.calls[0];
    expect(id).toBe("fee-1");
    expect(body).toEqual({
      global_withdraw_fee: 20,
      global_minimum_withdraw: 50,
      global_withdraw_currency: "THB",
      withdraw_regions: [
        region("r-th", "TH", "THB", 20, 100.5),
        region("r-us", "US", "USD", 1, 5),
        {
          id: expect.any(String),
          countryCode: "KH",
          currency: "USD",
          feeWithdraw: 1,
          minimumWithdraw: 5,
          max_cap_mode: "percent",
          max_cap_percent: 0,
          max_cap_amount: 0,
          max_cap_currency: "USD",
        },
      ],
      fee_withdraw_thb: 20,
      minimum_withdraw_thb: 100.5,
      fee_withdraw_usd: 1,
      minimum_withdraw_usd: 5,
    });
    expect("referral_bonus_percent" in body).toBe(false);
    expect("system" in body).toBe(false);
    expect(
      await screen.findByText(
        "You saved 3 withdrawal fee changes. Members pay the new fees from their next withdrawal.",
      ),
    ).toBeTruthy();
  });

  it("refuses a minimum that is not more than the fee, and holds the save off", async () => {
    renderPage();
    await settle();
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit withdrawal fee" }),
    );
    const usMin = screen.getByRole("textbox", {
      name: "Minimum withdrawal for United States",
    });
    await userEvent.clear(usMin);
    await userEvent.type(usMin, "1.00");

    expect(usMin.getAttribute("aria-invalid")).toBe("true");
    expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(
      true,
    );

    const defaultFee = screen.getByRole("textbox", {
      name: "Default fee (THB)",
    });
    await userEvent.clear(defaultFee);
    await userEvent.type(defaultFee, "1,000");
    expect(defaultFee.getAttribute("aria-invalid")).toBe("true");
    expect(
      screen.getByText("A number, 0 or more, up to 2 decimals, no commas"),
    ).toBeTruthy();
    expect(api.patchFee).not.toHaveBeenCalled();
  });
});

describe("FeeStructurePage: withdrawal processing time", () => {
  const processingFee = (from: number, to: number) =>
    liveFee({
      withdraw_processing_days_min: from,
      withdraw_processing_days_max: to,
    });

  it("absent: a fee without the two keys renders no processing-time section", async () => {
    renderPage();
    await screen.findByRole("region", { name: "Withdrawal fee" });
    expect(
      screen.queryByRole("region", { name: "Withdrawal processing time" }),
    ).toBeNull();
  });

  it("read: a fee with 3 and 5 shows 3 to 5 business days, after the withdrawal fee", async () => {
    api.getFee.mockResolvedValue([processingFee(3, 5)]);
    renderPage();

    const processing = await screen.findByRole("region", {
      name: "Withdrawal processing time",
    });
    expect(within(processing).getByText("3 to 5 business days")).toBeTruthy();
    const withdrawal = screen.getByRole("region", { name: "Withdrawal fee" });
    expect(
      withdrawal.compareDocumentPosition(processing) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("edit: an admin with fee:manage opens the section, saves 4 and 7, and the PATCH carries exactly the two keys", async () => {
    // The first read shows 3 to 5; the reads after the save show what the server now holds.
    api.getFee
      .mockResolvedValueOnce([processingFee(3, 5)])
      .mockResolvedValue([processingFee(4, 7)]);
    renderPage();
    await settle();
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Edit withdrawal processing time",
      }),
    );
    const withdrawalEdit = screen.getByRole("button", {
      name: "Edit withdrawal fee",
    }) as HTMLButtonElement;
    expect(withdrawalEdit.disabled).toBe(true);

    const from = screen.getByRole("spinbutton", { name: "From" });
    await userEvent.clear(from);
    await userEvent.type(from, "4");
    const to = screen.getByRole("spinbutton", { name: "To" });
    await userEvent.clear(to);
    await userEvent.type(to, "7");
    await userEvent.click(screen.getByRole("checkbox"));
    await settle();
    await userEvent.click(
      screen.getByRole("button", { name: "Save processing time" }),
    );

    expect(api.patchFee).toHaveBeenCalledTimes(1);
    const [id, body] = api.patchFee.mock.calls[0];
    expect(id).toBe("fee-1");
    expect(body).toEqual({
      withdraw_processing_days_min: 4,
      withdraw_processing_days_max: 7,
    });
    expect(
      await screen.findByText(
        "You changed the withdrawal processing time to 4 to 7 business days.",
      ),
    ).toBeTruthy();
    const processing = screen.getByRole("region", {
      name: "Withdrawal processing time",
    });
    expect(within(processing).getByText("4 to 7 business days")).toBeTruthy();
  });

  it("view only: without fee:manage the section shows the value and no Edit", async () => {
    perms.manage = false;
    api.getFee.mockResolvedValue([processingFee(3, 5)]);
    renderPage();

    const processing = await screen.findByRole("region", {
      name: "Withdrawal processing time",
    });
    expect(within(processing).getByText("3 to 5 business days")).toBeTruthy();
    expect(
      within(processing).queryByRole("button", { name: /^Edit/ }),
    ).toBeNull();

    // fee:manage alone is not enough: a country account cannot change the
    // global fee setting either (the page's mayEdit rule).
    cleanup();
    perms.manage = true;
    perms.global = false;
    renderPage();
    const countryView = await screen.findByRole("region", {
      name: "Withdrawal processing time",
    });
    expect(
      within(countryView).queryByRole("button", { name: /^Edit/ }),
    ).toBeNull();
  });
});

/*
 * #5366 (founder decision, 3 Nov 2026): the referral bonus is head office's.
 * This page never shows or sends it (the Referral program page owns it), so a
 * region lead keeps every Edit here, and their saves carry no referral bonus.
 */
describe("FeeStructurePage: a region lead and the referral bonus (#5366)", () => {
  it("keeps Edit on the fees, shows no referral bonus box, and saves the cashback fee without it", async () => {
    perms.globalSetting = false;
    renderPage();
    await settle();

    expect(
      await screen.findByRole("button", { name: "Edit withdrawal fee" }),
    ).toBeTruthy();
    expect(
      screen.queryByText("Only a head-office Super Admin can change fees"),
    ).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Edit cashback fee" }),
    );
    expect(screen.queryByRole("textbox", { name: /referral/i })).toBeNull();
    expect(screen.queryByRole("spinbutton", { name: /referral/i })).toBeNull();

    const input = screen.getByRole("textbox", { name: "GoGoCash keeps (%)" });
    await userEvent.clear(input);
    await userEvent.type(input, "28");
    await userEvent.click(screen.getByRole("checkbox"));
    await settle();
    await userEvent.click(
      screen.getByRole("button", { name: "Save cashback fee" }),
    );

    expect(api.patchFee).toHaveBeenCalledTimes(1);
    expect(api.patchFee).toHaveBeenCalledWith("fee-1", { system: 28 });
  });
});

describe("Fee structure below 768px (#5707 S12)", () => {
  usePhoneWindow();

  it("draws the country fees and the change history as cards", async () => {
    renderPage();
    await screen.findByRole("list", { name: "Change history" });
    const countries = expectCards("Countries", "Thailand");
    // The country column says only the card's name: it is not folded again.
    expectCardParts(countries[0], {
      facts: ["Currency", "Withdrawal fee", "Minimum withdrawal"],
      folded: [],
    });
    expect(within(countries[0]).getByText("THB")).toBeTruthy();
    // A change is named for when and by whom, so one admin's changes differ.
    const history = expectCards(
      "Change history",
      `Change on ${formatDateTimeLine(HISTORY.data[0].occurred_at)} by ploy.k`,
    );
    expectCardParts(history[0], {
      facts: ["Date", "Changed by", "What changed"],
      folded: [],
    });
    expect(within(history[0]).getByText("Super Admin")).toBeTruthy();
    expect(
      within(history[0]).getByText("Minimum withdrawal · Thailand"),
    ).toBeTruthy();
    expect(within(history[0]).getByText("100.00 THB → 50.00 THB")).toBeTruthy();
  });

  it("the withdrawal editor keeps every field and the Action menu on a card, and numbers each new row", async () => {
    renderPage();
    await settle();
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit withdrawal fee" }),
    );
    const add = screen.getByRole("button", { name: "Add a country" });
    await userEvent.click(add);
    await userEvent.click(add);
    const cards = expectCards("Countries", "Thailand");
    const names = cards.map(
      (card) => within(card).getByRole("heading").textContent,
    );
    expect(names.slice(-2)).toEqual(["New row 1", "New row 2"]);
    const fresh = cards[cards.length - 2];
    // The new row's country select is a fact, not hidden under More details.
    expectCardParts(fresh, {
      facts: ["Country", "Currency", "Withdrawal fee", "Minimum withdrawal"],
      folded: [],
      action: "Remove new row 1",
    });
    expectShown(
      within(fresh).getByRole("combobox", { name: "Country for new row 1" }),
    );
    expect(
      within(cards[cards.length - 1]).getByRole("combobox", {
        name: "Country for new row 2",
      }),
    ).toBeTruthy();
    expectCardParts(cards[0], {
      facts: ["Country", "Currency", "Withdrawal fee", "Minimum withdrawal"],
      folded: [],
      action: "Action for Thailand",
    });
    expect(
      within(cards[0]).getByRole("textbox", {
        name: "Minimum withdrawal for Thailand",
      }),
    ).toBeTruthy();
  });

  it("given a new row picks a country already listed > then the two cards still have different names", async () => {
    renderPage();
    await settle();
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit withdrawal fee" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Add a country" }),
    );
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Country for new row 1" }),
      "TH",
    );
    const cards = expectCards("Countries", "Thailand, saved");
    expect(
      within(cards[cards.length - 1]).getByRole("heading").textContent,
    ).toBe("Thailand, new row 1");
    // Each field names one control: the new row's labels add "new row 1",
    // and the saved row keeps its own.
    for (const field of [
      "Currency for Thailand",
      "Withdrawal fee for Thailand",
      "Minimum withdrawal for Thailand",
    ]) {
      expect(screen.getAllByLabelText(field)).toHaveLength(1);
      expect(within(cards[0]).getByLabelText(field)).toBeTruthy();
      expect(
        within(cards[cards.length - 1]).getByLabelText(`${field}, new row 1`),
      ).toBeTruthy();
    }
  });

  it("after Add a country, crossing 768px keeps focus on the field that had it, not the new row's country", async () => {
    renderPage();
    await settle();
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit withdrawal fee" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Add a country" }),
    );
    // Add a country still puts focus on the new row's country once.
    expect(document.activeElement).toBe(
      screen.getByRole("combobox", { name: "Country for new row 1" }),
    );
    const minimum = screen.getByRole("textbox", {
      name: "Minimum withdrawal for Thailand",
    });
    minimum.focus();
    setViewportWidth(1024);
    expect(screen.getByRole("table", { name: "Countries" })).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Minimum withdrawal for Thailand" }),
    );
    setViewportWidth(390);
    expect(screen.getByRole("list", { name: "Countries" })).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Minimum withdrawal for Thailand" }),
    );
  });
});
