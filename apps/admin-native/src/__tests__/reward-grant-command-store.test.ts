import { describe, expect, it, vi } from "vitest";

import {
  RewardGrantCommandStoreUnavailableError,
  UnresolvedRewardGrantCommandError,
  createSecureRewardGrantCommandStore,
  resolveRewardGrantCommandStore,
  rewardGrantCommandStorageKey,
} from "@admin/api/rewardGrantCommandStore";
import {
  type RewardGrantReceipt,
  type ValueGrant,
  createRewardGrantIdempotencyKey,
  normalizeRewardGrantIntent,
} from "@admin/api/valueGrantApi";
import type { SecureStoreLike } from "@admin/auth/adminSessionStore";

function fakeSecureStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItemAsync: vi.fn(async (key: string) => data.get(key) ?? null),
    setItemAsync: vi.fn(async (key: string, value: string) => {
      data.set(key, value);
    }),
    deleteItemAsync: vi.fn(async (key: string) => {
      data.delete(key);
    }),
  } satisfies SecureStoreLike & { data: Map<string, string> };
}

const reward: ValueGrant = {
  kind: "reward",
  label: "  Manual quest grant  ",
  amount: 75,
  currency: " thb ",
  user: " 507F1F77BCF86CD799439011 ",
};
const ENVIRONMENT = "https://api-preview.gogocash.co";
const receipt: RewardGrantReceipt = {
  conversionId: "66b7f9e0a2c3d4e5f6071829",
  providerConversionId:
    "admin-reward:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  memberId: "507f1f77bcf86cd799439011",
  status: "approved",
  amount: 75,
  currency: "THB",
};

describe("reward grant command identity", () => {
  it("normalizes equivalent economic and recipient intent identically", () => {
    expect(normalizeRewardGrantIntent(reward)).toBe(
      normalizeRewardGrantIntent({
        ...reward,
        label: "Manual quest grant",
        currency: "THB",
        user: "507f1f77bcf86cd799439011",
      }),
    );
  });

  it("creates an Expo Crypto UUID command key", () => {
    expect(createRewardGrantIdempotencyKey()).toMatch(
      /^native-reward:[0-9a-f-]{36}$/,
    );
  });
});

describe("createSecureRewardGrantCommandStore", () => {
  it("restores the same key after the store and component memory restart", async () => {
    const secureStore = fakeSecureStore();
    const createKey = vi.fn().mockReturnValue("native-reward:persisted");

    const beforeRestart = await createSecureRewardGrantCommandStore(
      secureStore,
      { environment: ENVIRONMENT, createKey },
    ).stage("admin-1", reward);
    const afterRestart = await createSecureRewardGrantCommandStore(
      secureStore,
      { environment: ENVIRONMENT, createKey },
    ).stage("admin-1", {
      ...reward,
      label: "Manual quest grant",
      currency: "THB",
      user: "507f1f77bcf86cd799439011",
    });

    expect(afterRestart).toEqual(beforeRestart);
    expect(afterRestart.state).toBe("pending");
    expect(createKey).toHaveBeenCalledTimes(1);
    expect(secureStore.setItemAsync).toHaveBeenCalledTimes(1);
  });

  it("blocks a different reward while the prior outcome is unresolved", async () => {
    const secureStore = fakeSecureStore();
    const store = createSecureRewardGrantCommandStore(secureStore, {
      environment: ENVIRONMENT,
      createKey: () => "native-reward:first",
    });
    await store.stage("admin-1", reward);

    await expect(
      store.stage("admin-1", { ...reward, amount: 76 }),
    ).rejects.toThrow(/unresolved outcome/i);
    expect(secureStore.setItemAsync).toHaveBeenCalledTimes(1);
  });

  it("blocks a different admin from inheriting the unresolved key", async () => {
    const secureStore = fakeSecureStore();
    const store = createSecureRewardGrantCommandStore(secureStore, {
      environment: ENVIRONMENT,
      createKey: () => "native-reward:first",
    });
    await store.stage("admin-1", reward);

    await expect(store.stage("admin-2", reward)).rejects.toThrow(
      /another admin/i,
    );
  });

  it("keeps unresolved commands isolated by canonical API environment", async () => {
    const secureStore = fakeSecureStore();
    const preview = createSecureRewardGrantCommandStore(secureStore, {
      environment: `${ENVIRONMENT}/`,
      createKey: () => "native-reward:preview",
    });
    const development = createSecureRewardGrantCommandStore(secureStore, {
      environment: "https://api-dev.gogocash.co",
      createKey: () => "native-reward:development",
    });

    const previewCommand = await preview.stage("admin-1", reward);
    const developmentCommand = await development.stage("admin-1", reward);

    expect(previewCommand.environment).toBe(ENVIRONMENT);
    expect(developmentCommand.environment).toBe("https://api-dev.gogocash.co");
    if (previewCommand.state !== "pending") throw new Error("expected pending");
    await expect(preview.discardPendingIfMatches(previewCommand)).resolves.toBe(
      true,
    );
    await expect(development.stage("admin-1", reward)).resolves.toEqual(
      developmentCommand,
    );
  });

  it("discards only the exact pending command after an authoritative refusal", async () => {
    const secureStore = fakeSecureStore();
    const store = createSecureRewardGrantCommandStore(secureStore, {
      environment: ENVIRONMENT,
      createKey: () => "native-reward:first",
    });
    const command = await store.stage("admin-1", reward);

    await expect(
      command.state === "pending"
        ? store.discardPendingIfMatches({
            ...command,
            key: "native-reward:stale",
          })
        : Promise.resolve(false),
    ).resolves.toBe(false);
    expect(
      secureStore.data.has(rewardGrantCommandStorageKey(ENVIRONMENT)),
    ).toBe(true);

    if (command.state !== "pending") throw new Error("expected pending");
    await expect(store.discardPendingIfMatches(command)).resolves.toBe(true);
    expect(
      secureStore.data.has(rewardGrantCommandStorageKey(ENVIRONMENT)),
    ).toBe(false);
  });

  it("does not overwrite an unverifiable unresolved command", async () => {
    const secureStore = fakeSecureStore({
      [rewardGrantCommandStorageKey(ENVIRONMENT)]: "{corrupt",
    });
    const store = createSecureRewardGrantCommandStore(secureStore, {
      environment: ENVIRONMENT,
      createKey: () => "native-reward:new",
    });

    await expect(store.stage("admin-1", reward)).rejects.toBeInstanceOf(
      UnresolvedRewardGrantCommandError,
    );
    expect(secureStore.setItemAsync).not.toHaveBeenCalled();
    expect(secureStore.deleteItemAsync).not.toHaveBeenCalled();
  });

  it("atomically promotes pending to a durable confirmed receipt", async () => {
    const secureStore = fakeSecureStore();
    const store = createSecureRewardGrantCommandStore(secureStore, {
      environment: ENVIRONMENT,
      createKey: () => "native-reward:confirmed",
    });
    const pending = await store.stage("admin-1", reward);
    if (pending.state !== "pending") throw new Error("expected pending");

    const confirmed = await store.confirmIfMatches(pending, receipt);
    const afterRestart = await createSecureRewardGrantCommandStore(
      secureStore,
      {
        environment: ENVIRONMENT,
        createKey: () => "native-reward:should-not-be-created",
      },
    ).load("admin-1");

    expect(confirmed).toEqual({
      ...pending,
      state: "confirmed",
      receipt,
    });
    expect(afterRestart).toEqual(confirmed);
  });

  it("never restages a confirmed exact intent for sending", async () => {
    const secureStore = fakeSecureStore();
    const createKey = vi.fn().mockReturnValue("native-reward:once");
    const store = createSecureRewardGrantCommandStore(secureStore, {
      environment: ENVIRONMENT,
      createKey,
    });
    const pending = await store.stage("admin-1", reward);
    if (pending.state !== "pending") throw new Error("expected pending");
    const confirmed = await store.confirmIfMatches(pending, receipt);

    await expect(store.stage("admin-1", reward)).resolves.toEqual(confirmed);
    expect(createKey).toHaveBeenCalledTimes(1);
  });

  it("replaces a confirmed receipt only on an explicit different-intent transition", async () => {
    const secureStore = fakeSecureStore();
    const createKey = vi
      .fn()
      .mockReturnValueOnce("native-reward:first")
      .mockReturnValueOnce("native-reward:second");
    const store = createSecureRewardGrantCommandStore(secureStore, {
      environment: ENVIRONMENT,
      createKey,
    });
    const pending = await store.stage("admin-1", reward);
    if (pending.state !== "pending") throw new Error("expected pending");
    await store.confirmIfMatches(pending, receipt);

    const next = await store.stage("admin-1", { ...reward, amount: 76 });
    expect(next).toMatchObject({
      state: "pending",
      ownerId: "admin-1",
      key: "native-reward:second",
    });
    expect(await store.load("admin-1")).toEqual(next);
  });

  it("does not discard confirmed state and clears it only on exact acknowledgment", async () => {
    const secureStore = fakeSecureStore();
    const store = createSecureRewardGrantCommandStore(secureStore, {
      environment: ENVIRONMENT,
      createKey: () => "native-reward:confirmed",
    });
    const pending = await store.stage("admin-1", reward);
    if (pending.state !== "pending") throw new Error("expected pending");
    const confirmed = await store.confirmIfMatches(pending, receipt);

    await expect(store.discardPendingIfMatches(pending)).resolves.toBe(false);
    await expect(
      store.acknowledgeConfirmedIfMatches({
        ...confirmed,
        receipt: { ...receipt, conversionId: "different" },
      }),
    ).resolves.toBe(false);
    expect(await store.load("admin-1")).toEqual(confirmed);

    await expect(store.acknowledgeConfirmedIfMatches(confirmed)).resolves.toBe(
      true,
    );
    expect(await store.load("admin-1")).toBeNull();
  });
});

describe("resolveRewardGrantCommandStore", () => {
  it("fails closed on web without loading a fallback store", async () => {
    const loadSecureStore = vi.fn();
    await expect(
      resolveRewardGrantCommandStore({
        environment: ENVIRONMENT,
        platformOS: "web",
        loadSecureStore,
      }),
    ).rejects.toBeInstanceOf(RewardGrantCommandStoreUnavailableError);
    expect(loadSecureStore).not.toHaveBeenCalled();
  });

  it("fails closed when the device cannot prove secure storage is available", async () => {
    await expect(
      resolveRewardGrantCommandStore({
        environment: ENVIRONMENT,
        platformOS: "ios",
        loadSecureStore: async () => fakeSecureStore(),
      }),
    ).rejects.toBeInstanceOf(RewardGrantCommandStoreUnavailableError);

    await expect(
      resolveRewardGrantCommandStore({
        environment: ENVIRONMENT,
        platformOS: "ios",
        loadSecureStore: async () => ({
          ...fakeSecureStore(),
          isAvailableAsync: async () => false,
        }),
      }),
    ).rejects.toBeInstanceOf(RewardGrantCommandStoreUnavailableError);
  });
});
