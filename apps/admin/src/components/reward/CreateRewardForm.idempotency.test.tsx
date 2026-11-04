// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CreateRewardForm from "./CreateRewardForm";

const mocks = vi.hoisted(() => ({
  createConversionReward: vi.fn(),
  historyRefreshTokens: [] as number[],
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

// #3483: the history comes from the server; the form only asks it to refresh.
vi.mock("@/components/reward/RewardHistoryTable", () => ({
  RewardHistoryTable: ({ refreshToken }: { refreshToken?: number }) => {
    mocks.historyRefreshTokens.push(refreshToken ?? 0);
    return null;
  },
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
  await user.selectOptions(screen.getByLabelText(/^Type/), "prize");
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

function storedCommand(): { key?: unknown; status?: unknown } | null {
  const raw = window.localStorage.getItem(
    "gogocash.admin.pendingRewardGrant.v1",
  );
  return raw ? (JSON.parse(raw) as { key?: unknown; status?: unknown }) : null;
}

function refusal(status: number, code?: string): Error {
  return Object.assign(
    new Error(`Refused ${status} ${code ?? "without a code"}`),
    code === undefined ? { status } : { status, code },
  );
}

describe("CreateRewardForm reward command lifecycle", () => {
  beforeEach(() => {
    mocks.createConversionReward.mockReset();
    mocks.historyRefreshTokens.length = 0;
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

  it("states the immediate effect instead of offering fake pending or scheduled states", () => {
    render(<CreateRewardForm />);

    expect(
      screen.getAllByText(/credits the member.s withdrawable balance/i).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByRole("combobox", { name: /status/i })).toBeNull();
    expect(screen.queryByRole("option", { name: /pending/i })).toBeNull();
  });

  it("sends type, reason and reference with the grant, and needs a reference for compensation (#3483)", async () => {
    mocks.createConversionReward.mockImplementationOnce(
      async (_payload: unknown, idempotencyKey: string) => ({
        record: "wallet_adjustment",
        _id: "6717a0c0ffee1234567890ab",
        idempotency_key: idempotencyKey,
        admin_id: "admin-1",
        type: "credit",
        amount: 75,
        currency: "THB",
        user_id: MEMBER_ID,
        reward_kind: "compensation",
        reason: "Order not tracked",
        reference: "Shopee #EXAMPLE123",
      }),
    );
    render(<CreateRewardForm />);
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText(/^Type/), "compensation");
    await user.type(
      screen.getByPlaceholderText(/Quest \(202602\)/i),
      "Order not tracked",
    );
    await user.type(screen.getByPlaceholderText("0"), "75");
    await user.type(
      screen.getByPlaceholderText(/24-character member ID/i),
      MEMBER_ID,
    );
    await user.click(
      screen.getByRole("checkbox", { name: /reviewed this reward/i }),
    );
    await user.click(screen.getByRole("button", { name: /give reward/i }));
    await screen.findByText(/compensation needs a reference/i);
    expect(mocks.createConversionReward).not.toHaveBeenCalled();

    await user.type(
      screen.getByPlaceholderText(/order number/i),
      "Shopee #EXAMPLE123",
    );
    await user.click(screen.getByRole("button", { name: /give reward/i }));
    await screen.findByText(/reward given/i);

    expect(mocks.createConversionReward.mock.calls[0][0]).toEqual({
      reward_type: "Order not tracked",
      reward_amount: 75,
      reward_currency: "THB",
      user: MEMBER_ID,
      reward_kind: "compensation",
      reason: "Order not tracked",
      reference: "Shopee #EXAMPLE123",
    });
    expect(screen.getByText("6717a0c0ffee1234567890ab")).toBeTruthy();
    // The server history is asked to refresh; nothing is written locally
    // except the durable command receipt.
    expect(Math.max(...mocks.historyRefreshTokens)).toBeGreaterThan(0);
    expect(
      Object.keys(window.localStorage).filter((key) =>
        key.startsWith("gogocash.admin.rewardTransactions"),
      ),
    ).toEqual([]);
  });

  it("requires an immutable 24-hex member ID instead of email or mobile", async () => {
    render(<CreateRewardForm />);
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText(/^Type/), "prize");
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

    await user.click(screen.getByRole("button", { name: /give reward/i }));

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

    await user.click(screen.getByRole("button", { name: /give reward/i }));
    await screen.findByText(/network response lost/i);
    await user.click(screen.getByRole("button", { name: /give reward/i }));
    await screen.findByText(/reward given/i);

    const firstKey = mocks.createConversionReward.mock.calls[0][1];
    const retryKey = mocks.createConversionReward.mock.calls[1][1];
    expect(mocks.createConversionReward.mock.calls[0][2]).toBe("admin-1");
    expect(firstKey).toMatch(/^admin-reward:[A-Za-z0-9._:-]+$/);
    expect(firstKey.length).toBeLessThanOrEqual(128);
    expect(retryKey).toBe(firstKey);

    await user.click(
      screen.getByRole("checkbox", { name: /reviewed this reward/i }),
    );
    await user.click(screen.getByRole("button", { name: /give reward/i }));
    await screen.findByText(/already confirmed.*not sent again/i);
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(2);

    const amount = screen.getByPlaceholderText("0");
    await user.clear(amount);
    await user.type(amount, "76");
    await user.click(
      screen.getByRole("checkbox", { name: /reviewed this reward/i }),
    );
    await user.click(screen.getByRole("button", { name: /give reward/i }));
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

    await user.click(screen.getByRole("button", { name: /give reward/i }));
    await screen.findByText(/temporary failure/i);
    const amount = screen.getByPlaceholderText("0");
    await user.clear(amount);
    await user.type(amount, "76");
    await user.click(screen.getByRole("button", { name: /give reward/i }));

    await screen.findByText(/earlier reward has an unresolved outcome/i);
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
  });

  it("releases the exact pending command after a definite pre-write 400", async () => {
    mocks.createConversionReward.mockRejectedValueOnce(
      Object.assign(new Error("User not found"), { status: 400 }),
    );
    render(<CreateRewardForm />);
    const user = await fillRewardForm();

    await user.click(screen.getByRole("button", { name: /give reward/i }));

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

    await user.click(screen.getByRole("button", { name: /give reward/i }));

    await screen.findByText(/idempotency conflict/i);
    expect(
      JSON.parse(
        window.localStorage.getItem("gogocash.admin.pendingRewardGrant.v1") ??
          "{}",
      ),
    ).toEqual(expect.objectContaining({ status: "pending" }));
  });

  // #5358: a retry follows a send whose answer was lost, and that send may
  // have paid. A refusal that can come before the route reads the key says
  // nothing about it, so the key is kept and the next Give replays it.
  // #5410: a coded 403 (a frozen wallet, a closed account) depends on the
  // member's state, which can change while the earlier send still runs, so
  // it keeps the key too.
  it.each([
    { label: "401", status: 401, code: undefined },
    { label: "403 without a code", status: 403, code: undefined },
    {
      label: "403 MEMBER_WALLET_FROZEN",
      status: 403,
      code: "MEMBER_WALLET_FROZEN",
    },
    {
      label: "403 MEMBER_ACCOUNT_CLOSED",
      status: 403,
      code: "MEMBER_ACCOUNT_CLOSED",
    },
    { label: "404", status: 404, code: undefined },
    {
      label: "409 ADMIN_ACTOR_PRECONDITION_FAILED",
      status: 409,
      code: "ADMIN_ACTOR_PRECONDITION_FAILED",
    },
    {
      label: "409 MEMBER_ACCOUNT_MERGED",
      status: 409,
      code: "MEMBER_ACCOUNT_MERGED",
    },
  ])(
    "keeps the key when a retry after a lost answer is refused $label, and the next Give replays it (#5358)",
    async ({ status, code }) => {
      mocks.createConversionReward
        .mockRejectedValueOnce(new Error("network response lost"))
        .mockRejectedValueOnce(refusal(status, code))
        .mockImplementationOnce(resolveAuthoritatively());
      render(<CreateRewardForm />);
      const user = await fillRewardForm();

      await user.click(screen.getByRole("button", { name: /give reward/i }));
      await screen.findByText(/network response lost/i);
      const firstKey = mocks.createConversionReward.mock.calls[0][1];

      await user.click(screen.getByRole("button", { name: /give reward/i }));
      await screen.findByText(new RegExp(`Refused ${status} `));
      expect(mocks.createConversionReward.mock.calls[1][1]).toBe(firstKey);
      expect(storedCommand()).toEqual(
        expect.objectContaining({ key: firstKey, status: "pending" }),
      );

      await user.click(screen.getByRole("button", { name: /give reward/i }));
      await screen.findByText(/reward given/i);
      expect(mocks.createConversionReward).toHaveBeenCalledTimes(3);
      expect(mocks.createConversionReward.mock.calls[2][1]).toBe(firstKey);
    },
  );

  it.each([
    { label: "400", status: 400, code: undefined },
    { label: "422", status: 422, code: undefined },
  ])(
    "releases the key when a retry is refused $label, which proves the reward was not paid, and the next Give starts a new key (#5358)",
    async ({ status, code }) => {
      mocks.createConversionReward
        .mockRejectedValueOnce(new Error("network response lost"))
        .mockRejectedValueOnce(refusal(status, code))
        .mockImplementationOnce(resolveAuthoritatively());
      render(<CreateRewardForm />);
      const user = await fillRewardForm();

      await user.click(screen.getByRole("button", { name: /give reward/i }));
      await screen.findByText(/network response lost/i);
      const firstKey = mocks.createConversionReward.mock.calls[0][1];

      await user.click(screen.getByRole("button", { name: /give reward/i }));
      await screen.findByText(new RegExp(`Refused ${status} `));
      expect(storedCommand()).toBeNull();

      await user.click(screen.getByRole("button", { name: /give reward/i }));
      await screen.findByText(/reward given/i);
      expect(mocks.createConversionReward.mock.calls[2][1]).not.toBe(firstKey);
    },
  );

  it.each([
    { label: "401", status: 401, code: undefined },
    {
      label: "409 MEMBER_ACCOUNT_MERGED",
      status: 409,
      code: "MEMBER_ACCOUNT_MERGED",
    },
  ])(
    "releases a first send's key when it is refused $label: a key sent once and refused cannot have paid (#5358)",
    async ({ status, code }) => {
      mocks.createConversionReward
        .mockRejectedValueOnce(refusal(status, code))
        .mockImplementationOnce(resolveAuthoritatively());
      render(<CreateRewardForm />);
      const user = await fillRewardForm();

      await user.click(screen.getByRole("button", { name: /give reward/i }));
      await screen.findByText(new RegExp(`Refused ${status} `));
      expect(storedCommand()).toBeNull();
      const firstKey = mocks.createConversionReward.mock.calls[0][1];

      await user.click(screen.getByRole("button", { name: /give reward/i }));
      await screen.findByText(/reward given/i);
      expect(mocks.createConversionReward.mock.calls[1][1]).not.toBe(firstKey);
    },
  );

  it("reuses the same key after an unmount and remount", async () => {
    mocks.createConversionReward
      .mockRejectedValueOnce(new Error("network response lost"))
      .mockImplementationOnce(resolveAuthoritatively());
    const firstRender = render(<CreateRewardForm />);
    const firstUser = await fillRewardForm();

    await firstUser.click(screen.getByRole("button", { name: /give reward/i }));
    await screen.findByText(/network response lost/i);
    const firstKey = mocks.createConversionReward.mock.calls[0][1];
    firstRender.unmount();

    render(<CreateRewardForm />);
    const retryUser = await fillRewardForm();
    await retryUser.click(screen.getByRole("button", { name: /give reward/i }));
    await screen.findByText(/reward given/i);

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

    await firstUser.click(screen.getByRole("button", { name: /give reward/i }));
    await screen.findByText(/confirmed server receipt/i);
    expect(screen.getByText("8123")).toBeTruthy();
    const firstKey = mocks.createConversionReward.mock.calls[0][1];
    firstRender.unmount();

    render(<CreateRewardForm />);
    await screen.findByText(/confirmed server receipt/i);
    expect(screen.getByText(firstKey)).toBeTruthy();
    const retryUser = await fillRewardForm();
    await retryUser.click(screen.getByRole("button", { name: /give reward/i }));
    await screen.findByText(/already confirmed.*not sent again/i);

    expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
  });

  it("clears a confirmed receipt only after explicit acknowledgement", async () => {
    mocks.createConversionReward.mockImplementationOnce(
      resolveAuthoritatively({ _id: "42" }),
    );
    render(<CreateRewardForm />);
    const user = await fillRewardForm();
    await user.click(screen.getByRole("button", { name: /give reward/i }));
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

  it("keeps the command pending for a mismatched 2xx response", async () => {
    mocks.createConversionReward.mockImplementationOnce(
      resolveAuthoritatively({ reward_idempotency_actor_id: "admin-2" }),
    );
    render(<CreateRewardForm />);
    const user = await fillRewardForm();

    await user.click(screen.getByRole("button", { name: /give reward/i }));

    await screen.findByText(/outcome remains unresolved/i);
    expect(
      JSON.parse(
        window.localStorage.getItem("gogocash.admin.pendingRewardGrant.v1") ??
          "{}",
      ),
    ).toEqual(expect.objectContaining({ status: "pending" }));
  });
});
