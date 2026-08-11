// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from "@testing-library/react";
// Themed components need a provider: useThemedStyles throws without one so
// that unstyled UI fails loudly rather than silently.
import { renderWithTheme as render } from "@admin/test-support/renderWithTheme";
import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.fn();
vi.mock("@admin/api/sharedClient", () => ({
  getSharedAdminApiClient: async () => ({ request }),
}));
let writesEnabled = true;
vi.mock("@admin/auth/AdminSessionProvider", () => ({
  useSharedAdminSession: () => ({
    state: {
      status: "signed-in",
      identity: { _id: "a1", role: "superadmin", writesEnabled },
    },
    signIn: vi.fn(),
    signOut: vi.fn(),
  }),
}));

import {
  FEE_FIELDS_PORTED,
  GLOBAL_FEE_FIELDS,
  InvalidFeeError,
  assertFeeValue,
  describeCapModeChange,
  describeFeeChange,
  describeRegionsChange,
  fetchFeeRate,
  normalizeRegions,
  updateFeeField,
  updateGlobalCapMode,
  updateWithdrawRegions,
} from "@admin/api/feeRateApi";
import type { FeeRegion } from "@admin/api/feeRateApi";
import { FeeRateScreen } from "@admin/screens/FeeRateScreen";
import { SCREEN_REGISTRY } from "@admin/migration/screenRegistry";

const client = { request } as never;
const TH_REGION: FeeRegion = {
  id: "r1",
  countryCode: "TH",
  currency: "THB",
  feeWithdraw: 30,
  minimumWithdraw: 100,
  max_cap_mode: "percent",
  max_cap_percent: 5,
  max_cap_amount: 0,
  max_cap_currency: "THB",
};
const RATE = {
  _id: "f1",
  minimum_withdraw_thb: 100,
  minimum_withdraw_usd: 3,
  fee_withdraw_thb: 20,
  fee_withdraw_usd: 1,
  global_max_cap_mode: "percent" as const,
  withdraw_regions: [TH_REGION],
};

beforeEach(() => request.mockReset());

describe("the ported field set", () => {
  it("keeps the legacy four separate from the global policy fields", () => {
    // Full parity now: globals, cap mode and regions are all editable here.
    // The two lists stay separate because the legacy four are what the
    // original port shipped and other code refers to them by that name.
    expect([...FEE_FIELDS_PORTED]).toEqual([
      "minimum_withdraw_thb",
      "minimum_withdraw_usd",
      "fee_withdraw_thb",
      "fee_withdraw_usd",
    ]);
    expect([...GLOBAL_FEE_FIELDS]).toEqual([
      "system",
      "referral_bonus_percent",
      "global_withdraw_fee",
      "global_minimum_withdraw",
      "global_max_cap_percent",
      "global_max_cap_amount",
    ]);
  });
});

describe("assertFeeValue", () => {
  it("refuses NaN rather than letting the server decide it means zero", () => {
    expect(() => assertFeeValue(Number.NaN)).toThrow(InvalidFeeError);
  });

  it("refuses a negative fee — it would pay the customer to withdraw", () => {
    expect(() => assertFeeValue(-1)).toThrow(InvalidFeeError);
  });

  it("allows zero, which is a real fee-free configuration", () => {
    expect(() => assertFeeValue(0)).not.toThrow();
  });

  it("bounds percentage fields to 100, mirroring the API's buildFeeRateUpdate", () => {
    expect(() => assertFeeValue(150, "system")).toThrow(InvalidFeeError);
    expect(() => assertFeeValue(150, "referral_bonus_percent")).toThrow(
      InvalidFeeError,
    );
    expect(() => assertFeeValue(150, "global_max_cap_percent")).toThrow(
      InvalidFeeError,
    );
    // An amount is not a percentage.
    expect(() => assertFeeValue(150, "global_max_cap_amount")).not.toThrow();
  });
});

describe("normalizeRegions", () => {
  it("uppercases codes and defaults the cap currency to the region currency", () => {
    const [region] = normalizeRegions([
      { ...TH_REGION, countryCode: "th", currency: "thb", max_cap_currency: undefined },
    ]);
    expect(region.countryCode).toBe("TH");
    expect(region.currency).toBe("THB");
    expect(region.max_cap_currency).toBe("THB");
  });

  it("refuses a duplicate market before the request", () => {
    expect(() =>
      normalizeRegions([TH_REGION, { ...TH_REGION, id: "r2" }]),
    ).toThrow(/Duplicate fee region TH\|THB/);
  });

  it("refuses a malformed country code", () => {
    expect(() =>
      normalizeRegions([{ ...TH_REGION, countryCode: "THA" }]),
    ).toThrow(InvalidFeeError);
  });

  it("refuses NaN money values — an empty box must not save as zero", () => {
    expect(() =>
      normalizeRegions([{ ...TH_REGION, feeWithdraw: Number.NaN }]),
    ).toThrow(/zero or greater/);
  });
});

describe("updateWithdrawRegions / updateGlobalCapMode", () => {
  it("PATCHes ONLY withdraw_regions, normalized", async () => {
    request.mockResolvedValueOnce({});
    await updateWithdrawRegions(client, "f1", [
      { ...TH_REGION, countryCode: "th" },
    ]);
    const [url, init] = request.mock.calls[0];
    expect(url).toBe("/admin/update-fee-rate/f1");
    const body = JSON.parse(init.body);
    expect(Object.keys(body)).toEqual(["withdraw_regions"]);
    expect(body.withdraw_regions[0].countryCode).toBe("TH");
  });

  it("PATCHes ONLY the cap mode", async () => {
    request.mockResolvedValueOnce({});
    await updateGlobalCapMode(client, "f1", "fixed");
    const [, init] = request.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({ global_max_cap_mode: "fixed" });
  });
});

describe("describeRegionsChange", () => {
  it("counts removals BY MARKET and names them — a dropped row is a market reverting to defaults", () => {
    const { effect, consequences } = describeRegionsChange([TH_REGION], []);
    expect(effect).toBe(
      "Save 0 regional fee override(s) (1 removed, 0 added)",
    );
    expect(
      consequences.some((c) => c.includes("REMOVES 1 region(s): TH/THB")),
    ).toBe(true);
  });

  it("counts additions", () => {
    const { effect } = describeRegionsChange(
      [],
      [{ ...TH_REGION, countryCode: "US", currency: "USD" }],
    );
    expect(effect).toBe(
      "Save 1 regional fee override(s) (0 removed, 1 added)",
    );
  });
});

describe("describeCapModeChange", () => {
  it("states both modes and what changes for every market", () => {
    const { effect, consequences } = describeCapModeChange("percent", "fixed");
    expect(effect).toBe("Switch global max cap mode from percent to fixed");
    expect(consequences[0]).toMatch(/fixed amount/);
  });
});

describe("fetchFeeRate", () => {
  it("unwraps the ARRAY the endpoint returns for one rate row", async () => {
    request.mockResolvedValueOnce([RATE]);
    await expect(fetchFeeRate(client)).resolves.toMatchObject({ _id: "f1" });
    expect(request).toHaveBeenCalledWith("/admin/get-fee-rate");
  });

  it("returns null rather than a half-object when the shape is wrong", async () => {
    request.mockResolvedValueOnce([]);
    await expect(fetchFeeRate(client)).resolves.toBeNull();
  });
});

describe("updateFeeField", () => {
  it("PATCHes ONLY the changed field", async () => {
    request.mockResolvedValueOnce({});
    await updateFeeField(client, "f1", "fee_withdraw_thb", 25);

    const [url, init] = request.mock.calls[0];
    expect(url).toBe("/admin/update-fee-rate/f1");
    expect(init.method).toBe("PATCH");
    // Sending the whole object would let a stale read overwrite a change
    // another admin made between this screen's load and its save.
    expect(JSON.parse(init.body)).toEqual({ fee_withdraw_thb: 25 });
  });

  it("sends nothing for an invalid value", async () => {
    await expect(
      updateFeeField(client, "f1", "fee_withdraw_thb", -5),
    ).rejects.toThrow(InvalidFeeError);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("describeFeeChange", () => {
  it("states the OLD value — this is a change, not an entry", () => {
    const { effect } = describeFeeChange("fee_withdraw_thb", 20, 25);
    expect(effect).toBe("Change Withdrawal fee (THB) from 20 to 25");
  });

  it("says 'unset' rather than rendering undefined", () => {
    const { effect } = describeFeeChange("fee_withdraw_usd", undefined, 2);
    expect(effect).toContain("from unset to 2");
  });

  it("warns that it applies to everyone", () => {
    // The reason this screen's confirmation differs from every other money
    // screen: those move value for one user.
    const { consequences } = describeFeeChange("fee_withdraw_thb", 20, 25);
    expect(consequences).toContain(
      "Applies to every future withdrawal, for all users.",
    );
  });
});

describe("FeeRateScreen", () => {
  // By accessible NAME, not visible text: all four buttons read "Review
  // change", so matching on text presses whichever comes first.
  const reviewField = (label: string) =>
    fireEvent.click(screen.getByRole("button", { name: `Review ${label}` }));

  it("is ported", () => {
    expect(SCREEN_REGISTRY.find((e) => e.route === "/fee")?.status).toBe(
      "ported",
    );
  });

  it("shows the current value beside each input", async () => {
    request.mockResolvedValueOnce([RATE]);
    render(<FeeRateScreen />);
    // An operator editing a fee needs to see what it is now, not what they typed.
    await waitFor(() => expect(screen.getByText("Now: 20")).toBeTruthy());
    expect(screen.getByText("Now: 100")).toBeTruthy();
  });

  it("confirms with both values before sending", async () => {
    request.mockResolvedValueOnce([RATE]);
    render(<FeeRateScreen />);
    await waitFor(() => expect(screen.getByText("Now: 20")).toBeTruthy());

    fireEvent.change(screen.getByLabelText("Withdrawal fee (THB)"), {
      target: { value: "25" },
    });
    request.mockClear();
    reviewField("Withdrawal fee (THB)");

    await waitFor(() =>
      expect(
        screen.getByText("Change Withdrawal fee (THB) from 20 to 25"),
      ).toBeTruthy(),
    );
    expect(screen.getByText("Moves money")).toBeTruthy();
    expect(request.mock.calls.some(([, i]) => i?.method === "PATCH")).toBe(
      false,
    );
  });

  it("refuses a negative fee without opening the confirmation", async () => {
    request.mockResolvedValueOnce([RATE]);
    render(<FeeRateScreen />);
    await waitFor(() => expect(screen.getByText("Now: 20")).toBeTruthy());

    fireEvent.change(screen.getByLabelText("Withdrawal fee (THB)"), {
      target: { value: "-5" },
    });
    reviewField("Withdrawal fee (THB)");

    await waitFor(() =>
      expect(screen.getByText("A fee cannot be negative.")).toBeTruthy(),
    );
    expect(screen.queryByText("Moves money")).toBeNull();
  });

  it("renders the global policy fields and the current cap mode", async () => {
    request.mockResolvedValueOnce([RATE]);
    render(<FeeRateScreen />);
    await waitFor(() => expect(screen.getByText("Now: 20")).toBeTruthy());

    expect(screen.getByLabelText("Platform commission (%)")).toBeTruthy();
    expect(screen.getByLabelText("Global max cap (%)")).toBeTruthy();
    expect(screen.getByText("Now: percent")).toBeTruthy();
  });

  it("confirms a region removal with the deletion count BEFORE sending", async () => {
    request.mockResolvedValueOnce([RATE]);
    render(<FeeRateScreen />);
    await waitFor(() =>
      expect(screen.getByText(/Region 1 · TH\/THB/)).toBeTruthy(),
    );

    request.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Remove region 1" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Review regions change" }),
    );

    await waitFor(() =>
      expect(
        screen.getByText("Save 0 regional fee override(s) (1 removed, 0 added)"),
      ).toBeTruthy(),
    );
    expect(screen.getByText(/REMOVES 1 region\(s\): TH\/THB/)).toBeTruthy();
    // Confirmation only — nothing was sent yet.
    expect(request.mock.calls.some(([, i]) => i?.method === "PATCH")).toBe(
      false,
    );
  });

  it("refuses an invalid region before opening the confirmation", async () => {
    request.mockResolvedValueOnce([RATE]);
    render(<FeeRateScreen />);
    await waitFor(() =>
      expect(screen.getByText(/Region 1 · TH\/THB/)).toBeTruthy(),
    );

    fireEvent.change(screen.getByLabelText("Region 1 country code"), {
      target: { value: "THA" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Review regions change" }),
    );

    await waitFor(() =>
      expect(
        screen.getByText("Country code must use two letters."),
      ).toBeTruthy(),
    );
    expect(screen.queryByText("Moves money")).toBeNull();
  });
});
