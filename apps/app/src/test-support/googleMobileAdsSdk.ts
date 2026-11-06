import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/**
 * The Google Mobile Ads SDK version a store binary ships on one platform: the
 * value `react-native-google-mobile-ads` pins in its package.json
 * (`sdkVersions.<platform>.googleMobileAds`). Its podspec and build.gradle
 * read that value, so it is what the IPA and the AAB link, as long as nothing
 * in the app pins another version (see `googleMobileAdsSdkOverrides`).
 */
export function bundledGoogleMobileAdsSdkVersion(
  mobileRoot: string,
  platform: "ios" | "android",
): string {
  const requireFromApp = createRequire(path.join(mobileRoot, "package.json"));
  const adsPackage = JSON.parse(
    fs.readFileSync(
      requireFromApp.resolve("react-native-google-mobile-ads/package.json"),
      "utf8",
    ),
  ) as {
    sdkVersions?: Record<string, { googleMobileAds?: string } | undefined>;
  };
  const version = adsPackage.sdkVersions?.[platform]?.googleMobileAds;
  if (!version) {
    throw new Error(
      `react-native-google-mobile-ads/package.json has no sdkVersions.${platform}.googleMobileAds`,
    );
  }
  return version;
}

/**
 * Ways an app-owned build input could link a different ads SDK than
 * `sdkVersions` says: the podspec's `$RNGoogleMobileAdsSDKVersion` override, a
 * direct `Google-Mobile-Ads-SDK` pod (a config plugin or expo-build-properties
 * `extraPods`), or a direct `play-services-ads` Gradle dependency.
 */
const SDK_OVERRIDE_PATTERNS: readonly RegExp[] = [
  /\$RNGoogleMobileAdsSDKVersion/,
  /["']Google-Mobile-Ads-SDK["']/,
  /com\.google\.android\.gms:play-services-ads[:"']/,
];

function filesUnder(dir: string, keep: (file: string) => boolean): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : filesUnder(full, keep);
    }
    return keep(full) ? [full] : [];
  });
}

/**
 * Every app-owned native build input (app.config.js, the config plugins and
 * the local Expo modules' podspecs and Gradle files) that pins the Google
 * Mobile Ads SDK itself, as `relative/path: pattern`. Empty means the store
 * binaries link exactly `bundledGoogleMobileAdsSdkVersion`.
 */
export function googleMobileAdsSdkOverrides(mobileRoot: string): string[] {
  const inputs = [
    path.join(mobileRoot, "app.config.js"),
    ...filesUnder(path.join(mobileRoot, "plugins"), (file) =>
      /\.(?:c|m)?js$/.test(file),
    ),
    ...filesUnder(path.join(mobileRoot, "modules"), (file) =>
      /\.podspec$|\.gradle(?:\.kts)?$/.test(file),
    ),
  ];
  return inputs.flatMap((file) => {
    const source = fs.readFileSync(file, "utf8");
    return SDK_OVERRIDE_PATTERNS.filter((pattern) => pattern.test(source)).map(
      (pattern) => `${path.relative(mobileRoot, file)}: ${pattern.source}`,
    );
  });
}
