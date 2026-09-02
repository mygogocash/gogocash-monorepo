import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Plain CJS config plugin — imported directly so the manifest mutations are
// unit-testable without a prebuild.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require("../../plugins/withRewardedAdsAndroid.js");

type ManifestEntry = { $: Record<string, string> };
type Manifest = {
  $?: Record<string, string>;
  application?: Array<{
    $: Record<string, string>;
    "meta-data"?: ManifestEntry[];
  }>;
  "uses-permission"?: ManifestEntry[];
};

function createManifest(): Manifest {
  return { application: [{ $: { "android:name": ".MainApplication" } }] };
}

const SAMPLE_APP_ID = "ca-app-pub-3940256099942544~3347511713";
const PROD_APP_ID = "ca-app-pub-1111111111111111~2222222222";

describe("Android rewarded-ads APPLICATION_ID plugin", () => {
  it("writes the AdMob application id and does not touch Info.plist", () => {
    const source = readFileSync(
      resolve(__dirname, "../../plugins/withRewardedAdsAndroid.js"),
      "utf8",
    );
    expect(source).not.toContain("withInfoPlist");
    expect(source).not.toContain("SKAdNetwork");
    expect(source).not.toContain("NSUserTrackingUsageDescription");

    const appConfig = readFileSync(
      resolve(__dirname, "../../app.config.js"),
      "utf8",
    );
    expect(appConfig).toContain("./plugins/withRewardedAdsAndroid");
    expect(appConfig).not.toMatch(
      /\[["']react-native-google-mobile-ads["']/,
    );
    expect(appConfig).toMatch(/requireAppId:\s*[\s\S]*isStoreAdsBuildProfile/);
    const storeAdsProfiles =
      /const isStoreAdsBuildProfile = \[([\s\S]*?)\]\.includes/.exec(
        appConfig,
      )?.[1] ?? "";
    expect(storeAdsProfiles).toContain('"closedtest"');
    expect(storeAdsProfiles).toContain('"beta"');
    expect(storeAdsProfiles).toContain('"production"');
  });

  it("uses the configured app id and replaces a library placeholder", () => {
    const manifest = createManifest();
    plugin.applyRewardedAdsAndroidManifest(manifest, {
      androidAppId: PROD_APP_ID,
      requireAppId: false,
    });

    expect(manifest.application?.[0]?.["meta-data"]).toContainEqual({
      $: {
        "android:name": "com.google.android.gms.ads.APPLICATION_ID",
        "android:value": PROD_APP_ID,
        "tools:replace": "android:value",
      },
    });
    expect(manifest.application?.[0]?.["meta-data"]).toContainEqual({
      $: {
        "android:name": "com.google.android.gms.ads.DELAY_APP_MEASUREMENT_INIT",
        "android:value": "true",
        "tools:replace": "android:value",
      },
    });
    expect(manifest["uses-permission"]).toContainEqual({
      $: { "android:name": "com.google.android.gms.permission.AD_ID" },
    });
    expect(manifest.$?.["xmlns:tools"]).toBe(
      "http://schemas.android.com/tools",
    );
  });

  it("falls back to Google's sample app id when a non-store build omits the env", () => {
    const manifest = createManifest();
    plugin.applyRewardedAdsAndroidManifest(manifest, {
      androidAppId: "",
      requireAppId: false,
    });

    expect(manifest.application?.[0]?.["meta-data"]).toContainEqual({
      $: {
        "android:name": "com.google.android.gms.ads.APPLICATION_ID",
        "android:value": SAMPLE_APP_ID,
        "tools:replace": "android:value",
      },
    });
  });

  it("clears an app-wide AD_ID strip so AdMob can merge the permission", () => {
    const manifest: Manifest = {
      ...createManifest(),
      "uses-permission": [
        {
          $: {
            "android:name": "com.google.android.gms.permission.AD_ID",
            "tools:node": "remove",
          },
        },
      ],
    };

    plugin.applyRewardedAdsAndroidManifest(manifest, {
      androidAppId: PROD_APP_ID,
      requireAppId: true,
    });

    expect(
      manifest["uses-permission"]?.filter(
        (permission) =>
          permission.$["android:name"] ===
          "com.google.android.gms.permission.AD_ID",
      ),
    ).toEqual([
      { $: { "android:name": "com.google.android.gms.permission.AD_ID" } },
    ]);
  });

  it("fails closed on a production profile without a real app id", () => {
    expect(() =>
      plugin.applyRewardedAdsAndroidManifest(createManifest(), {
        androidAppId: "",
        requireAppId: true,
      }),
    ).toThrow(/EXPO_PUBLIC_ADMOB_ANDROID_APP_ID/);
  });
});
