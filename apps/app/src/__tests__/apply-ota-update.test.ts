import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LAUNCH_INTRO_HARD_CAP_MS } from "@mobile/launch/launchContract";
import {
  claimLaunchOverlay,
  markLaunchDone,
  resetLaunchStoreForTests,
  waitForLaunchOverlayDone,
} from "@mobile/launch/launchStore";
import {
  applyOtaUpdateIfAvailable,
  type OtaUpdateDeps,
} from "@mobile/updates/applyOtaUpdateIfAvailable";

const updateNotAvailable = {
  isAvailable: false,
  isRollBackToEmbedded: false,
  manifest: undefined,
  reason: "noUpdateAvailableOnServer",
};

const updateAvailable = {
  isAvailable: true,
  isRollBackToEmbedded: false,
  manifest: {
    id: "test-update",
    commitTime: 1_735_689_600_000,
    assets: [],
  },
  reason: undefined,
};

const fetchSuccess = {
  isNew: true,
  isRollBackToEmbedded: false,
  manifest: {
    id: "test-update",
    commitTime: 1_735_689_600_000,
    assets: [],
  },
};

function createDeps(overrides: Partial<OtaUpdateDeps> = {}): OtaUpdateDeps {
  return {
    checkForUpdateAsync: vi.fn(
      async () => updateNotAvailable,
    ) as OtaUpdateDeps["checkForUpdateAsync"],
    fetchUpdateAsync: vi.fn(async () => fetchSuccess) as OtaUpdateDeps["fetchUpdateAsync"],
    reloadAsync: vi.fn(async () => undefined),
    isEnabled: true,
    platformOs: "android",
    updateChannel: "staging",
    ...overrides,
  };
}

describe("applyOtaUpdateIfAvailable", () => {
  it("applyOtaUpdateIfAvailable > given web platform > then skips without checking", async () => {
    const deps = createDeps({ platformOs: "web" });

    await expect(applyOtaUpdateIfAvailable(deps)).resolves.toBe("skipped");
    expect(deps.checkForUpdateAsync).not.toHaveBeenCalled();
  });

  it("applyOtaUpdateIfAvailable > given updates disabled > then skips without checking", async () => {
    const deps = createDeps({ isEnabled: false });

    await expect(applyOtaUpdateIfAvailable(deps)).resolves.toBe("skipped");
    expect(deps.checkForUpdateAsync).not.toHaveBeenCalled();
  });

  it("applyOtaUpdateIfAvailable > given no pending update > then returns none", async () => {
    const deps = createDeps();

    await expect(applyOtaUpdateIfAvailable(deps)).resolves.toBe("none");
    expect(deps.fetchUpdateAsync).not.toHaveBeenCalled();
    expect(deps.reloadAsync).not.toHaveBeenCalled();
  });

  it("applyOtaUpdateIfAvailable > given pending update > then fetches and reloads", async () => {
    const deps = createDeps({
      checkForUpdateAsync: vi.fn(
        async () => updateAvailable,
      ) as OtaUpdateDeps["checkForUpdateAsync"],
    });

    await expect(applyOtaUpdateIfAvailable(deps)).resolves.toBe("reloaded");
    expect(deps.fetchUpdateAsync).toHaveBeenCalledOnce();
    expect(deps.reloadAsync).toHaveBeenCalledOnce();
  });

  // #2995: the dApp Store lanes have no EAS branch and must never take a
  // Play-oriented OTA. checkAutomatically NEVER stops only expo-updates' own
  // launch check; this hook calls checkForUpdateAsync itself.
  it.each(["production-dappstore", "dappstore-devnet"])(
    "applyOtaUpdateIfAvailable > given the %s channel > then skips without checking, even with an update pending",
    async (updateChannel) => {
      const deps = createDeps({
        updateChannel,
        checkForUpdateAsync: vi.fn(
          async () => updateAvailable,
        ) as OtaUpdateDeps["checkForUpdateAsync"],
      });

      await expect(applyOtaUpdateIfAvailable(deps)).resolves.toBe("skipped");
      expect(deps.checkForUpdateAsync).not.toHaveBeenCalled();
      expect(deps.fetchUpdateAsync).not.toHaveBeenCalled();
      expect(deps.reloadAsync).not.toHaveBeenCalled();
    },
  );

  it.each(["production", "staging", undefined])(
    "applyOtaUpdateIfAvailable > given the %s channel > then still checks and reloads",
    async (updateChannel) => {
      const deps = createDeps({
        updateChannel,
        checkForUpdateAsync: vi.fn(
          async () => updateAvailable,
        ) as OtaUpdateDeps["checkForUpdateAsync"],
      });

      await expect(applyOtaUpdateIfAvailable(deps)).resolves.toBe("reloaded");
      expect(deps.checkForUpdateAsync).toHaveBeenCalledOnce();
    },
  );

  it("useOtaUpdateOnLaunch passes the native update channel", () => {
    const source = fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "../updates/useOtaUpdateOnLaunch.ts"),
      "utf8",
    );
    expect(source).toContain("updateChannel: readNativeUpdateChannel()");
    expect(source).toContain('from "@mobile/config/distributionChannel"');
  });

  it("applyOtaUpdateIfAvailable > given check throws > then skips without crashing", async () => {
    const deps = createDeps({
      checkForUpdateAsync: vi.fn(async () => {
        throw new Error("offline");
      }) as OtaUpdateDeps["checkForUpdateAsync"],
    });

    await expect(applyOtaUpdateIfAvailable(deps)).resolves.toBe("skipped");
    expect(deps.fetchUpdateAsync).not.toHaveBeenCalled();
  });
});

/*
 * Launch V2, owner decision 8: a fresh store install often finds an OTA on its
 * very first launch — mid-intro. `reloadAsync()` would cut the intro and replay
 * the launch, so the reload is held until the overlay has gone, bounded by the
 * intro's 2.2 s hard cap. The update itself is never dropped.
 */
describe("applyOtaUpdateIfAvailable > reload hold (Launch V2)", () => {
  afterEach(() => {
    resetLaunchStoreForTests();
    vi.useRealTimers();
  });

  function pendingUpdate(overrides: Partial<OtaUpdateDeps> = {}) {
    return createDeps({
      checkForUpdateAsync: vi.fn(
        async () => updateAvailable,
      ) as OtaUpdateDeps["checkForUpdateAsync"],
      ...overrides,
    });
  }

  it("given a hold > then the update is fetched at once but reloadAsync waits for it", async () => {
    let release!: () => void;
    const deps = pendingUpdate({
      waitBeforeReload: () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    });

    const result = applyOtaUpdateIfAvailable(deps);
    await vi.waitFor(() => expect(deps.fetchUpdateAsync).toHaveBeenCalledOnce());
    expect(deps.reloadAsync).not.toHaveBeenCalled();

    release();
    await expect(result).resolves.toBe("reloaded");
    expect(deps.reloadAsync).toHaveBeenCalledOnce();
  });

  it("given a hold that fails > then it reloads anyway — never lose the update", async () => {
    const deps = pendingUpdate({
      waitBeforeReload: async () => {
        throw new Error("store gone");
      },
    });
    await expect(applyOtaUpdateIfAvailable(deps)).resolves.toBe("reloaded");
    expect(deps.reloadAsync).toHaveBeenCalledOnce();
  });

  it("given no update > then the hold is never consulted", async () => {
    const waitBeforeReload = vi.fn(async () => {});
    await applyOtaUpdateIfAvailable(createDeps({ waitBeforeReload }));
    expect(waitBeforeReload).not.toHaveBeenCalled();
  });

  it("with the launch store > reloads the moment the overlay is done", async () => {
    vi.useFakeTimers();
    claimLaunchOverlay();
    const deps = pendingUpdate({
      waitBeforeReload: async () => {
        await waitForLaunchOverlayDone(LAUNCH_INTRO_HARD_CAP_MS);
      },
    });
    const result = applyOtaUpdateIfAvailable(deps);
    await vi.advanceTimersByTimeAsync(900);
    expect(deps.reloadAsync).not.toHaveBeenCalled();
    markLaunchDone();
    await expect(result).resolves.toBe("reloaded");
  });

  it("with the launch store > reloads at the 2.2 s bound if the overlay is still up", async () => {
    vi.useFakeTimers();
    claimLaunchOverlay();
    const deps = pendingUpdate({
      waitBeforeReload: async () => {
        await waitForLaunchOverlayDone(LAUNCH_INTRO_HARD_CAP_MS);
      },
    });
    const result = applyOtaUpdateIfAvailable(deps);
    await vi.advanceTimersByTimeAsync(LAUNCH_INTRO_HARD_CAP_MS - 1);
    expect(deps.reloadAsync).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe("reloaded");
  });

  it("useOtaUpdateOnLaunch wires the hold to the launch overlay", () => {
    const source = fs.readFileSync(
      path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        "../updates/useOtaUpdateOnLaunch.ts",
      ),
      "utf8",
    );
    expect(source).toContain("waitForLaunchOverlayDone(LAUNCH_INTRO_HARD_CAP_MS)");
  });
});
