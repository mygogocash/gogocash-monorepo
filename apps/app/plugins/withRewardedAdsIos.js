// iOS AdMob Info.plist: GADApplicationIdentifier, delayed measurement, ATT
// usage string, and SKAdNetworkItems. Android stays on withRewardedAdsAndroid.
// Do not register the vendor Expo plugin — it would duplicate Android metadata
// and has no production fail-closed sample fallback.

const { createRunOncePlugin, withInfoPlist } = require("@expo/config-plugins");

const GOOGLE_SAMPLE_IOS_APP_ID = "ca-app-pub-3940256099942544~1458002511";

const USER_TRACKING_USAGE_DESCRIPTION =
  "GoGoCash uses your advertising identifier to show and measure rewarded video ads.";

// invertase/react-native-google-mobile-ads docs list (Google + buyer IDs).
const SK_AD_NETWORK_IDENTIFIERS = [
  "cstr6suwn9.skadnetwork",
  "4fzdc2evr5.skadnetwork",
  "2fnua5tdw4.skadnetwork",
  "ydx93a7ass.skadnetwork",
  "p78axxw29g.skadnetwork",
  "v72qych5uu.skadnetwork",
  "ludvb6z3bs.skadnetwork",
  "cp8zw746q7.skadnetwork",
  "3sh42y64q3.skadnetwork",
  "c6k4g5qg8m.skadnetwork",
  "s39g8k73mm.skadnetwork",
  "wg4vff78zm.skadnetwork",
  "3qy4746246.skadnetwork",
  "f38h382jlk.skadnetwork",
  "hs6bdukanm.skadnetwork",
  "mlmmfzh3r3.skadnetwork",
  "v4nxqhlyqp.skadnetwork",
  "wzmmz9fp6w.skadnetwork",
  "su67r6k2v3.skadnetwork",
  "yclnxrl5pm.skadnetwork",
  "t38b2kh725.skadnetwork",
  "7ug5zh24hu.skadnetwork",
  "gta9lk7p23.skadnetwork",
  "vutu7akeur.skadnetwork",
  "y5ghdn5j9k.skadnetwork",
  "v9wttpbfk9.skadnetwork",
  "n38lu8286q.skadnetwork",
  "47vhws6wlr.skadnetwork",
  "kbd757ywx3.skadnetwork",
  "9t245vhmpl.skadnetwork",
  "a2p9lx4jpn.skadnetwork",
  "22mmun2rn5.skadnetwork",
  "44jx6755aq.skadnetwork",
  "k674qkevps.skadnetwork",
  "4468km3ulz.skadnetwork",
  "2u9pt9hc89.skadnetwork",
  "8s468mfl3y.skadnetwork",
  "klf5c3l5u5.skadnetwork",
  "ppxm28t8ap.skadnetwork",
  "kbmxgpxpgc.skadnetwork",
  "uw77j35x4d.skadnetwork",
  "578prtvx9j.skadnetwork",
  "4dzt52r2t5.skadnetwork",
  "tl55sbb4fm.skadnetwork",
  "c3frkrj4fj.skadnetwork",
  "e5fvkxwrpn.skadnetwork",
  "8c4e2ghe7u.skadnetwork",
  "3rd42ekr43.skadnetwork",
  "97r2b46745.skadnetwork",
  "3qcr597p9d.skadnetwork",
];

function applyRewardedAdsIosInfoPlist(
  plist,
  { iosAppId = "", requireAppId = false } = {},
) {
  const configured = typeof iosAppId === "string" ? iosAppId.trim() : "";
  if (!configured && requireAppId) {
    throw new Error(
      "EXPO_PUBLIC_ADMOB_IOS_APP_ID is required for production iOS ads builds",
    );
  }
  const next = { ...plist };
  next.GADApplicationIdentifier = configured || GOOGLE_SAMPLE_IOS_APP_ID;
  next.GADDelayAppMeasurementInit = true;
  next.NSUserTrackingUsageDescription = USER_TRACKING_USAGE_DESCRIPTION;
  const existing = Array.isArray(next.SKAdNetworkItems)
    ? next.SKAdNetworkItems
    : [];
  const existingIds = new Set(
    existing.map((item) => item?.SKAdNetworkIdentifier).filter(Boolean),
  );
  next.SKAdNetworkItems = [
    ...existing,
    ...SK_AD_NETWORK_IDENTIFIERS.filter((id) => !existingIds.has(id)).map(
      (SKAdNetworkIdentifier) => ({ SKAdNetworkIdentifier }),
    ),
  ];
  return next;
}

function withRewardedAdsIos(config, props = {}) {
  return withInfoPlist(config, (cfg) => {
    cfg.modResults = applyRewardedAdsIosInfoPlist(cfg.modResults, props);
    return cfg;
  });
}

module.exports = createRunOncePlugin(
  withRewardedAdsIos,
  "withRewardedAdsIos",
  "1.0.0",
);
module.exports.applyRewardedAdsIosInfoPlist = applyRewardedAdsIosInfoPlist;
module.exports.GOOGLE_SAMPLE_IOS_APP_ID = GOOGLE_SAMPLE_IOS_APP_ID;
module.exports.USER_TRACKING_USAGE_DESCRIPTION = USER_TRACKING_USAGE_DESCRIPTION;
module.exports.SK_AD_NETWORK_IDENTIFIERS = SK_AD_NETWORK_IDENTIFIERS;
