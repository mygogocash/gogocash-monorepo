import { describe, expect, it, vi } from "vitest";

import {
  completePushOptIn,
  disablePushOptIn,
  type PushRegistrationOutcome,
} from "@mobile/push/pushOptIn";

const compensation = () => ({
  readPreference: vi.fn(async () => false),
  unregister: vi.fn(async () => true),
  ensurePreferenceDisabled: vi.fn(async () => true),
});

describe("completePushOptIn", () => {
  it.each(["registered", "already-granted-registered"] as const)(
    "persists push_enabled only after registration reports %s",
    async (registration) => {
      const updatePreference = vi.fn(async () => true);

      await expect(
        completePushOptIn({
          register: async () => registration,
          updatePreference,
          ...compensation(),
        }),
      ).resolves.toBe("enabled");

      expect(updatePreference).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["denied", "denied"],
    ["unsupported", "unsupported"],
    ["disabled", "disabled"],
    ["failed", "retry"],
  ] as const)(
    "given registration reports %s > leaves the preference off and returns %s",
    async (registration, expected) => {
      const updatePreference = vi.fn(async () => true);

      await expect(
        completePushOptIn({
          register: async () => registration as PushRegistrationOutcome,
          updatePreference,
          ...compensation(),
        }),
      ).resolves.toBe(expected);

      expect(updatePreference).not.toHaveBeenCalled();
    },
  );

  it("reports retry without throwing when registration fails unexpectedly", async () => {
    await expect(
      completePushOptIn({
        register: async () => {
          throw new Error("platform failure");
        },
        updatePreference: vi.fn(async () => true),
        ...compensation(),
      }),
    ).resolves.toBe("retry");
  });

  it("reports retry when the preference write fails or is not confirmed", async () => {
    await expect(
      completePushOptIn({
        register: async () => "registered",
        updatePreference: async () => false,
        ...compensation(),
      }),
    ).resolves.toBe("retry");

    await expect(
      completePushOptIn({
        register: async () => "registered",
        updatePreference: async () => {
          throw new Error("network");
        },
        ...compensation(),
      }),
    ).resolves.toBe("retry");
  });

  it("treats a lost PATCH response as enabled when read-back proves commit", async () => {
    const unregister = vi.fn(async () => true);
    const ensurePreferenceDisabled = vi.fn(async () => true);

    await expect(
      completePushOptIn({
        register: async () => "registered",
        updatePreference: async () => {
          throw new Error("response lost");
        },
        readPreference: async () => true,
        unregister,
        ensurePreferenceDisabled,
      }),
    ).resolves.toBe("enabled");
    expect(unregister).not.toHaveBeenCalled();
    expect(ensurePreferenceDisabled).not.toHaveBeenCalled();
  });

  it("compensates a pre-commit failure by unregistering before forcing preference off", async () => {
    const order: string[] = [];

    await expect(
      completePushOptIn({
        register: async () => "registered",
        updatePreference: async () => {
          throw new Error("not committed");
        },
        readPreference: async () => false,
        unregister: async () => {
          order.push("unregister");
          return true;
        },
        ensurePreferenceDisabled: async () => {
          order.push("preference-off");
          return true;
        },
      }),
    ).resolves.toBe("retry");
    expect(order).toEqual(["unregister", "preference-off"]);
  });
});

describe("disablePushOptIn", () => {
  it("reports disabled only after the server confirms the opt-out", async () => {
    const updatePreference = vi.fn(async () => false);

    await expect(disablePushOptIn(updatePreference)).resolves.toBe("disabled");
    expect(updatePreference).toHaveBeenCalledTimes(1);
  });

  it("reports retry without throwing when the opt-out cannot be confirmed", async () => {
    await expect(
      disablePushOptIn(async () => {
        throw new Error("network");
      }),
    ).resolves.toBe("retry");
  });
});
