import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const requireFromTest = createRequire(import.meta.url);

// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require("../../plugins/withPlayAndroidWindow.js") as {
  applyPlayAndroidManifest: (manifest: AndroidManifest) => AndroidManifest;
  applyPlayGradleProperties: (
    props: GradleProperty[],
  ) => GradleProperty[];
  applyPlayMainActivity: (contents: string, language: "java" | "kt") => string;
  applyPlayAppBuildGradle: (contents: string) => string;
  applyPlayStyles: (styles: StylesXml) => StylesXml;
  EDGE_TO_EDGE_GRADLE_KEYS: readonly string[];
  ACTIVITY_ARTIFACT: string;
};

type ManifestAttrs = Record<string, string>;
type AndroidManifest = {
  manifest?: {
    application?: Array<{
      $?: ManifestAttrs;
      activity?: Array<{
        $?: ManifestAttrs;
        "intent-filter"?: unknown[];
      }>;
    }>;
  };
};
type GradleProperty =
  | { type: "property"; key: string; value: string }
  | { type: "comment"; value: string };
type StylesXml = {
  resources?: {
    style?: Array<{
      $?: { name?: string; parent?: string };
      item?: Array<{ $?: { name?: string }; _?: string }>;
    }>;
  };
};

function sampleManifest(): AndroidManifest {
  return {
    manifest: {
      application: [
        {
          $: { "android:name": ".MainApplication" },
          activity: [
            {
              $: {
                "android:name": ".MainActivity",
                "android:screenOrientation": "portrait",
                "android:windowSoftInputMode": "adjustPan",
                "android:maxAspectRatio": "2.4",
              },
              "intent-filter": [
                {
                  action: [
                    { $: { "android:name": "android.intent.action.MAIN" } },
                  ],
                  category: [
                    {
                      $: {
                        "android:name": "android.intent.category.LAUNCHER",
                      },
                    },
                  ],
                },
              ],
            },
            {
              $: {
                "android:name": "co.gogocash.app.MainActivity",
                "android:screenOrientation": "portrait",
              },
            },
          ],
        },
      ],
    },
  };
}

const EXPO_KOTLIN_MAIN_ACTIVITY = `class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    setTheme(R.style.AppTheme);
    super.onCreate(null)
  }
}
`;

describe("Play Android window contract (release 81 / large-screen + edge-to-edge)", () => {
  const appConfig = readFileSync(
    path.join(mobileRoot, "app.config.js"),
    "utf8",
  );
  const pluginSource = readFileSync(
    path.join(mobileRoot, "plugins/withPlayAndroidWindow.js"),
    "utf8",
  );

  it("registers the plugin and does not reintroduce deprecated Expo bar color keys", () => {
    expect(appConfig).not.toMatch(/androidStatusBar\s*:/);
    expect(appConfig).not.toMatch(/androidNavigationBar\s*:/);
    // SDK 57 treats this Expo key as obsolete; the RN gradle property is the
    // actual pre-15 enable. Setting the Expo key only emits a warning.
    expect(appConfig).not.toMatch(/edgeToEdgeEnabled\s*:/);
    expect(pluginSource).toMatch(/upsertGradleProperty\(\s*next,\s*key,\s*"true"/);
    expect(pluginSource).toContain(
      "WindowCompat.setDecorFitsSystemWindows",
    );
    expect(pluginSource).toContain("withAppBuildGradle");
    expect(pluginSource).toContain(plugin.ACTIVITY_ARTIFACT);
    expect(pluginSource).toMatch(
      /withFinalizedMod\(\s*config,\s*\[\s*"android"/,
    );
    expect(pluginSource).toContain("app/src/main/AndroidManifest.xml");
    expect(pluginSource).toContain("writeAndroidManifestAsync");
  });

  it("keeps iPhone portrait while the Android plugin unlocks large screens", () => {
    expect(appConfig).toMatch(/orientation:\s*"portrait"/);
    const configPath = path.join(mobileRoot, "app.config.js");
    delete requireFromTest.cache[requireFromTest.resolve(configPath)];
    const loadConfig = requireFromTest(configPath) as (ctx: {
      config: Record<string, unknown>;
    }) => {
      orientation?: string;
      android?: { softwareKeyboardLayoutMode?: string };
      plugins?: Array<string | [string, Record<string, unknown>]>;
    };
    const config = loadConfig({ config: {} });
    expect(config.orientation).toBe("portrait");
    expect(config.android?.softwareKeyboardLayoutMode).toBe("resize");
    expect(config.plugins).toContain("./plugins/withPlayAndroidWindow");
    const playIdx = config.plugins?.indexOf("./plugins/withPlayAndroidWindow") ?? -1;
    const appleIdx =
      config.plugins?.findIndex(
        (entry) =>
          Array.isArray(entry) &&
          entry[0] === "./plugins/withOptionalAppleSignInEntitlement",
      ) ?? -1;
    expect(playIdx).toBeGreaterThan(-1);
    expect(appleIdx).toBeGreaterThan(playIdx);
  });

  it("manifest > given Play large-screen flags > then orientation and resize locks are removed", () => {
    const next = plugin.applyPlayAndroidManifest(sampleManifest());
    const activities = next.manifest?.application?.[0]?.activity ?? [];
    expect(activities.length).toBeGreaterThan(0);
    for (const activity of activities) {
      expect(activity.$?.["android:screenOrientation"]).toBe("unspecified");
      expect(activity.$?.["android:resizeableActivity"]).toBe("true");
      expect(activity.$?.["android:maxAspectRatio"]).toBeUndefined();
      expect(activity.$?.["android:minAspectRatio"]).toBeUndefined();
    }
    expect(activities[0]?.$?.["android:windowSoftInputMode"]).toBe(
      "adjustResize",
    );
    expect(next.manifest?.application?.[0]?.$?.["android:resizeableActivity"]).toBe(
      "true",
    );
  });

  it("manifest > given Expo orientation rewrites portrait after first apply > then the unlock wins", () => {
    const once = plugin.applyPlayAndroidManifest(sampleManifest());
    const activities = once.manifest?.application?.[0]?.activity ?? [];
    expect(activities).toHaveLength(2);
    for (const activity of activities) {
      activity.$ = activity.$ ?? {};
      activity.$["android:screenOrientation"] = "portrait";
    }
    const twice = plugin.applyPlayAndroidManifest(once);
    for (const activity of twice.manifest?.application?.[0]?.activity ?? []) {
      expect(activity.$?.["android:screenOrientation"]).toBe("unspecified");
    }
  });

  it("gradle.properties > given RN 0.86 BuildConfig.IS_EDGE_TO_EDGE_ENABLED > then both property keys are true", () => {
    expect(plugin.EDGE_TO_EDGE_GRADLE_KEYS).toEqual([
      "edgeToEdgeEnabled",
      "react.edgeToEdgeEnabled",
    ]);
    const props = plugin.applyPlayGradleProperties([
      { type: "property", key: "edgeToEdgeEnabled", value: "false" },
    ]);
    for (const key of plugin.EDGE_TO_EDGE_GRADLE_KEYS) {
      const entry = props.find(
        (item) => item.type === "property" && item.key === key,
      );
      expect(entry).toEqual({ type: "property", key, value: "true" });
    }
  });

  it("MainActivity > given Expo Kotlin onCreate > then WindowCompat edge-to-edge is injected once", () => {
    const once = plugin.applyPlayMainActivity(EXPO_KOTLIN_MAIN_ACTIVITY, "kt");
    expect(once).toContain(
      "androidx.core.view.WindowCompat.setDecorFitsSystemWindows(window, false)",
    );
    expect(once.indexOf("WindowCompat.setDecorFitsSystemWindows")).toBeGreaterThan(
      once.indexOf("super.onCreate"),
    );
    const twice = plugin.applyPlayMainActivity(once, "kt");
    expect(twice.match(/WindowCompat\.setDecorFitsSystemWindows/g)).toHaveLength(
      1,
    );
  });

  it("MainActivity > given a prior EdgeToEdge.enable injection > then it is rewritten to WindowCompat", () => {
    const stale = `class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
    androidx.activity.EdgeToEdge.enable(this)
  }
}
`;
    const next = plugin.applyPlayMainActivity(stale, "kt");
    expect(next).toContain("WindowCompat.setDecorFitsSystemWindows");
    expect(next).not.toContain("EdgeToEdge.enable");
  });

  it("app/build.gradle > given Expo Groovy dependencies > then androidx.activity is on :app classpath", () => {
    const gradle = `android {
    namespace 'co.gogocash.app'
}
dependencies {
    implementation("com.facebook.react:react-android")
}
`;
    const once = plugin.applyPlayAppBuildGradle(gradle);
    expect(once).toContain(`implementation("${plugin.ACTIVITY_ARTIFACT}")`);
    expect(once.indexOf("androidx.activity:activity")).toBeGreaterThan(
      once.indexOf("dependencies {"),
    );
    const twice = plugin.applyPlayAppBuildGradle(once);
    expect(twice.match(/androidx\.activity:activity:1\.9\.3/g)).toHaveLength(1);
  });

  it("app/build.gradle > given activity-ktx already listed > then still pins activity 1.9.3", () => {
    const gradle = `dependencies {
    implementation("androidx.activity:activity-ktx:1.11.0")
}
`;
    const next = plugin.applyPlayAppBuildGradle(gradle);
    expect(next).toContain(`implementation("${plugin.ACTIVITY_ARTIFACT}")`);
    expect(next).toContain("androidx.activity:activity-ktx:1.11.0");
  });

  it("styles > given an Android 15 opt-out > then enforcement is restored", () => {
    const styles: StylesXml = {
      resources: {
        style: [
          {
            $: { name: "AppTheme", parent: "Theme.AppCompat.DayNight.NoActionBar" },
            item: [
              {
                $: { name: "android:windowOptOutEdgeToEdgeEnforcement" },
                _: "true",
              },
              { $: { name: "android:statusBarColor" }, _: "@android:color/transparent" },
            ],
          },
        ],
      },
    };
    const next = plugin.applyPlayStyles(styles);
    const optOut = next.resources?.style?.[0]?.item?.find(
      (item) => item.$?.name === "android:windowOptOutEdgeToEdgeEnforcement",
    );
    expect(optOut?._).toBe("false");
  });

  it("ThemedStatusBar > given edge-to-edge > then it only sets icon style, not a deprecated bar color", () => {
    const theme = readFileSync(
      path.join(mobileRoot, "src/theme/ThemeProvider.tsx"),
      "utf8",
    );
    expect(theme).toMatch(/StatusBar style=\{resolved === "dark" \? "light" : "dark"\}/);
    expect(theme).not.toMatch(/backgroundColor=/);
  });
});
