import {
  RewardedAdError,
  type RewardedAdConfiguration,
  type RewardedAdOutcome,
  type RewardedAdPlatformClient,
  type RewardedAdShowGuard,
} from "./rewardedAdClient.types";

export type RewardedAdSession = {
  load(): Promise<void>;
  show(): Promise<"earned" | "dismissed">;
};

export type RewardedAdSdkAdapter = {
  initialize(options: { nonPersonalised: boolean }): Promise<void>;
  createSession(adUnitId: string): RewardedAdSession;
};

export type LoadRewardedAdSdk = () => Promise<RewardedAdSdkAdapter>;

async function defaultLoadRewardedAdSdk(): Promise<RewardedAdSdkAdapter> {
  // The AdMob native module is added only after Play "Contains ads: Yes"
  // (#2308) and the AD_ID strip (#2309). Until then Android reports capable
  // but refuses to configure, so a flipped JS flag cannot play an ad.
  throw new RewardedAdError(
    "not_configured",
    "The rewarded-ad SDK is not installed on this Android build.",
  );
}

export function createRewardedAdPlatformClient(
  loadSdk: LoadRewardedAdSdk = defaultLoadRewardedAdSdk,
): RewardedAdPlatformClient {
  let adapter: RewardedAdSdkAdapter | null = null;
  let session: RewardedAdSession | null = null;
  let loaded = false;
  let adUnitId: string | null = null;
  let userId: string | null = null;
  let nonPersonalised = true;
  let configurationQueue = Promise.resolve();
  let pendingConfigurations = 0;
  let operation: Promise<unknown> | null = null;

  const requireConfigured = (): RewardedAdSdkAdapter => {
    if (!adapter || !adUnitId || !userId) {
      throw new RewardedAdError(
        "not_configured",
        "Rewarded ads must be configured before load or show.",
      );
    }
    return adapter;
  };

  const runOperation = <T>(work: () => Promise<T>): Promise<T> => {
    if (operation || pendingConfigurations > 0) {
      return Promise.reject(
        new RewardedAdError(
          "operation_in_progress",
          "Another rewarded-ad operation is already in progress.",
        ),
      );
    }
    const pending = work().finally(() => {
      if (operation === pending) operation = null;
    });
    operation = pending;
    return pending;
  };

  const configureInternal = async (config: RewardedAdConfiguration) => {
    if (operation) {
      throw new RewardedAdError(
        "operation_in_progress",
        "Rewarded ads cannot change configuration during an operation.",
      );
    }
    const unitId = config.adUnitId.trim();
    const nextUserId = config.userId.trim();
    if (!unitId || !nextUserId) {
      throw new RewardedAdError(
        "not_configured",
        "Rewarded ads need an ad unit id and a signed-in user.",
      );
    }
    if (!adapter) {
      adapter = await loadSdk();
      await adapter.initialize({ nonPersonalised: config.nonPersonalised });
    }
    adUnitId = unitId;
    userId = nextUserId;
    nonPersonalised = config.nonPersonalised;
    session = null;
    loaded = false;
    void nonPersonalised;
  };

  return {
    supportsRewardedAd: true,

    configure(config) {
      if (operation) {
        return Promise.reject(
          new RewardedAdError(
            "operation_in_progress",
            "Rewarded ads cannot change configuration during an operation.",
          ),
        );
      }
      pendingConfigurations += 1;
      const configured = configurationQueue.then(() =>
        configureInternal(config),
      );
      const settled = configured.finally(() => {
        pendingConfigurations -= 1;
      });
      configurationQueue = settled.then(
        () => undefined,
        () => undefined,
      );
      return settled;
    },

    load() {
      return runOperation(async () => {
        const configured = requireConfigured();
        const next = configured.createSession(adUnitId!);
        try {
          await next.load();
        } catch (error) {
          if (error instanceof RewardedAdError) throw error;
          throw new RewardedAdError(
            "load_failed",
            "The rewarded ad failed to load.",
            { cause: error },
          );
        }
        session = next;
        loaded = true;
      });
    },

    show(guard: RewardedAdShowGuard) {
      return runOperation(async () => {
        requireConfigured();
        if (!session || !loaded) {
          throw new RewardedAdError(
            "not_configured",
            "Rewarded ads must load before show.",
          );
        }
        if (userId !== guard.expectedUserId.trim()) {
          throw new RewardedAdError(
            "not_configured",
            "Rewarded-ad user changed before show.",
          );
        }
        if (!guard.permitId.trim()) {
          throw new RewardedAdError(
            "not_configured",
            "Rewarded ads require a server permit before show.",
          );
        }
        let result: "earned" | "dismissed";
        try {
          result = await session.show();
        } catch (error) {
          if (error instanceof RewardedAdError) throw error;
          throw new RewardedAdError(
            "load_failed",
            "The rewarded ad failed to show.",
            { cause: error },
          );
        }
        loaded = false;
        session = null;
        if (result === "dismissed") {
          return { outcome: "dismissed_early" } satisfies RewardedAdOutcome;
        }
        return {
          outcome: "rewarded",
          grantId: guard.permitId,
        } satisfies RewardedAdOutcome;
      });
    },
  };
}

export const rewardedAdPlatformClient = createRewardedAdPlatformClient();
