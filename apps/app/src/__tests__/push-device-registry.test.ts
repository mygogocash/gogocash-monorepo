import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  getRegisteredPushDevice,
  registerPushDevice,
  resetPushDeviceRegistryForTests,
  unregisterCurrentPushDevice,
  unregisterPushDevice,
} from "@mobile/push/pushDeviceRegistry";

const EXPO_TOKEN = "ExponentPushToken[synthetic]";
const WEB_ENDPOINT = "https://fcm.googleapis.com/fcm/send/synthetic";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function build(overrides: Record<string, unknown> = {}) {
  const post = vi.fn(async () => ({ registered: true, device_id: "device-1" }));
  return {
    post,
    deps: {
      getEnv: () => ({
        apiUrl: "https://api.example.test",
        accountDataSource: "api",
      }),
      getSession: async () => ({ access_token: "token-a", _id: "account-a" }),
      getClient: async () => ({ post }),
      ...overrides,
    },
  };
}

describe("registerPushDevice", () => {
  beforeEach(() => resetPushDeviceRegistryForTests());

  it("given an expo token and a usable session > then it registers pinned to that session", async () => {
    const { post, deps } = build();

    await expect(
      registerPushDevice(
        { transport: "expo", platform: "android", token: EXPO_TOKEN },
        deps as never,
      ),
    ).resolves.toBe(true);

    expect(post).toHaveBeenCalledWith(
      "/notifications/devices",
      { transport: "expo", platform: "android", token: EXPO_TOKEN },
      undefined,
      {
        expectedSessionIdentity: {
          accessToken: "token-a",
          accountId: "account-a",
        },
      },
    );
  });

  it("given a web subscription > then the endpoint becomes the remembered identity", async () => {
    const { deps } = build();

    await registerPushDevice(
      {
        transport: "web",
        platform: "web",
        subscription: {
          endpoint: WEB_ENDPOINT,
          expirationTime: null,
          keys: { p256dh: "synthetic-p256dh", auth: "synthetic-auth" },
        },
      },
      deps as never,
    );

    expect(getRegisteredPushDevice()).toEqual({
      transport: "web",
      token: WEB_ENDPOINT,
    });
  });

  it("given no session > then it skips instead of registering to nobody", async () => {
    const { post, deps } = build({ getSession: async () => null });

    await expect(
      registerPushDevice(
        { transport: "expo", platform: "ios", token: EXPO_TOKEN },
        deps as never,
      ),
    ).resolves.toBe(false);
    expect(post).not.toHaveBeenCalled();
    expect(getRegisteredPushDevice()).toBeNull();
  });

  it("given no api url > then it skips rather than posting a relative path", async () => {
    const { post, deps } = build({
      getEnv: () => ({ apiUrl: "", accountDataSource: "api" }),
    });

    await expect(
      registerPushDevice(
        { transport: "expo", platform: "ios", token: EXPO_TOKEN },
        deps as never,
      ),
    ).resolves.toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it("given no delivery identity for the transport > then it never posts an unusable row", async () => {
    const { post, deps } = build();

    await expect(
      registerPushDevice({ transport: "expo", platform: "ios" }, deps as never),
    ).resolves.toBe(false);
    await expect(
      registerPushDevice({ transport: "web", platform: "web" }, deps as never),
    ).resolves.toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it("given a failing request > then it resolves false and remembers nothing", async () => {
    const post = vi.fn(async () => {
      throw new Error("offline");
    });
    const { deps } = build({ getClient: async () => ({ post }) });

    await expect(
      registerPushDevice(
        { transport: "expo", platform: "ios", token: EXPO_TOKEN },
        deps as never,
      ),
    ).resolves.toBe(false);
    expect(getRegisteredPushDevice()).toBeNull();
  });
});

describe("unregisterPushDevice", () => {
  beforeEach(() => resetPushDeviceRegistryForTests());

  it("given an expo device > then it sends the token under the expo transport", async () => {
    const { post, deps } = build();

    await expect(
      unregisterPushDevice(
        { transport: "expo", token: EXPO_TOKEN },
        deps as never,
      ),
    ).resolves.toBe(true);

    expect(post).toHaveBeenCalledWith(
      "/notifications/devices/unregister",
      { transport: "expo", token: EXPO_TOKEN },
      undefined,
      expect.objectContaining({ expectedSessionIdentity: expect.anything() }),
    );
  });

  it("given a web device > then the endpoint field carries the identity", async () => {
    const { post, deps } = build();

    await unregisterPushDevice(
      { transport: "web", token: WEB_ENDPOINT },
      deps as never,
    );

    expect(post).toHaveBeenCalledWith(
      "/notifications/devices/unregister",
      { transport: "web", endpoint: WEB_ENDPOINT },
      undefined,
      expect.anything(),
    );
  });

  it("given a failed unregister > then the memo is still cleared so sign-out cannot loop", async () => {
    const { deps } = build();
    await registerPushDevice(
      { transport: "expo", platform: "ios", token: EXPO_TOKEN },
      deps as never,
    );

    const failing = build({
      getClient: async () => ({
        post: vi.fn(async () => {
          throw new Error("offline");
        }),
      }),
    });
    await expect(
      unregisterCurrentPushDevice(failing.deps as never),
    ).resolves.toBe(false);
    expect(getRegisteredPushDevice()).toBeNull();
  });
});

describe("unregisterCurrentPushDevice", () => {
  beforeEach(() => resetPushDeviceRegistryForTests());

  it("given a registered device > then sign-out drops it so the next member on this handset cannot receive it", async () => {
    const { post, deps } = build();
    await registerPushDevice(
      { transport: "expo", platform: "android", token: EXPO_TOKEN },
      deps as never,
    );
    post.mockClear();

    await expect(unregisterCurrentPushDevice(deps as never)).resolves.toBe(
      true,
    );
    expect(post).toHaveBeenCalledWith(
      "/notifications/devices/unregister",
      { transport: "expo", token: EXPO_TOKEN },
      undefined,
      expect.anything(),
    );
    expect(getRegisteredPushDevice()).toBeNull();
  });

  it("given nothing registered > then it is a no-op rather than a blind delete", async () => {
    const { post, deps } = build();

    await expect(unregisterCurrentPushDevice(deps as never)).resolves.toBe(
      false,
    );
    expect(post).not.toHaveBeenCalled();
  });
});

describe("sign-out wiring (source-pinned)", () => {
  it("unregisters BEFORE the session is cleared, because the call needs that session", () => {
    const src = fs.readFileSync(
      path.join(mobileRoot, "src/auth/useMobileLogout.ts"),
      "utf8",
    );
    expect(src).toContain("unregisterCurrentPlatformPushDevice");

    const unregisterAt = src.indexOf(
      "await unregisterCurrentPlatformPushDevice()",
    );
    // The CALL site, not the import — an import at the top of the file would
    // make any ordering look correct.
    const clearAt = src.search(/await clearMobileAppSession\(/);
    expect(unregisterAt).toBeGreaterThan(-1);
    expect(clearAt).toBeGreaterThan(-1);
    expect(unregisterAt).toBeLessThan(clearAt);
  });
});
