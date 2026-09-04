import { RewardedAdError } from "./rewardedAdClient.types";

export type GoogleMobileAdsSdk = typeof import("react-native-google-mobile-ads");

export type GoogleRewardedAdSessionInput = {
  adUnitId: string;
  userId: string;
  permitId: string;
  nonPersonalised: boolean;
};

function isNoFill(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? error.code : undefined;
  const message =
    "message" in error && typeof error.message === "string"
      ? error.message
      : "";
  const codeText = typeof code === "string" ? code : String(code ?? "");
  return (
    code === 3 ||
    code === "3" ||
    /no[- ]fill/i.test(codeText) ||
    /no[- ]fill/i.test(message)
  );
}

function toLoadError(error: unknown): RewardedAdError {
  if (error instanceof RewardedAdError) return error;
  if (isNoFill(error)) {
    return new RewardedAdError("no_fill", "No ad returned.", { cause: error });
  }
  return new RewardedAdError("load_failed", "The rewarded ad failed to load.", {
    cause: error,
  });
}

export function createGoogleMobileAdsAdapter(sdk: GoogleMobileAdsSdk) {
  return {
    async initialize(_options: { nonPersonalised: boolean }) {
      const ads = sdk.default();
      await ads.setRequestConfiguration({
        maxAdContentRating: sdk.MaxAdContentRating.MA,
        tagForChildDirectedTreatment: false,
        tagForUnderAgeOfConsent: false,
      });
      await ads.initialize();
    },

    createSession(input: GoogleRewardedAdSessionInput) {
      const ad = sdk.RewardedAd.createForAdRequest(input.adUnitId, {
        requestNonPersonalizedAdsOnly: true,
        serverSideVerificationOptions: {
          userId: input.userId,
          customData: input.permitId,
        },
      });

      return {
        load() {
          return new Promise<void>((resolve, reject) => {
            let settled = false;
            const finish = (error?: unknown) => {
              if (settled) return;
              settled = true;
              unsubscribeLoaded();
              unsubscribeError();
              if (error) reject(toLoadError(error));
              else resolve();
            };
            const unsubscribeLoaded = ad.addAdEventListener(
              sdk.RewardedAdEventType.LOADED,
              () => finish(),
            );
            const unsubscribeError = ad.addAdEventListener(
              sdk.AdEventType.ERROR,
              (error) => finish(error),
            );
            ad.load();
          });
        },

        show() {
          return new Promise<"earned" | "dismissed">((resolve, reject) => {
            let earned = false;
            let settled = false;
            const finish = (error?: unknown) => {
              if (settled) return;
              settled = true;
              unsubscribeEarned();
              unsubscribeClosed();
              unsubscribeError();
              if (error) {
                reject(
                  new RewardedAdError(
                    "load_failed",
                    "The rewarded ad failed to show.",
                    { cause: error },
                  ),
                );
                return;
              }
              resolve(earned ? "earned" : "dismissed");
            };
            const unsubscribeEarned = ad.addAdEventListener(
              sdk.RewardedAdEventType.EARNED_REWARD,
              () => {
                earned = true;
              },
            );
            const unsubscribeClosed = ad.addAdEventListener(
              sdk.AdEventType.CLOSED,
              () => finish(),
            );
            const unsubscribeError = ad.addAdEventListener(
              sdk.AdEventType.ERROR,
              (error) => finish(error),
            );
            try {
              void ad.show().catch((error) => finish(error));
            } catch (error) {
              finish(error);
            }
          });
        },
      };
    },
  };
}
