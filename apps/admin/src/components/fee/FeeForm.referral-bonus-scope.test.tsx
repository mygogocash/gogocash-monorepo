// @vitest-environment happy-dom
/**
 * #5366 (founder decision, 3 Nov 2026): on the classic Fee Structure page the
 * referral bonus is head office's, like the referral offer card, whose rate
 * falls back to it. A region lead and a country admin see the field read
 * only, with the note the other global settings carry. A region lead still
 * saves the other fees, and the save sends the stored referral bonus back
 * unchanged, which the API accepts. Head office still changes it.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ResponseFee } from "@/types/api";

const api = vi.hoisted(() => ({
  getFee: vi.fn(),
  updateFee: vi.fn(),
}));

vi.mock("@/lib/api", () => ({ default: api, apiClient: api }));

const perms = vi.hoisted(() => ({
  global: true,
  // undefined: the hook result carries no head-office flag at all.
  globalSetting: true as boolean | undefined,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    canMutateGlobal: perms.global,
    ...(perms.globalSetting === undefined
      ? {}
      : { canChangeGlobalSetting: perms.globalSetting }),
  }),
}));

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("react-hot-toast", () => ({ default: toast }));

import FeeForm from "./FeeForm";

const LABEL = "Referral bonus % (of the friend's cashback)";
const NOTE =
  "The referral bonus is set by head office for every country, so it is read only here.";
const REFUSAL =
  "This setting applies to every country, so only head office can change it. Nothing was saved.";

function storedFee(): ResponseFee {
  return {
    _id: "fee-1",
    system: 30,
    createdAt: new Date("2026-01-01T12:00:00.000Z"),
    updatedAt: new Date("2026-10-02T12:00:00.000Z"),
    __v: 0,
    minimum_withdraw_thb: 50,
    minimum_withdraw_usd: 5,
    fee_withdraw_thb: 20,
    fee_withdraw_usd: 1,
    global_withdraw_fee: 20,
    global_minimum_withdraw: 50,
    global_withdraw_currency: "THB",
    global_max_cap_mode: "percent",
    global_max_cap_percent: 10,
    referral_bonus_percent: 15,
    withdraw_regions: [
      {
        id: "r-th",
        countryCode: "TH",
        currency: "THB",
        feeWithdraw: 20,
        minimumWithdraw: 50,
      },
      {
        id: "r-us",
        countryCode: "US",
        currency: "USD",
        feeWithdraw: 1,
        minimumWithdraw: 5,
      },
    ],
  };
}

/** Renders the page and returns the referral bonus box once the fee loaded. */
async function renderLoaded() {
  render(<FeeForm />);
  return (await screen.findByDisplayValue("15")) as HTMLInputElement;
}

/** The body of the one fee save the page sent. */
async function savedBody() {
  await waitFor(() => expect(api.updateFee).toHaveBeenCalledTimes(1));
  return api.updateFee.mock.calls[0][0] as Record<string, unknown>;
}

beforeEach(() => {
  perms.global = true;
  perms.globalSetting = true;
  api.getFee.mockResolvedValue([storedFee()]);
  api.updateFee.mockResolvedValue(storedFee());
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("FeeForm: the referral bonus is head office only (#5366)", () => {
  it("given head office > then the referral bonus is editable, has no note, and a change is saved", async () => {
    const user = userEvent.setup();
    const bonus = await renderLoaded();

    expect(bonus.disabled).toBe(false);
    expect(screen.queryByText(NOTE)).toBeNull();

    await user.clear(bonus);
    await user.type(bonus, "12");
    await user.click(
      screen.getByRole("button", { name: "Save cashback fees" }),
    );

    expect(await savedBody()).toMatchObject({
      id: "fee-1",
      system: 30,
      referral_bonus_percent: 12,
    });
  });

  it("given a region lead > then the referral bonus is read only with the note, and another fee still saves with the stored bonus sent back", async () => {
    perms.globalSetting = false;
    const user = userEvent.setup();
    const bonus = await renderLoaded();

    expect(bonus.disabled).toBe(true);
    expect(screen.getByText(NOTE)).toBeTruthy();
    // The read-only box is announced by its label.
    expect(screen.getByLabelText(LABEL)).toBe(bonus);

    const cashbackFee = screen.getByDisplayValue("30");
    await user.clear(cashbackFee);
    await user.type(cashbackFee, "28");
    await user.click(
      screen.getByRole("button", { name: "Save cashback fees" }),
    );

    expect(await savedBody()).toMatchObject({
      id: "fee-1",
      system: 28,
      referral_bonus_percent: 15,
    });
  });

  // A region lead whose page is stale (head office moved the bonus since it
  // loaded) sends the old number back, and the API refuses the whole save.
  it("given the server refuses a region lead's save > then the page shows the server's words", async () => {
    perms.globalSetting = false;
    api.updateFee.mockRejectedValueOnce(
      Object.assign(new Error(REFUSAL), {
        status: 403,
        code: "GLOBAL_SETTING_COUNTRY_SCOPED",
      }),
    );
    const user = userEvent.setup();
    await renderLoaded();

    const cashbackFee = screen.getByDisplayValue("30");
    await user.clear(cashbackFee);
    await user.type(cashbackFee, "28");
    await user.click(
      screen.getByRole("button", { name: "Save cashback fees" }),
    );

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(REFUSAL));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("given a country admin > then the referral bonus is read only with the note, and the page offers no save", async () => {
    perms.global = false;
    perms.globalSetting = false;
    const bonus = await renderLoaded();

    expect(bonus.disabled).toBe(true);
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
  });

  // Review round 2, L3: no head-office flag must read as "not head office".
  it("given the head-office flag is missing > then the referral bonus stays read only with the note", async () => {
    perms.globalSetting = undefined;
    const bonus = await renderLoaded();

    expect(bonus.disabled).toBe(true);
    expect(screen.getByText(NOTE)).toBeTruthy();
  });
});
