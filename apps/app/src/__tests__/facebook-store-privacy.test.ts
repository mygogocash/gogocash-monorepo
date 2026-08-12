import { describe, expect, it } from "vitest";

// Plain CJS config plugin, imported directly for manifest mutation tests.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require("../../plugins/withFacebookStorePrivacy.js");

type ManifestEntry = { $: Record<string, string> };
type Manifest = {
  $?: Record<string, string>;
  application?: Array<{
    $: Record<string, string>;
    "meta-data"?: ManifestEntry[];
    provider?: ManifestEntry[];
  }>;
  "uses-permission"?: ManifestEntry[];
};

function createManifest(): Manifest {
  return { application: [{ $: { "android:name": ".MainApplication" } }] };
}

describe("Facebook Android store privacy", () => {
  it("pins the Meta SDK even when Facebook login config is intentionally absent", () => {
    const gradle = plugin.pinFacebookAndroidSdkVersion(
      "buildscript { repositories { google() } }",
    );

    expect(gradle).toContain('ext.facebookSdkVersion = "18.2.3"');
    expect(
      plugin
        .pinFacebookAndroidSdkVersion(gradle)
        .match(/ext\.facebookSdkVersion/g),
    ).toHaveLength(1);
  });

  it("force-removes every advertising and Privacy Sandbox permission", () => {
    const manifest = createManifest();

    plugin.applyFacebookStorePrivacyManifest(manifest);

    for (const name of plugin.FACEBOOK_AD_PERMISSIONS as string[]) {
      expect(manifest["uses-permission"]).toContainEqual({
        $: { "android:name": name, "tools:node": "remove" },
      });
    }
    expect(manifest.$?.["xmlns:tools"]).toBe(
      "http://schemas.android.com/tools",
    );
    for (const name of plugin.FACEBOOK_DISABLED_METADATA as string[]) {
      expect(manifest.application?.[0]?.["meta-data"]).toContainEqual({
        $: { "android:name": name, "android:value": "false" },
      });
    }
    expect(manifest.application?.[0]?.provider).toContainEqual({
      $: {
        "android:authorities": "${applicationId}.FacebookInitProvider",
        "android:exported": "false",
        "android:name": "com.facebook.internal.FacebookInitProvider",
        "tools:node": "remove",
      },
    });
  });

  it("overrides an existing dependency permission without duplicates", () => {
    const name = "com.google.android.gms.permission.AD_ID";
    const manifest: Manifest = {
      ...createManifest(),
      "uses-permission": [{ $: { "android:name": name } }],
    };

    plugin.applyFacebookStorePrivacyManifest(manifest);
    plugin.applyFacebookStorePrivacyManifest(manifest);

    expect(
      manifest["uses-permission"]?.filter(
        (permission) => permission.$["android:name"] === name,
      ),
    ).toEqual([{ $: { "android:name": name, "tools:node": "remove" } }]);
  });

  it("overrides enabled Facebook SDK collection flags in every Android build", () => {
    const manifest: Manifest = {
      application: [
        {
          $: { "android:name": ".MainApplication" },
          "meta-data": (plugin.FACEBOOK_DISABLED_METADATA as string[]).map(
            (name) => ({
              $: { "android:name": name, "android:value": "true" },
            }),
          ),
        },
      ],
    };

    plugin.applyFacebookStorePrivacyManifest(manifest);

    expect(manifest.application?.[0]?.["meta-data"]).toEqual(
      (plugin.FACEBOOK_DISABLED_METADATA as string[]).map((name) => ({
        $: { "android:name": name, "android:value": "false" },
      })),
    );
  });

  it("force-removes an existing process-start Facebook initializer", () => {
    const manifest: Manifest = {
      application: [
        {
          $: { "android:name": ".MainApplication" },
          provider: [
            {
              $: {
                "android:authorities": "${applicationId}.FacebookInitProvider",
                "android:exported": "false",
                "android:name": "com.facebook.internal.FacebookInitProvider",
              },
            },
          ],
        },
      ],
    };

    plugin.applyFacebookStorePrivacyManifest(manifest);
    plugin.applyFacebookStorePrivacyManifest(manifest);

    expect(manifest.application?.[0]?.provider).toEqual([
      {
        $: {
          "android:authorities": "${applicationId}.FacebookInitProvider",
          "android:exported": "false",
          "android:name": "com.facebook.internal.FacebookInitProvider",
          "tools:node": "remove",
        },
      },
    ]);
  });
});
