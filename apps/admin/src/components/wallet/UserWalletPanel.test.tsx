// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { walletAdjustmentEffectHash } from "@/lib/walletAdjustmentCommandStorage";

const adminModulesApi = vi.hoisted(() => ({
  getWalletDetail: vi.fn(),
  getWalletFreezeLog: vi.fn(),
  postWalletAdjust: vi.fn(),
  putWalletFreeze: vi.fn(),
  putWalletUnfreeze: vi.fn(),
}));

const toast = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
}));

vi.mock("@/lib/api/adminModulesApi", () => adminModulesApi);
vi.mock("react-hot-toast", () => ({ default: toast }));

import UserWalletPanel from "./UserWalletPanel";

function renderPanel() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <UserWalletPanel userId="user-1" />
    </QueryClientProvider>,
  );
}

async function fillReward() {
  const user = userEvent.setup();
  await screen.findByText("Add extra cashback");
  await user.type(screen.getByPlaceholderText("Amount"), "25");
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Type (required)" }),
    "prize",
  );
  await user.type(
    screen.getByPlaceholderText("Reason (required)"),
    "Quest winner",
  );
  return user;
}

describe("UserWalletPanel durable adjustment commands", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    adminModulesApi.getWalletDetail.mockResolvedValue({
      wallet: {
        userId: "user-1",
        userName: "Customer",
        email: "customer@example.com",
        ggcBalance: 0,
        cashbackBalance: 100,
        pointsBalance: 0,
        status: "active",
        lastActivity: "2026-07-18T00:00:00.000Z",
      },
      recentTransactions: [],
    });
    adminModulesApi.getWalletFreezeLog.mockResolvedValue({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("a compensation names its order: partner, shop offer ID and order number, and the reference stays optional (#3114)", async () => {
    adminModulesApi.postWalletAdjust.mockImplementation(
      async (
        _userId: string,
        effect: Parameters<typeof walletAdjustmentEffectHash>[0],
        key: string,
      ) => ({
        _id: "adjustment-9",
        idempotency_key: key,
        idempotency_effect_hash: await walletAdjustmentEffectHash(effect),
      }),
    );
    renderPanel();
    const user = userEvent.setup();
    await screen.findByText("Add extra cashback");
    await user.type(screen.getByPlaceholderText("Amount"), "50");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Type (required)" }),
      "compensation",
    );
    await user.type(
      screen.getByPlaceholderText("Reason (required)"),
      "Order not tracked",
    );
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();

    await user.selectOptions(
      screen.getByLabelText("Partner (required)"),
      "involve",
    );
    await user.type(
      screen.getByPlaceholderText("Shop: partner offer ID (required)"),
      "4648",
    );
    expect(save).toBeDisabled();
    await user.type(
      screen.getByPlaceholderText("Order number (required)"),
      "LZ2410ABC123",
    );
    expect(save).toBeEnabled();
    await user.click(save);

    await waitFor(() =>
      expect(adminModulesApi.postWalletAdjust).toHaveBeenCalledTimes(1),
    );
    expect(adminModulesApi.postWalletAdjust.mock.calls[0]?.[1]).toEqual({
      amount: 50,
      currency: "THB",
      reason: "Order not tracked",
      type: "credit",
      reward_kind: "compensation",
      order_partner: "involve",
      order_shop_offer_id: 4648,
      order_number: "LZ2410ABC123",
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it("folds a typed order number to NFKC and trims it before it is sent (#3114)", async () => {
    adminModulesApi.postWalletAdjust.mockImplementation(
      async (
        _userId: string,
        effect: Parameters<typeof walletAdjustmentEffectHash>[0],
        key: string,
      ) => ({
        _id: "adjustment-10",
        idempotency_key: key,
        idempotency_effect_hash: await walletAdjustmentEffectHash(effect),
      }),
    );
    renderPanel();
    const user = userEvent.setup();
    await screen.findByText("Add extra cashback");
    await user.type(screen.getByPlaceholderText("Amount"), "50");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Type (required)" }),
      "compensation",
    );
    await user.type(
      screen.getByPlaceholderText("Reason (required)"),
      "Order not tracked",
    );
    await user.selectOptions(
      screen.getByLabelText("Partner (required)"),
      "involve",
    );
    await user.type(
      screen.getByPlaceholderText("Shop: partner offer ID (required)"),
      "4648",
    );
    await user.type(
      screen.getByPlaceholderText("Order number (required)"),
      "\u3000lz\uff12\uff14\uff11\uff10abc\uff11\uff12\uff13 ",
    );
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(adminModulesApi.postWalletAdjust).toHaveBeenCalledTimes(1),
    );
    expect(adminModulesApi.postWalletAdjust.mock.calls[0]?.[1]).toMatchObject({
      reward_kind: "compensation",
      order_partner: "involve",
      order_shop_offer_id: 4648,
      order_number: "lz2410abc123",
    });
  });

  it("a prize renders no Partner select and no order fields (#3114)", async () => {
    renderPanel();
    const user = userEvent.setup();
    await screen.findByText("Add extra cashback");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Type (required)" }),
      "prize",
    );
    expect(screen.queryByLabelText("Partner (required)")).toBeNull();
    expect(screen.queryByPlaceholderText("Order number (required)")).toBeNull();
  });

  it("refuses more than 2 decimals for a credit (#3483)", async () => {
    renderPanel();
    const user = await fillReward();
    const amount = screen.getByPlaceholderText("Amount");
    await user.clear(amount);
    await user.type(amount, "10.005");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("blocks Save on a freeze change until a 5-500 character reason is typed, then sends it (#3479)", async () => {
    adminModulesApi.putWalletFreeze.mockResolvedValue({ wallet_frozen: true });
    renderPanel();
    const user = userEvent.setup();
    await screen.findByText("Add extra cashback");

    await user.click(screen.getByRole("switch", { name: "Freeze wallet" }));
    const reason = screen.getByLabelText("Reason for freezing (required)");
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();

    await user.type(reason, "  abcd  ");
    expect(save).toBeDisabled();

    await user.clear(reason);
    await user.type(reason, "  Chargeback dispute  ");
    expect(save).toBeEnabled();
    await user.click(save);

    await waitFor(() =>
      expect(adminModulesApi.putWalletFreeze).toHaveBeenCalledTimes(1),
    );
    expect(adminModulesApi.putWalletFreeze.mock.calls[0]?.[0]).toEqual({
      userId: "user-1",
      reason: "Chargeback dispute",
    });
    expect(adminModulesApi.putWalletUnfreeze).not.toHaveBeenCalled();
  });

  it("asks for an unfreeze reason when a frozen wallet is switched back on (#3479)", async () => {
    adminModulesApi.getWalletDetail.mockResolvedValue({
      wallet: {
        userId: "user-1",
        userName: "Customer",
        email: "customer@example.com",
        ggcBalance: 0,
        cashbackBalance: 100,
        pointsBalance: 0,
        status: "frozen",
        lastActivity: "2026-07-18T00:00:00.000Z",
      },
      recentTransactions: [],
    });
    adminModulesApi.putWalletUnfreeze.mockResolvedValue({
      wallet_frozen: false,
    });
    renderPanel();
    const user = userEvent.setup();
    await screen.findByText("Add extra cashback");

    await user.click(screen.getByRole("switch", { name: "Freeze wallet" }));
    await user.type(
      screen.getByLabelText("Reason for unfreezing (required)"),
      "Identity confirmed",
    );
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(adminModulesApi.putWalletUnfreeze).toHaveBeenCalledTimes(1),
    );
    expect(adminModulesApi.putWalletUnfreeze.mock.calls[0]?.[0]).toEqual({
      userId: "user-1",
      reason: "Identity confirmed",
    });
  });

  it("reuses the durable key after a lost response and panel remount", async () => {
    adminModulesApi.postWalletAdjust
      .mockRejectedValueOnce(new Error("response lost"))
      .mockImplementationOnce(
        async (
          _userId: string,
          effect: {
            type: "credit";
            amount: number;
            currency: "THB";
            reason: string;
            reward_kind?: "prize" | "giveaway" | "compensation";
            reference?: string;
          },
          key: string,
        ) => ({
          _id: "adjustment-1",
          idempotency_key: key,
          idempotency_effect_hash: await walletAdjustmentEffectHash(effect),
        }),
      );

    const firstPanel = renderPanel();
    let user = await fillReward();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    const firstKey = adminModulesApi.postWalletAdjust.mock.calls[0]?.[2];
    expect(firstKey).toEqual(expect.any(String));
    expect(localStorage.length).toBe(1);

    firstPanel.unmount();
    renderPanel();
    user = await fillReward();
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(adminModulesApi.postWalletAdjust).toHaveBeenCalledTimes(2),
    );
    expect(adminModulesApi.postWalletAdjust.mock.calls[1]?.[2]).toBe(firstKey);
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(localStorage.length).toBe(0);
  });

  it("locks all wallet controls while an adjustment is in flight", async () => {
    let resolveRequest!: (response: unknown) => void;
    adminModulesApi.postWalletAdjust.mockReturnValue(
      new Promise((resolve) => {
        resolveRequest = resolve;
      }),
    );

    renderPanel();
    const user = await fillReward();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(adminModulesApi.postWalletAdjust).toHaveBeenCalledTimes(1),
    );

    expect(screen.getByPlaceholderText("Amount")).toBeDisabled();
    expect(screen.getByRole("combobox")).toBeDisabled();
    expect(
      screen.getByRole("switch", { name: "Freeze wallet" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

    const [, effect, key] = adminModulesApi.postWalletAdjust.mock.calls[0]!;
    resolveRequest({
      _id: "adjustment-1",
      idempotency_key: key,
      idempotency_effect_hash: await walletAdjustmentEffectHash(effect),
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });
});
