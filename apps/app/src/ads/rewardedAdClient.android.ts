import { createGoogleMobileAdsAdapter } from "./rewardedAdGoogleAdapter.android";
import {
  RewardedAdError,
  type RewardedAdConfiguration,
  type RewardedAdLoadRequest,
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
  createSession(input: {
    adUnitId: string;
    userId: string;
    permitId: string;
    nonPersonalised: boolean;
  }): RewardedAdSession;
};

export type LoadRewardedAdSdk = () => Promise<RewardedAdSdkAdapter>;

async function defaultLoadRewardedAdSdk(): Promise<RewardedAdSdkAdapter> {
  const module = await import("react-native-google-mobile-ads");
  return createGoogleMobileAdsAdapter(module);
}

export function createRewardedAdPlatformClient(
  loadSdk: LoadRewardedAdSdk = defaultLoadRewardedAdSdk,
): RewardedAdPlatformClient {
  let adapter: RewardedAdSdkAdapter | null = null;
  let session: RewardedAdSession | null = null;
  let loaded = false;
  let loadedPermitId: string | null = null;
  let adUnitId: string | null = null;
  let userId: string | null = null;
  let nonPersonalised = true;
  let configurationQueue = Promise.resolve();
  let pendingConfigurations = 0;
  let operation: Promise<unknown> | null = null;

  const requireConfigured = () => {
    if (!adapter || !adUnitId || !userId) {
      throw new RewardedAdError(
        "not_configured",
        "Rewarded ads must be configured before load or show.",
      );
    }
    return {
      adapter,
      adUnitId,
      userId,
    };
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
      const next = await loadSdk();
      await next.initialize({ nonPersonalised: config.nonPersonalised });
      adapter = next;
    }
    adUnitId = unitId;
    userId = nextUserId;
    nonPersonalised = config.nonPersonalised;
    session = null;
    loaded = false;
    loadedPermitId = null;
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

    load(request: RewardedAdLoadRequest) {
      return runOperation(async () => {
        const configured = requireConfigured();
        const permitId = request.permitId.trim();
        if (!permitId) {
          throw new RewardedAdError(
            "not_configured",
            "Rewarded ads require a server permit before load.",
          );
        }
        const next = configured.adapter.createSession({
          adUnitId: configured.adUnitId,
          userId: configured.userId,
          permitId,
          nonPersonalised,
        });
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
        loadedPermitId = permitId;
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
        const showPermitId = guard.permitId.trim();
        if (!showPermitId || showPermitId !== loadedPermitId) {
          throw new RewardedAdError(
            "not_configured",
            "Rewarded ads require the loaded server permit before show.",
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
        } finally {
          loaded = false;
          loadedPermitId = null;
          session = null;
        }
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
