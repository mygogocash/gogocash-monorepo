// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  InvalidFeeError,
  assertFeeValue,
  describeFeeChange,
  fetchFeeRate,
  updateFeeField,
} from "@admin/api/feeRateApi";
import { FeeRateScreen } from "@admin/screens/FeeRateScreen";
import { SCREEN_REGISTRY } from "@admin/migration/screenRegistry";

const client = { request } as never;
const RATE = {
  _id: "f1",
  minimum_withdraw_thb: 100,
  minimum_withdraw_usd: 3,
  fee_withdraw_thb: 20,
  fee_withdraw_usd: 1,
};

beforeEach(() => request.mockReset());

describe("the ported field set", () => {
  it("is exactly the four withdrawal numbers", () => {
    // Per-region overrides and the global cap mode stay on the web admin: a cap
    // mode's effect is not visible from the four numbers beside it, and a
    // partial PATCH dropping regions would silently reset multi-country config.
    expect([...FEE_FIELDS_PORTED]).toEqual([
      "minimum_withdraw_thb",
      "minimum_withdraw_usd",
      "fee_withdraw_thb",
      "fee_withdraw_usd",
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
});
