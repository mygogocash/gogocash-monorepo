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
let role = "approver";
let writesEnabled = true;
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
  type CashbackRequest,
  describeCashbackDecision,
  listCashbackRequests,
  resolveCashbackRequest,
} from "@admin/api/cashbackRequestApi";
import * as moneyPathScreens from "@admin/money-path/screens";
import { WithdrawDetailScreen } from "@admin/screens/WithdrawDetailScreen";
import { SCREEN_REGISTRY } from "@admin/migration/screenRegistry";

const client = { request } as never;
const REQ: CashbackRequest = {
  conversion_id: 4021,
  amount: 1240,
  currency: "THB",
  status: "pending",
  offer_name: "Starbucks",
};

beforeEach(() => request.mockReset());

describe("listCashbackRequests", () => {
  it("POSTs to the admin cashback route — a POST used as a read", async () => {
    request.mockResolvedValueOnce({ data: [REQ] });
    await listCashbackRequests(client, "u 1/x");

    const [url, init] = request.mock.calls[0];
    // Not a mistake tidied here: the web admin calls it the same way, and
    // changing it is an API decision.
    expect(url).toBe("/withdraw/check-my-cashback-admin/u%201%2Fx");
    expect(init.method).toBe("POST");
  });

  it("accepts a bare array as well as a { data } envelope", async () => {
    request.mockResolvedValueOnce([REQ]);
    await expect(listCashbackRequests(client, "u1")).resolves.toHaveLength(1);
  });

  it("returns empty rather than throwing on an unexpected shape", async () => {
    request.mockResolvedValueOnce({ nope: true });
    await expect(listCashbackRequests(client, "u1")).resolves.toEqual([]);
  });
});

describe("resolveCashbackRequest", () => {
  it("posts the action against the numeric conversion id", async () => {
    request.mockResolvedValueOnce({});
    await resolveCashbackRequest(client, 4021, "approve");

    const [url, init] = request.mock.calls[0];
    expect(url).toBe("/admin/wallets/cashback-request/4021");
    expect(JSON.parse(init.body)).toEqual({ action: "approve" });
  });

  it("omits an empty reason entirely", async () => {
    request.mockResolvedValueOnce({});
    await resolveCashbackRequest(client, 4021, "reject", "   ");
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({
      action: "reject",
    });
  });
});

describe("describeCashbackDecision", () => {
  it("names the amount and the recipient, and says money moves", () => {
    const { effect, consequences } = describeCashbackDecision(
      "approve",
      REQ,
      "ops@example.co",
    );
    // The operator checks this string, not the row they tapped.
    expect(effect).toBe("Approve 1240 THB cashback for ops@example.co");
    expect(consequences).toContain(
      "Credits their wallet immediately. They can withdraw it.",
    );
  });

  it("does not invent an amount when one is missing", () => {
    const { effect } = describeCashbackDecision(
      "approve",
      { conversion_id: 1 },
      "ops@example.co",
    );
    // "Approve 0 THB" would be a claim about money that nobody made.
    expect(effect).toContain("an unstated amount");
  });

  it("says rejection does NOT credit", () => {
    const { consequences } = describeCashbackDecision("reject", REQ, "u");
    expect(consequences).toEqual(["They are not credited."]);
  });
});

describe("WithdrawDetailScreen", () => {
  it("stays on web fallback until its native write capability is approved", () => {
    expect(
      SCREEN_REGISTRY.find((e) => e.route === "/withdraw/[id]")?.status,
    ).toBe("blocked");
  });

  it("is still NOT in the read-only money-path module", () => {
    // That module's export surface is test-pinned as reads only. A write screen
    // joining it would silently void that guarantee.
    expect(moneyPathScreens).not.toHaveProperty("WithdrawDetailScreen");
  });

  it("does not credit on a single tap", async () => {
    request.mockResolvedValueOnce({ data: [REQ] });
    render(<WithdrawDetailScreen userId="u1" userLabel="ops@example.co" />);
    await waitFor(() => expect(screen.getByText("1,240 THB")).toBeTruthy());

    request.mockClear();
    fireEvent.click(
      screen.getByRole("button", { name: "Approve request 4021" }),
    );

    await waitFor(() =>
      expect(screen.getByText(/Approve 1240 THB cashback/)).toBeTruthy(),
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("credits only after the confirmation is approved", async () => {
    request.mockResolvedValueOnce({ data: [REQ] });
    render(<WithdrawDetailScreen userId="u1" userLabel="ops@example.co" />);
    await waitFor(() => expect(screen.getByText("1,240 THB")).toBeTruthy());

    fireEvent.click(
      screen.getByRole("button", { name: "Approve request 4021" }),
    );
    // The SHEET's confirm button, not the row's. Both read "Approve"; only the
    // row carries a request id in its accessible name, so an exact name match
    // on "Approve" reaches the sheet.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy(),
    );

    request.mockClear();
    request.mockResolvedValue({ data: [] });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    await waitFor(() =>
      expect(
        request.mock.calls.some(([url]) =>
          String(url).includes("/admin/wallets/cashback-request/4021"),
        ),
      ).toBe(true),
    );
  });

  it("offers NO bulk action", async () => {
    request.mockResolvedValueOnce({
      data: [REQ, { ...REQ, conversion_id: 4022 }],
    });
    render(<WithdrawDetailScreen userId="u1" />);
    await waitFor(() => expect(screen.getAllByText("Approve")).toHaveLength(2));

    // "Approve all" on a wallet credit is one tap nobody can reason about
    // afterwards. Two rows must mean two decisions, each with its own id.
    const names = screen
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label"));
    expect(names).toContain("Approve request 4021");
    expect(names).toContain("Approve request 4022");
    expect(
      screen.getAllByRole("button").map((b) => b.textContent),
    ).not.toContain("Approve all");
  });

  it("hides approval from a role that cannot use it", async () => {
    role = "support";
    request.mockResolvedValueOnce({ data: [REQ] });
    render(<WithdrawDetailScreen userId="u1" />);
    await waitFor(() =>
      expect(screen.getByText(/cannot resolve cashback/)).toBeTruthy(),
    );
    // Approving credits a wallet; support is below approver on the server too.
    expect(screen.queryByText("Approve")).toBeNull();
    role = "approver";
  });
});
