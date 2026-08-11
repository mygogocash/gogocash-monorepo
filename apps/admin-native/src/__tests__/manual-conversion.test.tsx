// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from "@testing-library/react";
// Themed components need a provider: useThemedStyles throws without one so
// that unstyled UI fails loudly rather than silently.
import { renderWithTheme as render } from "@admin/test-support/renderWithTheme";
import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.fn();
let clientGate: Promise<void> | null = null;
vi.mock("@admin/api/sharedClient", () => ({
  getSharedAdminApiClient: async () => {
    if (clientGate) await clientGate;
    return { request };
  },
}));
let writesEnabled = true;
let role = "superadmin";
vi.mock("@admin/auth/AdminSessionProvider", () => ({
  useSharedAdminSession: () => ({
    state: {
      status: "signed-in",
      identity: { _id: "a1", role, writesEnabled },
    },
    signIn: vi.fn(),
    signOut: vi.fn(),
  }),
}));

import {
  InvalidConversionError,
  assertConversionRecordable,
  describeManualConversion,
  recordManualConversion,
} from "@admin/api/manualConversionApi";
import { ManualConversionScreen } from "@admin/screens/ManualConversionScreen";
import { SCREEN_REGISTRY } from "@admin/migration/screenRegistry";

const client = { request } as never;
const VALID = {
  offerId: 1001,
  userId: "507f1f77bcf86cd799439011",
  saleAmount: 500,
  payout: 25,
  currency: "thb",
  orderId: " order-9 ",
};

beforeEach(() => {
  request.mockReset();
  clientGate = null;
});

describe("assertConversionRecordable", () => {
  it("REQUIRES the order id — it is the double-credit guard", () => {
    // Without it, a later postback for the same order creates a second row
    // with a different conversion_id and the member is paid twice.
    expect(() =>
      assertConversionRecordable({ ...VALID, orderId: "  " }),
    ).toThrow(/order id/i);
  });

  it("requires a 24-character member id", () => {
    // A wrong id credits the wrong member, so the shape error names itself
    // rather than arriving as a server 400.
    expect(() =>
      assertConversionRecordable({ ...VALID, userId: "u1" }),
    ).toThrow(InvalidConversionError);
  });

  it("rejects NaN and negative money", () => {
    for (const patch of [
      { saleAmount: Number.NaN },
      { payout: Number.NaN },
      { payout: -1 },
    ]) {
      expect(() => assertConversionRecordable({ ...VALID, ...patch })).toThrow(
        InvalidConversionError,
      );
    }
  });
});

describe("recordManualConversion", () => {
  it("POSTs the mock's field names to the REAL endpoint", async () => {
    request.mockResolvedValueOnce({ conversion_status: "pending" });
    await recordManualConversion(client, VALID);

    const [url, init] = request.mock.calls[0];
    expect(url).toBe("/admin/add-conversion");
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({
      offer_id: 1001,
      user: "507f1f77bcf86cd799439011",
      order_id: "order-9",
      currency: "THB",
    });
  });

  it("sends NO conversion_status — the server forces pending", async () => {
    request.mockResolvedValueOnce({ conversion_status: "pending" });
    await recordManualConversion(client, VALID);
    // An approved row is immediately withdrawable; the client cannot ask.
    expect(JSON.parse(request.mock.calls[0][1].body)).not.toHaveProperty(
      "conversion_status",
    );
  });

  it("sends NO conversion_id — identity is server-generated", async () => {
    request.mockResolvedValueOnce({ conversion_status: "pending" });
    await recordManualConversion(client, VALID);
    // A client-supplied id could collide with a real Involve conversion.
    expect(JSON.parse(request.mock.calls[0][1].body)).not.toHaveProperty(
      "conversion_id",
    );
  });

  it("omits an empty remark rather than sending an empty string", async () => {
    request.mockResolvedValueOnce({});
    await recordManualConversion(client, { ...VALID, remark: "   " });
    expect(JSON.parse(request.mock.calls[0][1].body)).not.toHaveProperty(
      "remark",
    );
  });

  it("sends nothing at all when the input is invalid", async () => {
    await expect(
      recordManualConversion(client, { ...VALID, orderId: "" }),
    ).rejects.toThrow(InvalidConversionError);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("describeManualConversion", () => {
  it("says it is PENDING and not yet withdrawable", () => {
    const { effect, consequences } = describeManualConversion(VALID);
    expect(effect).toContain("25 THB");
    expect(effect).toContain("order-9");
    expect(consequences.join(" ")).toMatch(/not withdrawable/i);
    expect(consequences.join(" ")).toMatch(/no approval action/i);
    expect(consequences.join(" ")).toMatch(/duplicate is refused/i);
  });
});

describe("ManualConversionScreen", () => {
  const press = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  it("is ported and no longer blocked", () => {
    const entry = SCREEN_REGISTRY.find((e) => e.route === "/conversion/add");
    expect(entry?.status).toBe("ported");
    expect(entry?.blockedReason).toBeUndefined();
  });

  function fill() {
    type("Offer id", "1001");
    type("Member id", "507f1f77bcf86cd799439011");
    type("Order id", "order-9");
    type("Sale amount", "500");
    type("Payout", "25");
  }

  it("confirms with payout, member and order before sending", async () => {
    render(<ManualConversionScreen />);
    fill();
    press("Review conversion");

    await waitFor(() =>
      expect(screen.getByText(/Record a 25 THB conversion/)).toBeTruthy(),
    );
    expect(screen.getByText("Moves money")).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  });

  it("shows the server's status, not an assumed one", async () => {
    render(<ManualConversionScreen />);
    fill();
    press("Review conversion");
    await waitFor(() => expect(screen.getByText("Approve")).toBeTruthy());

    request.mockResolvedValueOnce({
      conversion_status: "pending",
      offer_name: "Starbucks TH",
    });
    press("Approve");

    await waitFor(() =>
      expect(screen.getByText("Recorded: pending · Starbucks TH")).toBeTruthy(),
    );
  });

  it("hides recording from a role that cannot use it", async () => {
    role = "approver";
    render(<ManualConversionScreen />);
    await waitFor(() =>
      expect(screen.getByText(/cannot record conversions/)).toBeTruthy(),
    );
    role = "superadmin";
  });

  it("sends the conversion that was reviewed even if the form is restaged", async () => {
    let releaseClient!: () => void;
    clientGate = new Promise<void>((resolve) => {
      releaseClient = resolve;
    });
    render(<ManualConversionScreen />);
    fill();
    press("Review conversion");
    await waitFor(() => expect(screen.getByText("Approve")).toBeTruthy());

    request.mockResolvedValueOnce({
      conversion_status: "pending",
      offer_name: "Starbucks TH",
    });
    press("Approve");

    type("Member id", "507f1f77bcf86cd799439012");
    type("Order id", "different-order");
    type("Payout", "999");
    press("Review conversion");
    releaseClient();

    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({
      user: "507f1f77bcf86cd799439011",
      order_id: "order-9",
      payout: 25,
    });
  });
});
