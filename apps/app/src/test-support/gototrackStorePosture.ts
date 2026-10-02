/**
 * Single source of truth for the GoGoTrack posture of store-distributed builds.
 *
 * GoGoTrack automatic detection requires android.permission.PACKAGE_USAGE_STATS.
 * Play will not accept that permission on the strength of a code change: it
 * needs a Data safety answer declaring app-usage collection, a restricted
 * permission declaration, a foreground-service special-use declaration,
 * prominent in-app disclosure and a demo video (#2215). Those are Play Console
 * filings, so flipping this constant is never a code-only change.
 *
 * Every store-profile pin and every store-kit document assertion derives from
 * this constant. Flip it and the document expectations invert with it, so the
 * specs stay red until the paste-ready kit is rewritten to match: the flag and
 * the filed posture cannot drift apart in either direction.
 *
 * Before #2215 these pins were nine independent hardcoded "0" literals spread
 * across four spec files, with the document coupling living in only two of
 * them. A mechanical find-and-replace of the literals turned the suite green
 * while the store kit still denied collection — which is precisely the false
 * filing the pins existed to prevent.
 */
export type StoreGototrackFlag = "0" | "1";

export const STORE_GOTOTRACK_FLAG: StoreGototrackFlag = "0";

// Read through String() on purpose. TypeScript narrows a const union down to
// its initializer literal, so a direct `=== "1"` is a TS2367 "no overlap"
// compile error — on the one edit this module exists to make.
export const GOTOTRACK_ON_IN_STORE_BUILDS: boolean =
  String(STORE_GOTOTRACK_FLAG) === "1";

/**
 * eas.json build profiles whose artifacts can reach a Play or App Store track,
 * plus the Solana dApp Store listing build (production-dappstore, #2995).
 * Each must carry STORE_GOTOTRACK_FLAG, whether it sets the value itself or
 * inherits it through `extends`.
 */
export const STORE_GOTOTRACK_PROFILES = [
  "production",
  "production-closed",
  "production-gogopass",
  "production-push-internal",
  "closedtest",
  "beta",
  "staging-gogopass",
  "production-dappstore",
] as const;

/**
 * Profiles that deliberately run GoGoTrack ON.
 *
 * These are internal-distribution only, so EAS emits an APK and Play tracks
 * reject APK uploads. That distribution type is the ONLY thing keeping a
 * usage-stats build off a store track, so it is asserted rather than assumed:
 * `preview` in particular leaves EXPO_PUBLIC_ENABLE_GOTOTRACK unset, and
 * app.config.js defaults an unset flag to "1" for any non-production profile,
 * so `preview` arms PACKAGE_USAGE_STATS while still holding a submit entry.
 */
export const GOTOTRACK_ON_INTERNAL_PROFILES = ["gototrack", "preview"] as const;

type StoreDocExpectations = {
  required: RegExp[];
  forbidden: RegExp[];
};

/**
 * What the paste-ready store kit must, and must not, say for the current
 * posture. Derived from STORE_GOTOTRACK_FLAG so the docs cannot contradict the
 * shipped binary in either direction.
 */
export const storeDocExpectations = (): StoreDocExpectations =>
  GOTOTRACK_ON_IN_STORE_BUILDS
    ? {
        required: [
          /PACKAGE_USAGE_STATS/,
          /restricted permission/i,
          /special use/i,
          /prominent disclosure/i,
        ],
        // If the binary ships the permission, the kit must never claim it is absent.
        forbidden: [/PACKAGE_USAGE_STATS.*(?:not|no|absent)/i],
      }
    : {
        required: [
          /GoGoTrack.*(?:not|off|disabled|do not)/i,
          /PACKAGE_USAGE_STATS.*(?:not|no|absent)/i,
        ],
        forbidden: [],
      };
