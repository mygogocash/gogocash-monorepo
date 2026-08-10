// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CreateRewardForm from "./CreateRewardForm";

const mocks = vi.hoisted(() => ({
  createConversionReward: vi.fn(),
  appendRewardTransaction: vi.fn(),
  buildRewardTransactionRecord: vi.fn((value) => value),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: { user: { id: "admin-1" } },
  }),
}));

vi.mock("@/lib/api", () => ({
  default: { createConversionReward: mocks.createConversionReward },
}));

vi.mock("@/lib/rewardTransactionStorage", () => ({
  appendRewardTransaction: mocks.appendRewardTransaction,
  buildRewardTransactionRecord: mocks.buildRewardTransactionRecord,
}));

vi.mock("@/components/reward/RewardTransactionSummaryTable", () => ({
  RewardTransactionSummaryTable: () => null,
}));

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

async function fillRewardForm() {
  const user = userEvent.setup();
  await user.type(
    screen.getByPlaceholderText(/Quest \(202602\)/i),
    "Manual quest grant",
  );
  await user.type(screen.getByPlaceholderText("0"), "75");
  await user.type(
    screen.getByPlaceholderText(/24-character member ID/i),
    MEMBER_ID,
  );
  await user.click(
    screen.getByRole("checkbox", { name: /reviewed this reward/i }),
  );
  return user;
}

describe("CreateRewardForm reward command lifecycle", () => {
  beforeEach(() => {
    mocks.createConversionReward.mockReset();
    mocks.appendRewardTransaction.mockReset();
    mocks.buildRewardTransactionRecord.mockClear();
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

  it("states the immediate approved effect instead of offering fake pending or scheduled states", () => {
    render(<CreateRewardForm />);

    expect(screen.getAllByText(/approved conversion/i).length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByRole("combobox", { name: /status/i })).toBeNull();
    expect(screen.queryByRole("option", { name: /pending/i })).toBeNull();
  });

  it("requires an immutable 24-hex member ID instead of email or mobile", async () => {
    render(<CreateRewardForm />);
    const user = userEvent.setup();
    await user.type(
      screen.getByPlaceholderText(/Quest \(202602\)/i),
      "Manual quest grant",
    );
    await user.type(screen.getByPlaceholderText("0"), "75");
    await user.type(
      screen.getByPlaceholderText(/24-character member ID/i),
      "member@example.com",
    );
    await user.click(
      screen.getByRole("checkbox", { name: /reviewed this reward/i }),
    );

    await user.click(screen.getByRole("button", { name: /create reward/i }));

    await screen.findByText(/valid 24-character member ID/i);
    expect(mocks.createConversionReward).not.toHaveBeenCalled();
  });

  it("reuses a pending key, never resends a confirmed intent, and rotates for a new intent", async () => {
    mocks.createConversionReward
      .mockRejectedValueOnce(new Error("network response lost"))
      .mockImplementationOnce(resolveAuthoritatively())
      .mockImplementationOnce(
        resolveAuthoritatively({
          _id: "507f1f77bcf86cd799439013",
          payout: 76,
        }),
      );
    render(<CreateRewardForm />);
    const user = await fillRewardForm();

    await user.click(screen.getByRole("button", { name: /create reward/i }));
    await screen.findByText(/network response lost/i);
    await user.click(screen.getByRole("button", { name: /create reward/i }));
    await screen.findByText(/reward granted as an approved conversion/i);

    const firstKey = mocks.createConversionReward.mock.calls[0][1];
    const retryKey = mocks.createConversionReward.mock.calls[1][1];
    expect(mocks.createConversionReward.mock.calls[0][2]).toBe("admin-1");
    expect(firstKey).toMatch(/^admin-reward:[A-Za-z0-9._:-]+$/);
    expect(firstKey.length).toBeLessThanOrEqual(128);
    expect(retryKey).toBe(firstKey);

    await user.click(
      screen.getByRole("checkbox", { name: /reviewed this reward/i }),
    );
    await user.click(screen.getByRole("button", { name: /create reward/i }));
    await screen.findByText(/already confirmed.*not sent again/i);
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(2);

    const amount = screen.getByPlaceholderText("0");
    await user.clear(amount);
    await user.type(amount, "76");
    await user.click(
      screen.getByRole("checkbox", { name: /reviewed this reward/i }),
    );
    await user.click(screen.getByRole("button", { name: /create reward/i }));
    await waitFor(() =>
      expect(mocks.createConversionReward).toHaveBeenCalledTimes(3),
    );
    expect(mocks.createConversionReward.mock.calls[2][1]).not.toBe(firstKey);
  });

  it("blocks a different reward while the prior outcome is unresolved", async () => {
    mocks.createConversionReward.mockRejectedValueOnce(
      new Error("temporary failure"),
    );
    render(<CreateRewardForm />);
    const user = await fillRewardForm();

    await user.click(screen.getByRole("button", { name: /create reward/i }));
    await screen.findByText(/temporary failure/i);
    const amount = screen.getByPlaceholderText("0");
    await user.clear(amount);
    await user.type(amount, "76");
    await user.click(screen.getByRole("button", { name: /create reward/i }));

    await screen.findByText(/earlier reward has an unresolved outcome/i);
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
  });

  it("releases the exact pending command after a definite pre-write 400", async () => {
    mocks.createConversionReward.mockRejectedValueOnce(
      Object.assign(new Error("User not found"), { status: 400 }),
    );
    render(<CreateRewardForm />);
    const user = await fillRewardForm();

    await user.click(screen.getByRole("button", { name: /create reward/i }));

    await screen.findByText(/user not found/i);
    expect(
      window.localStorage.getItem("gogocash.admin.pendingRewardGrant.v1"),
    ).toBeNull();
  });

  it("retains the pending command for a generic idempotency 409", async () => {
    mocks.createConversionReward.mockRejectedValueOnce(
      Object.assign(new Error("Idempotency conflict"), { status: 409 }),
    );
    render(<CreateRewardForm />);
    const user = await fillRewardForm();

    await user.click(screen.getByRole("button", { name: /create reward/i }));

    await screen.findByText(/idempotency conflict/i);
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
    const firstRender = render(<CreateRewardForm />);
    const firstUser = await fillRewardForm();

    await firstUser.click(
      screen.getByRole("button", { name: /create reward/i }),
    );
    await screen.findByText(/network response lost/i);
    const firstKey = mocks.createConversionReward.mock.calls[0][1];
    firstRender.unmount();

    render(<CreateRewardForm />);
    const retryUser = await fillRewardForm();
    await retryUser.click(
      screen.getByRole("button", { name: /create reward/i }),
    );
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
    const firstRender = render(<CreateRewardForm />);
    const firstUser = await fillRewardForm();

    await firstUser.click(
      screen.getByRole("button", { name: /create reward/i }),
    );
    await screen.findByText(/confirmed server receipt/i);
    expect(screen.getByText("8123")).toBeTruthy();
    const firstKey = mocks.createConversionReward.mock.calls[0][1];
    firstRender.unmount();

    render(<CreateRewardForm />);
    await screen.findByText(/confirmed server receipt/i);
    expect(screen.getByText(firstKey)).toBeTruthy();
    const retryUser = await fillRewardForm();
    await retryUser.click(
      screen.getByRole("button", { name: /create reward/i }),
    );
    await screen.findByText(/already confirmed.*not sent again/i);

    expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
  });

  it("retains authoritative confirmation when the local activity receipt fails", async () => {
    mocks.createConversionReward.mockImplementationOnce(
      resolveAuthoritatively({ _id: "42" }),
    );
    mocks.appendRewardTransaction.mockImplementationOnce(() => {
      throw new Error("quota exceeded");
    });
    render(<CreateRewardForm />);
    const user = await fillRewardForm();

    await user.click(screen.getByRole("button", { name: /create reward/i }));

    await screen.findByText(/authoritative server confirmation remains saved/i);
    expect(screen.getByText(/confirmed server receipt/i)).toBeTruthy();
    expect(
      JSON.parse(
        window.localStorage.getItem("gogocash.admin.pendingRewardGrant.v1") ??
          "{}",
      ),
    ).toEqual(expect.objectContaining({ status: "confirmed" }));
  });

  it("clears a confirmed receipt only after explicit acknowledgement", async () => {
    mocks.createConversionReward.mockImplementationOnce(
      resolveAuthoritatively({ _id: "42" }),
    );
    render(<CreateRewardForm />);
    const user = await fillRewardForm();
    await user.click(screen.getByRole("button", { name: /create reward/i }));
    await screen.findByText(/confirmed server receipt/i);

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
    expect(screen.queryByText(/confirmed server receipt/i)).toBeNull();
  });

  it("records an unconfirmed response as Unknown, not Fail", async () => {
    mocks.createConversionReward.mockRejectedValueOnce(
      new Error("network response lost"),
    );
    render(<CreateRewardForm />);
    const user = await fillRewardForm();

    await user.click(screen.getByRole("button", { name: /create reward/i }));
    await screen.findByText(/network response lost/i);

    expect(mocks.buildRewardTransactionRecord).toHaveBeenCalledWith(
      expect.objectContaining({ formStatus: "Unknown", apiSuccess: false }),
    );
  });

  it("keeps pending and records Unknown for a mismatched 2xx response", async () => {
    mocks.createConversionReward.mockImplementationOnce(
      resolveAuthoritatively({ reward_idempotency_actor_id: "admin-2" }),
    );
    render(<CreateRewardForm />);
    const user = await fillRewardForm();

    await user.click(screen.getByRole("button", { name: /create reward/i }));

    await screen.findByText(/outcome remains unresolved/i);
    expect(
      JSON.parse(
        window.localStorage.getItem("gogocash.admin.pendingRewardGrant.v1") ??
          "{}",
      ),
    ).toEqual(expect.objectContaining({ status: "pending" }));
    expect(mocks.buildRewardTransactionRecord).toHaveBeenCalledWith(
      expect.objectContaining({ formStatus: "Unknown", apiSuccess: false }),
    );
  });
});
