import { describe, expect, it, vi } from "vitest";
import {
  acknowledgeDurableRewardGrantCommand,
  confirmDurableRewardGrantCommand,
  createRewardIdempotencyKey,
  discardPendingDurableRewardGrantCommand,
  normalizeRewardGrantIntent,
  readDurableRewardGrantCommand,
  REWARD_GRANT_COMMAND_STORAGE_KEY,
  stageDurableRewardGrantCommand,
  stageRewardGrantCommand,
  withRewardGrantCommandLock,
} from "./rewardGrantCommand";
import type { RewardGrantPayload } from "./rewardGrantCommand";

const intent = {
  reward_type: "  Manual quest grant  ",
  reward_amount: 75,
  reward_currency: " thb ",
  user: " 507F1F77BCF86CD799439011 ",
};

const MEMBER_ID = "507f1f77bcf86cd799439011";

function authoritativeResponse(
  command: { key: string; ownerId: string },
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: "507f1f77bcf86cd799439012",
    provider_conversion_id: "admin-reward:provider-123",
    conversion_status: "approved",
    reward_idempotency_key: command.key,
    reward_idempotency_actor_id: command.ownerId,
    quest_synthetic_reward: true,
    payout: 75,
    currency: "THB",
    adv_sub1: "Manual quest grant",
    adv_sub2: "Manual quest grant",
    user_id: MEMBER_ID,
    ...overrides,
  };
}

describe("reward grant command staging", () => {
  function storage() {
    const data = new Map<string, string>();
    return {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
      data,
    };
  }

  it("discards only the exact pending command after a definite refusal", () => {
    const durable = storage();
    const pending = stageDurableRewardGrantCommand(
      durable,
      "admin-1",
      intent,
      () => "admin-reward:definite-refusal",
    );
    if (pending.status !== "pending") throw new Error("expected pending");

    expect(
      discardPendingDurableRewardGrantCommand(durable, {
        ...pending,
        key: "admin-reward:different",
      }),
    ).toBe(false);
    expect(readDurableRewardGrantCommand(durable)).toEqual(pending);
    expect(discardPendingDurableRewardGrantCommand(durable, pending)).toBe(
      true,
    );
    expect(readDurableRewardGrantCommand(durable)).toBeNull();
  });
  it("normalizes the same economic and member intent identically", () => {
    expect(normalizeRewardGrantIntent(intent)).toBe(
      normalizeRewardGrantIntent({
        reward_type: "Manual quest grant",
        reward_amount: 75,
        reward_currency: "THB",
        user: MEMBER_ID,
      }),
    );
  });

  it("reuses one key for a retry of the same normalized intent", () => {
    const createKey = vi
      .fn()
      .mockReturnValueOnce("admin-reward:first")
      .mockReturnValueOnce("admin-reward:second");

    const first = stageRewardGrantCommand(null, intent, createKey);
    const retry = stageRewardGrantCommand(
      first,
      { ...intent, reward_type: "Manual quest grant" },
      createKey,
    );

    expect(retry).toBe(first);
    expect(retry.key).toBe("admin-reward:first");
    expect(createKey).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["amount", { ...intent, reward_amount: 76 }],
    ["currency", { ...intent, reward_currency: "USD" }],
    ["member", { ...intent, user: "507f191e810c19729de860ea" }],
    ["reward type", { ...intent, reward_type: "Different grant" }],
  ])("rotates the key when the %s intent changes", (_label, changed) => {
    const createKey = vi
      .fn()
      .mockReturnValueOnce("admin-reward:first")
      .mockReturnValueOnce("admin-reward:second");

    const first = stageRewardGrantCommand(null, intent, createKey);
    const next = stageRewardGrantCommand(first, changed, createKey);

    expect(next.key).toBe("admin-reward:second");
    expect(next.intent).not.toBe(first.intent);
  });

  it("rejects a malformed generated key before it reaches the API client", () => {
    expect(() =>
      stageRewardGrantCommand(null, intent, () => "invalid key with spaces"),
    ).toThrow(/valid Idempotency-Key/i);
  });

  it("rejects mutable email and mobile targets before staging", () => {
    expect(() =>
      stageRewardGrantCommand(
        null,
        { ...intent, user: "member@example.com" },
        () => "admin-reward:first",
      ),
    ).toThrow(/24-character member ID/i);
    expect(() =>
      stageRewardGrantCommand(
        null,
        { ...intent, user: "0812345678" },
        () => "admin-reward:first",
      ),
    ).toThrow(/24-character member ID/i);
  });

  it("fails closed when the runtime cannot provide cryptographic randomness", () => {
    vi.stubGlobal("crypto", undefined);
    try {
      expect(() => createRewardIdempotencyKey()).toThrow(/secure randomness/i);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("restores the same durable key after component memory is lost", () => {
    const durable = storage();
    const createKey = vi.fn().mockReturnValue("admin-reward:persisted");

    const beforeReload = stageDurableRewardGrantCommand(
      durable,
      "admin-1",
      intent,
      createKey,
    );
    const afterReload = stageDurableRewardGrantCommand(
      durable,
      "admin-1",
      { ...intent, user: MEMBER_ID },
      createKey,
    );

    expect(afterReload).toEqual(beforeReload);
    expect(afterReload.status).toBe("pending");
    expect(createKey).toHaveBeenCalledTimes(1);
  });

  it("restores a legacy command without a status as pending", () => {
    const durable = storage();
    durable.data.set(
      REWARD_GRANT_COMMAND_STORAGE_KEY,
      JSON.stringify({
        ownerId: "admin-1",
        intent: normalizeRewardGrantIntent(intent),
        key: "admin-reward:legacy",
      }),
    );

    expect(readDurableRewardGrantCommand(durable)).toEqual(
      expect.objectContaining({
        status: "pending",
        key: "admin-reward:legacy",
      }),
    );
  });

  it("blocks a different grant while an outcome is unresolved", () => {
    const durable = storage();
    stageDurableRewardGrantCommand(
      durable,
      "admin-1",
      intent,
      () => "admin-reward:first",
    );

    expect(() =>
      stageDurableRewardGrantCommand(
        durable,
        "admin-1",
        { ...intent, reward_amount: 76 },
        () => "admin-reward:second",
      ),
    ).toThrow(/unresolved outcome/i);
  });

  it("persists a bounded authoritative receipt without copying the server response", () => {
    const durable = storage();
    const command = stageDurableRewardGrantCommand(
      durable,
      "admin-1",
      intent,
      () => "admin-reward:first",
    );
    expect(command.status).toBe("pending");
    if (command.status !== "pending") throw new Error("expected pending");

    const confirmed = confirmDurableRewardGrantCommand(
      durable,
      command,
      authoritativeResponse(command, {
        private_user_record: "must-not-be-persisted",
        unbounded: "x".repeat(10_000),
      }),
      new Date("2026-08-09T10:20:30.000Z"),
    );

    expect(confirmed).toEqual({
      ...command,
      status: "confirmed",
      receipt: {
        confirmedAt: "2026-08-09T10:20:30.000Z",
        conversionId: "507f1f77bcf86cd799439012",
        providerConversionId: "admin-reward:provider-123",
        conversionStatus: "approved",
      },
    });
    expect(readDurableRewardGrantCommand(durable)).toEqual(confirmed);
    const raw = durable.data.get(REWARD_GRANT_COMMAND_STORAGE_KEY) ?? "";
    expect(raw).not.toContain("must-not-be-persisted");
    expect(raw.length).toBeLessThan(1_000);
  });

  describe("the one reward record (#3483)", () => {
    const recordIntent = {
      ...intent,
      reward_type: "Order not tracked",
      reward_kind: "compensation" as const,
      reason: "  Order not tracked  ",
      reference: " Shopee #EXAMPLE123 ",
    };
    const recordResponse = (
      command: { key: string; ownerId: string },
      overrides: Record<string, unknown> = {},
    ) => ({
      record: "wallet_adjustment",
      _id: "6717a0c0ffee1234567890ab",
      idempotency_key: command.key,
      admin_id: command.ownerId,
      admin_name: "Admin A",
      type: "credit",
      amount: 75,
      currency: "THB",
      user_id: MEMBER_ID,
      reward_kind: "compensation",
      reason: "Order not tracked",
      reference: "Shopee #EXAMPLE123",
      ...overrides,
    });

    it("binds type, reason and reference into the reviewed intent", () => {
      expect(normalizeRewardGrantIntent(recordIntent)).not.toBe(
        normalizeRewardGrantIntent({
          ...recordIntent,
          reference: "Lazada #OTHER",
        }),
      );
      expect(JSON.parse(normalizeRewardGrantIntent(recordIntent))).toEqual(
        expect.objectContaining({
          version: 3,
          reward_kind: "compensation",
          reason: "Order not tracked",
          reference: "Shopee #EXAMPLE123",
        }),
      );
    });

    it("confirms a reward-record response that echoes every reviewed field", () => {
      const durable = storage();
      const command = stageDurableRewardGrantCommand(
        durable,
        "admin-1",
        recordIntent,
        () => "admin-reward:record",
      );
      if (command.status !== "pending") throw new Error("expected pending");

      const confirmed = confirmDurableRewardGrantCommand(
        durable,
        command,
        recordResponse(command),
        new Date("2026-10-24T10:20:30.000Z"),
      );

      expect(confirmed.receipt).toEqual({
        confirmedAt: "2026-10-24T10:20:30.000Z",
        adjustmentId: "6717a0c0ffee1234567890ab",
      });
      expect(readDurableRewardGrantCommand(durable)).toEqual(confirmed);
    });

    it.each([
      ["another key", { idempotency_key: "admin-reward:other" }],
      ["another admin", { admin_id: "admin-2" }],
      ["another reference", { reference: "Lazada #OTHER" }],
      ["another type", { reward_kind: "giveaway" }],
      ["another amount", { amount: 76 }],
    ])("keeps the command pending when the response names %s", (_l, patch) => {
      const durable = storage();
      const command = stageDurableRewardGrantCommand(
        durable,
        "admin-1",
        recordIntent,
        () => "admin-reward:record",
      );
      if (command.status !== "pending") throw new Error("expected pending");

      expect(() =>
        confirmDurableRewardGrantCommand(
          durable,
          command,
          recordResponse(command, patch),
        ),
      ).toThrow(/outcome remains unresolved/);
      expect(readDurableRewardGrantCommand(durable)?.status).toBe("pending");
    });

    // #4179: the mark is part of the reviewed effect. A confirmed command
    // keeps it only when the reward record echoes it, and an unmarked send
    // never picks the mark up from a response that adds one.
    it("keeps not_for_order on a marked receipt and does not add it to an unmarked one", () => {
      const markedPayload: RewardGrantPayload = {
        ...recordIntent,
        not_for_order: true,
      };
      const confirmOf = (
        payload: RewardGrantPayload,
        responsePatch: Record<string, unknown>,
      ) => {
        const durable = storage();
        const command = stageDurableRewardGrantCommand(
          durable,
          "admin-1",
          payload,
          () => "admin-reward:record",
        );
        if (command.status !== "pending") throw new Error("expected pending");
        const confirmed = confirmDurableRewardGrantCommand(
          durable,
          command,
          recordResponse(command, responsePatch),
          new Date("2026-10-24T10:20:30.000Z"),
        );
        return { durable, confirmed };
      };

      const marked = confirmOf(markedPayload, { not_for_order: true });
      expect(JSON.parse(marked.confirmed.intent)).toEqual(
        expect.objectContaining({ not_for_order: true }),
      );
      expect(marked.confirmed.receipt).toEqual({
        confirmedAt: "2026-10-24T10:20:30.000Z",
        adjustmentId: "6717a0c0ffee1234567890ab",
      });
      expect(readDurableRewardGrantCommand(marked.durable)).toEqual(
        marked.confirmed,
      );

      const dropped = storage();
      const droppedCommand = stageDurableRewardGrantCommand(
        dropped,
        "admin-1",
        markedPayload,
        () => "admin-reward:record",
      );
      if (droppedCommand.status !== "pending") {
        throw new Error("expected pending");
      }
      expect(() =>
        confirmDurableRewardGrantCommand(
          dropped,
          droppedCommand,
          recordResponse(droppedCommand),
        ),
      ).toThrow(/outcome remains unresolved/);
      expect(JSON.parse(droppedCommand.intent)).toEqual(
        expect.objectContaining({ not_for_order: true }),
      );
      expect(readDurableRewardGrantCommand(dropped)?.status).toBe("pending");

      const unmarked = confirmOf({ ...recordIntent, not_for_order: false }, {});
      expect(JSON.parse(unmarked.confirmed.intent)).not.toHaveProperty(
        "not_for_order",
      );
      expect(unmarked.confirmed.receipt).toEqual({
        confirmedAt: "2026-10-24T10:20:30.000Z",
        adjustmentId: "6717a0c0ffee1234567890ab",
      });

      const gained = storage();
      const gainedCommand = stageDurableRewardGrantCommand(
        gained,
        "admin-1",
        recordIntent,
        () => "admin-reward:record",
      );
      if (gainedCommand.status !== "pending") {
        throw new Error("expected pending");
      }
      expect(() =>
        confirmDurableRewardGrantCommand(
          gained,
          gainedCommand,
          recordResponse(gainedCommand, { not_for_order: true }),
        ),
      ).toThrow(/outcome remains unresolved/);
      expect(JSON.parse(gainedCommand.intent)).not.toHaveProperty(
        "not_for_order",
      );
      expect(readDurableRewardGrantCommand(gained)?.status).toBe("pending");
    });
  });

  it("never makes an identical confirmed command sendable again", () => {
    const durable = storage();
    const pending = stageDurableRewardGrantCommand(
      durable,
      "admin-1",
      intent,
      () => "admin-reward:first",
    );
    if (pending.status !== "pending") throw new Error("expected pending");
    const confirmed = confirmDurableRewardGrantCommand(
      durable,
      pending,
      authoritativeResponse(pending),
    );
    const createKey = vi.fn(() => "admin-reward:second");

    const restored = stageDurableRewardGrantCommand(
      durable,
      "admin-1",
      { ...intent, user: MEMBER_ID },
      createKey,
    );

    expect(restored).toEqual(confirmed);
    expect(restored.status).toBe("confirmed");
    expect(createKey).not.toHaveBeenCalled();
  });

  it("allows a reviewed new intent to replace a confirmed receipt", () => {
    const durable = storage();
    const pending = stageDurableRewardGrantCommand(
      durable,
      "admin-1",
      intent,
      () => "admin-reward:first",
    );
    if (pending.status !== "pending") throw new Error("expected pending");
    confirmDurableRewardGrantCommand(
      durable,
      pending,
      authoritativeResponse(pending),
    );

    const next = stageDurableRewardGrantCommand(
      durable,
      "admin-1",
      { ...intent, reward_amount: 76 },
      () => "admin-reward:second",
    );

    expect(next).toEqual(
      expect.objectContaining({
        status: "pending",
        key: "admin-reward:second",
      }),
    );
  });

  it("clears only an explicitly acknowledged confirmed command", () => {
    const durable = storage();
    const pending = stageDurableRewardGrantCommand(
      durable,
      "admin-1",
      intent,
      () => "admin-reward:first",
    );
    if (pending.status !== "pending") throw new Error("expected pending");
    const confirmed = confirmDurableRewardGrantCommand(
      durable,
      pending,
      authoritativeResponse(pending),
    );

    acknowledgeDurableRewardGrantCommand(durable, confirmed);

    expect(durable.data.has(REWARD_GRANT_COMMAND_STORAGE_KEY)).toBe(false);
  });

  it.each([
    ["idempotency key", { reward_idempotency_key: "admin-reward:other" }],
    ["admin actor", { reward_idempotency_actor_id: "admin-2" }],
    ["approval status", { conversion_status: "pending" }],
    ["synthetic reward marker", { quest_synthetic_reward: false }],
    ["amount", { payout: 76 }],
    ["currency", { currency: "USD" }],
    ["reward label", { adv_sub1: "Another reward" }],
    ["reward type", { adv_sub2: "Another reward" }],
    ["member target", { user_id: "507f191e810c19729de860ea" }],
    ["conversion ID", { _id: undefined }],
    ["provider conversion ID", { provider_conversion_id: undefined }],
  ])(
    "keeps the command pending when a 2xx response mismatches %s",
    (_label, override) => {
      const durable = storage();
      const pending = stageDurableRewardGrantCommand(
        durable,
        "admin-1",
        intent,
        () => "admin-reward:first",
      );
      if (pending.status !== "pending") throw new Error("expected pending");

      expect(() =>
        confirmDurableRewardGrantCommand(
          durable,
          pending,
          authoritativeResponse(pending, override),
        ),
      ).toThrow(/outcome remains unresolved/i);
      expect(readDurableRewardGrantCommand(durable)?.status).toBe("pending");
    },
  );

  it("fails closed without Web Locks and never starts the task", async () => {
    const task = vi.fn(async () => "sent");
    vi.stubGlobal("navigator", {});
    try {
      await expect(withRewardGrantCommandLock(task)).rejects.toThrow(
        /cannot safely serialize reward grants/i,
      );
      expect(task).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
