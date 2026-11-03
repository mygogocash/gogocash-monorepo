// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import RewardsPage from "./RewardsPage";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

const mocks = vi.hoisted(() => ({
  createConversionReward: vi.fn(),
  getRewardHistory: vi.fn(),
  getRewardGivers: vi.fn(),
}));

const session = vi.hoisted(() => ({
  status: "authenticated" as "authenticated" | "unauthenticated" | "loading",
  id: "admin-1",
  name: "admin.ad" as string | null,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: session.status,
    data:
      session.status === "authenticated"
        ? { user: { id: session.id, name: session.name } }
        : null,
  }),
}));

vi.mock("@/lib/api", () => ({
  default: { createConversionReward: mocks.createConversionReward },
}));

vi.mock("@/lib/api/adminModulesApi", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/adminModulesApi")>();
  return {
    ...actual,
    getRewardHistory: mocks.getRewardHistory,
    getRewardGivers: mocks.getRewardGivers,
  };
});

const MEMBER_ID = "507f1f77bcf86cd799439011";

function authoritativeResponse(
  idempotencyKey: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: "507f1f77bcf86cd799439012",
    provider_conversion_id: `provider:${idempotencyKey}`,
    conversion_status: "approved",
    reward_idempotency_key: idempotencyKey,
    reward_idempotency_actor_id: "admin-1",
    quest_synthetic_reward: true,
    payout: 75,
    currency: "THB",
    adv_sub1: "Manual quest grant",
    adv_sub2: "Manual quest grant",
    user_id: MEMBER_ID,
    ...overrides,
  };
}

function resolveAuthoritatively(overrides: Record<string, unknown> = {}) {
  return async (_payload: unknown, idempotencyKey: string) =>
    authoritativeResponse(idempotencyKey, overrides);
}

async function fillReward(amount = "75") {
  const user = userEvent.setup();
  await user.type(
    screen.getByRole("textbox", { name: "Reward name" }),
    "Manual quest grant",
  );
  await user.type(screen.getByRole("textbox", { name: "Amount" }), amount);
  await user.type(
    screen.getByRole("textbox", { name: "Member ID" }),
    MEMBER_ID,
  );
  await user.click(
    screen.getByRole("checkbox", { name: /I checked this member/i }),
  );
  return user;
}

function receipts() {
  return screen.getByRole("table", { name: "This browser's receipts" });
}

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <RewardsPage />
    </QueryClientProvider>,
  );
}

describe("RewardsPage", () => {
  beforeEach(() => {
    session.status = "authenticated";
    session.id = "admin-1";
    session.name = "admin.ad";
    mocks.createConversionReward.mockReset();
    mocks.getRewardHistory.mockResolvedValue({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    });
    mocks.getRewardGivers.mockResolvedValue([]);
    window.localStorage.clear();
    Object.defineProperty(window.navigator, "locks", {
      configurable: true,
      value: {
        request: vi.fn(
          async (
            _name: string,
            _options: LockOptions,
            task: () => Promise<unknown>,
          ) => task(),
        ),
      },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("shows the one grant main can pay, and leaves multi-give sections out", async () => {
    renderPage();

    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Rewards and compensation",
      }),
    ).toBeTruthy();
    expect(screen.getByText(/approved conversion immediately/i)).toBeTruthy();
    expect(screen.getByText(/wallet now/i)).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Given by" })).toHaveValue(
      "admin.ad (you)",
    );
    expect(screen.getByText("No receipts in this browser yet.")).toBeTruthy();
    expect(screen.queryByText("Sample data")).toBeNull();
    expect(screen.queryByText("Ready to give")).toBeNull();
    expect(
      await screen.findByRole("heading", { name: "Given rewards" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("search", { name: "Search given rewards" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Review reward" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear list" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Give \d+ rewards/ }),
    ).toBeNull();
    expect(screen.queryByLabelText("Paid time")).toBeNull();
    expect(screen.queryByLabelText("Reference (optional)")).toBeNull();
    expect(screen.queryByText("Scheduled")).toBeNull();
  });

  it("keeps Give reward off until the member ID is 24 characters", async () => {
    renderPage();
    const user = userEvent.setup();
    await user.type(
      screen.getByRole("textbox", { name: "Reward name" }),
      "Manual quest grant",
    );
    await user.type(screen.getByRole("textbox", { name: "Amount" }), "75");
    await user.type(
      screen.getByRole("textbox", { name: "Member ID" }),
      "member@example.com",
    );
    await user.click(
      screen.getByRole("checkbox", { name: /I checked this member/i }),
    );

    expect(screen.getByRole("button", { name: "Give reward" })).toBeDisabled();
    expect(screen.getByText(/24-character member ID/i)).toBeTruthy();
    expect(mocks.createConversionReward).not.toHaveBeenCalled();
  });

  it("rejects a third decimal before calling the route", async () => {
    renderPage();
    const user = userEvent.setup();
    await user.type(
      screen.getByRole("textbox", { name: "Reward name" }),
      "Manual quest grant",
    );
    await user.type(screen.getByRole("textbox", { name: "Amount" }), "75.555");
    await user.type(
      screen.getByRole("textbox", { name: "Member ID" }),
      MEMBER_ID,
    );
    await user.click(
      screen.getByRole("checkbox", { name: /I checked this member/i }),
    );

    expect(screen.getByRole("button", { name: "Give reward" })).toBeDisabled();
    expect(screen.getByText(/up to 2 decimals/i)).toBeTruthy();
    expect(mocks.createConversionReward).not.toHaveBeenCalled();
  });

  it("gives one reward, lists the browser receipt, and does not send a confirmed intent again", async () => {
    mocks.createConversionReward
      .mockRejectedValueOnce(new Error("network response lost"))
      .mockImplementationOnce(resolveAuthoritatively())
      .mockImplementationOnce(
        resolveAuthoritatively({
          _id: "507f1f77bcf86cd799439013",
          payout: 76,
        }),
      );
    renderPage();
    const user = await fillReward();

    await user.click(screen.getByRole("button", { name: "Give reward" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /network response lost/i,
    );
    expect(within(receipts()).getByText("Unknown")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Give reward" }));
    await screen.findByText(/reward granted as an approved conversion/i);
    expect(within(receipts()).getAllByText("75.00 THB")).toHaveLength(2);
    expect(within(receipts()).getByText("Given")).toBeTruthy();
    expect(within(receipts()).getAllByText(MEMBER_ID).length).toBeGreaterThan(
      0,
    );
    expect(
      within(receipts()).getAllByText(/\d{2}\/\d{2}\/\d{4}/).length,
    ).toBeGreaterThan(0);

    const firstKey = mocks.createConversionReward.mock.calls[0][1] as string;
    expect(mocks.createConversionReward.mock.calls[0][0]).toEqual({
      reward_type: "Manual quest grant",
      reward_amount: 75,
      reward_currency: "THB",
      user: MEMBER_ID,
    });
    expect(mocks.createConversionReward.mock.calls[0][2]).toBe("admin-1");
    expect(firstKey).toMatch(/^admin-reward:[A-Za-z0-9._:-]+$/);
    expect(mocks.createConversionReward.mock.calls[1][1]).toBe(firstKey);
    expect(screen.getByText("Confirmed server receipt")).toBeTruthy();

    await user.click(
      screen.getByRole("checkbox", { name: /I checked this member/i }),
    );
    await user.click(screen.getByRole("button", { name: "Give reward" }));
    await screen.findByText(/already confirmed.*not sent again/i);
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(2);

    const amount = screen.getByRole("textbox", { name: "Amount" });
    await user.clear(amount);
    await user.type(amount, "76");
    await user.click(
      screen.getByRole("checkbox", { name: /I checked this member/i }),
    );
    await user.click(screen.getByRole("button", { name: "Give reward" }));
    await waitFor(() =>
      expect(mocks.createConversionReward).toHaveBeenCalledTimes(3),
    );
    expect(mocks.createConversionReward.mock.calls[2][0]).toMatchObject({
      reward_amount: 76,
    });
    expect(mocks.createConversionReward.mock.calls[2][1]).not.toBe(firstKey);
    expect(within(receipts()).getByText("76.00 THB")).toBeTruthy();
  });

  it("blocks a different reward while the prior outcome is unresolved", async () => {
    mocks.createConversionReward.mockRejectedValueOnce(
      new Error("temporary failure"),
    );
    renderPage();
    const user = await fillReward();

    await user.click(screen.getByRole("button", { name: "Give reward" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /temporary failure/i,
    );
    const amount = screen.getByRole("textbox", { name: "Amount" });
    await user.clear(amount);
    await user.type(amount, "76");
    await user.click(
      screen.getByRole("checkbox", { name: /I checked this member/i }),
    );
    await user.click(screen.getByRole("button", { name: "Give reward" }));

    await screen.findByText(/earlier reward has an unresolved outcome/i);
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
  });

  it("releases the exact pending command after a definite pre-write 400", async () => {
    mocks.createConversionReward.mockRejectedValueOnce(
      Object.assign(new Error("User not found"), { status: 400 }),
    );
    renderPage();
    const user = await fillReward();

    await user.click(screen.getByRole("button", { name: "Give reward" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /user not found/i,
    );
    expect(
      window.localStorage.getItem("gogocash.admin.pendingRewardGrant.v1"),
    ).toBeNull();
  });

  it("retains the pending command for a generic idempotency 409", async () => {
    mocks.createConversionReward.mockRejectedValueOnce(
      Object.assign(new Error("Idempotency conflict"), { status: 409 }),
    );
    renderPage();
    const user = await fillReward();

    await user.click(screen.getByRole("button", { name: "Give reward" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /idempotency conflict/i,
    );
    expect(
      JSON.parse(
        window.localStorage.getItem("gogocash.admin.pendingRewardGrant.v1") ??
          "{}",
      ),
    ).toEqual(expect.objectContaining({ status: "pending" }));
  });

  it("reuses the same key after an unmount and remount", async () => {
    mocks.createConversionReward
      .mockRejectedValueOnce(new Error("network response lost"))
      .mockImplementationOnce(resolveAuthoritatively());
    const firstRender = renderPage();
    const firstUser = await fillReward();

    await firstUser.click(screen.getByRole("button", { name: "Give reward" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /network response lost/i,
    );
    const firstKey = mocks.createConversionReward.mock.calls[0][1];
    firstRender.unmount();

    renderPage();
    const retryUser = await fillReward();
    await retryUser.click(screen.getByRole("button", { name: "Give reward" }));
    await screen.findByText(/reward granted as an approved conversion/i);

    expect(mocks.createConversionReward.mock.calls[1][1]).toBe(firstKey);
  });

  it("restores a confirmed receipt after remount and does not resend it", async () => {
    mocks.createConversionReward.mockImplementationOnce(
      resolveAuthoritatively({
        _id: "8123",
        provider_conversion_id: "admin-reward:server-8123",
      }),
    );
    const firstRender = renderPage();
    const firstUser = await fillReward();

    await firstUser.click(screen.getByRole("button", { name: "Give reward" }));
    await screen.findByText("Confirmed server receipt");
    expect(screen.getByText("8123")).toBeTruthy();
    const firstKey = mocks.createConversionReward.mock.calls[0][1] as string;
    firstRender.unmount();

    renderPage();
    await screen.findByText("Confirmed server receipt");
    expect(screen.getByText(firstKey)).toBeTruthy();
    const retryUser = await fillReward();
    await retryUser.click(screen.getByRole("button", { name: "Give reward" }));
    await screen.findByText(/already confirmed.*not sent again/i);

    expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
  });

  it("retains the server receipt when the local activity table cannot be saved", async () => {
    mocks.createConversionReward.mockImplementationOnce(
      resolveAuthoritatively({ _id: "42" }),
    );
    const original = window.localStorage.setItem.bind(window.localStorage);
    window.localStorage.setItem = (key, value) => {
      if (String(key).includes("rewardTransactions")) {
        throw new Error("quota exceeded");
      }
      original(key, value);
    };
    try {
      renderPage();
      const user = await fillReward();
      await user.click(screen.getByRole("button", { name: "Give reward" }));

      await screen.findByText(
        /authoritative server confirmation remains saved/i,
      );
      expect(screen.getByText("Confirmed server receipt")).toBeTruthy();
      expect(
        JSON.parse(
          window.localStorage.getItem("gogocash.admin.pendingRewardGrant.v1") ??
            "{}",
        ),
      ).toEqual(expect.objectContaining({ status: "confirmed" }));
    } finally {
      window.localStorage.setItem = original;
    }
  });

  it("clears a confirmed receipt only after explicit acknowledgement", async () => {
    mocks.createConversionReward.mockImplementationOnce(
      resolveAuthoritatively({ _id: "42" }),
    );
    renderPage();
    const user = await fillReward();
    await user.click(screen.getByRole("button", { name: "Give reward" }));
    await screen.findByText("Confirmed server receipt");

    expect(
      window.localStorage.getItem("gogocash.admin.pendingRewardGrant.v1"),
    ).not.toBeNull();
    await user.click(
      screen.getByRole("button", {
        name: /acknowledge receipt and start another reward/i,
      }),
    );

    expect(
      window.localStorage.getItem("gogocash.admin.pendingRewardGrant.v1"),
    ).toBeNull();
    expect(screen.queryByText("Confirmed server receipt")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Reward name" })).toHaveValue(
      "",
    );
  });

  it("keeps the command pending when the 2xx body does not prove it", async () => {
    mocks.createConversionReward.mockImplementationOnce(
      resolveAuthoritatively({ reward_idempotency_actor_id: "admin-2" }),
    );
    renderPage();
    const user = await fillReward();

    await user.click(screen.getByRole("button", { name: "Give reward" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /outcome remains unresolved/i,
    );
    expect(
      JSON.parse(
        window.localStorage.getItem("gogocash.admin.pendingRewardGrant.v1") ??
          "{}",
      ),
    ).toEqual(expect.objectContaining({ status: "pending" }));
    expect(within(receipts()).getByText("Unknown")).toBeTruthy();
  });

  it("stays closed when nobody is signed in", () => {
    session.status = "unauthenticated";
    renderPage();

    expect(screen.getByRole("textbox", { name: "Given by" })).toHaveValue(
      "Not signed in",
    );
    expect(screen.getByRole("button", { name: "Give reward" })).toBeDisabled();
    expect(
      screen.getByRole("checkbox", { name: /I checked this member/i }),
    ).toBeDisabled();
  });
});
