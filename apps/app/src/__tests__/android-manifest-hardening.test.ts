import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

/*
 * Android manifest hardening that ships in the 1.0.10 native build. The config
 * plugins are plain CJS, so their manifest and resource output is pinned here
 * directly; app.config.js is evaluated per EAS profile the same way
 * expo-updates-config.test.ts does it.
 */

const mobileRoot = resolve(__dirname, "../..");
const appConfigPath = resolve(mobileRoot, "app.config.js");

type PluginEntry = string | [string, Record<string, unknown>?];
type EvaluatedConfig = {
  android?: { blockedPermissions?: string[]; permissions?: string[] };
  plugins?: PluginEntry[];
};

function evaluateConfig(
  buildProfile: string | undefined,
  envOverrides: Record<string, string | undefined> = {},
): EvaluatedConfig {
  const script = [
    "const createConfig = require(process.argv[1]);",
    "const config = createConfig({ config: {} });",
    "process.stdout.write(JSON.stringify({ android: config.android, plugins: config.plugins }));",
  ].join("");
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.EAS_BUILD_PROFILE;
  if (buildProfile) env.EAS_BUILD_PROFILE = buildProfile;
  for (const [name, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  const output = execFileSync(process.execPath, ["-e", script, appConfigPath], {
    cwd: mobileRoot,
    encoding: "utf8",
    env,
  });
  return JSON.parse(output) as EvaluatedConfig;
}

function pluginOptions(
  config: EvaluatedConfig,
  name: string,
): Record<string, unknown> | undefined | null {
  for (const entry of config.plugins ?? []) {
    if (entry === name) return undefined;
    if (Array.isArray(entry) && entry[0] === name) return entry[1] ?? undefined;
  }
  return null;
}

type EasProfile = {
  developmentClient?: boolean;
  distribution?: string;
  extends?: string;
};

function easBuildProfiles(): Record<string, EasProfile> {
  const eas = JSON.parse(
    readFileSync(resolve(mobileRoot, "eas.json"), "utf8"),
  ) as { build: Record<string, EasProfile> };
  return eas.build;
}

function resolveEasProfile(
  profiles: Record<string, EasProfile>,
  name: string,
): EasProfile {
  const profile = profiles[name] ?? {};
  if (!profile.extends) return profile;
  return { ...resolveEasProfile(profiles, profile.extends), ...profile, extends: undefined };
}

/** Store lanes: EAS distribution "store" (the default) and no dev launcher. */
function isStoreEasProfile(profiles: Record<string, EasProfile>, name: string) {
  const resolved = resolveEasProfile(profiles, name);
  return resolved.distribution !== "internal" && resolved.developmentClient !== true;
}

describe("app.config.js > Android permissions", () => {
  it("blocks the template's SYSTEM_ALERT_WINDOW in every build, but not RECEIVE_BOOT_COMPLETED", () => {
    for (const profile of [undefined, "development", "preview", "production"]) {
      const blocked = evaluateConfig(profile).android?.blockedPermissions ?? [];
      expect(blocked).toContain("android.permission.SYSTEM_ALERT_WINDOW");
      // expo-notifications and WorkManager rely on it; blocking it is not part
      // of this change.
      expect(blocked).not.toContain("android.permission.RECEIVE_BOOT_COMPLETED");
    }
  });
});

describe("app.config.js > expo-dev-client generated scheme", () => {
  it("drops the dev-client URL scheme from every store lane and keeps it for dev clients", () => {
    const profiles = easBuildProfiles();
    for (const name of Object.keys(profiles)) {
      const options = pluginOptions(evaluateConfig(name), "expo-dev-client");
      expect(options, `${name}: expo-dev-client must be registered explicitly`).toBeTruthy();
      expect(
        options?.addGeneratedScheme,
        `${name}: addGeneratedScheme must be ${!isStoreEasProfile(profiles, name)}`,
      ).toBe(!isStoreEasProfile(profiles, name));
    }
    // A local `expo prebuild` / `expo run:android` has no EAS profile and is a
    // development build.
    expect(pluginOptions(evaluateConfig(undefined), "expo-dev-client")).toEqual({
      addGeneratedScheme: true,
    });
  });

  it("applies the en/th/vi locale filter only to the two dApp Store lanes (#2995)", () => {
    const profiles = easBuildProfiles();
    const dappStore = ["production-dappstore", "dappstore-devnet"];
    for (const name of dappStore) {
      expect(Object.keys(profiles)).toContain(name);
    }
    for (const name of [...Object.keys(profiles), undefined]) {
      const options = pluginOptions(evaluateConfig(name), "./plugins/withAndroidLocaleFilters");
      expect(options, `${name ?? "(no profile)"}: locale filter`).toBe(
        name !== undefined && dappStore.includes(name) ? undefined : null,
      );
    }
  });

  it("has a real option behind addGeneratedScheme in the installed expo-dev-client", () => {
    const pluginSource = readFileSync(
      require.resolve("expo-dev-client/plugin/build/withDevClient.js", {
        paths: [mobileRoot],
      }),
      "utf8",
    );
    expect(pluginSource).toContain("addGeneratedScheme");
    expect(pluginSource).toContain("withGeneratedAndroidScheme");
  });
});

// #2995: production-dappstore inherits APP_ENV=production today, so AdMob and
// the GoGoTrack detector already resolve as production through the env. Its
// place in the profile lists is what keeps both fail-closed if a later edit
// drops that env, so evaluate it with a non-production APP_ENV.
describe("app.config.js > production-dappstore without APP_ENV production", () => {
  it("still requires the AdMob app id and keeps the GoGoTrack detector off", () => {
    const config = evaluateConfig("production-dappstore", {
      EXPO_PUBLIC_APP_ENV: "staging",
      EXPO_PUBLIC_ENABLE_GOTOTRACK: undefined,
    });
    expect(pluginOptions(config, "./plugins/withRewardedAdsAndroid")).toMatchObject({
      requireAppId: true,
    });
    expect(pluginOptions(config, "./plugins/withRewardedAdsIos")).toMatchObject({
      requireAppId: true,
    });
    expect(pluginOptions(config, "./plugins/withGototrackUsageAccess")).toEqual({
      enabled: false,
    });
  });

  it("is a real control: staging-like dappstore-devnet resolves the opposite way", () => {
    const config = evaluateConfig("dappstore-devnet", {
      EXPO_PUBLIC_APP_ENV: "staging",
      EXPO_PUBLIC_ENABLE_GOTOTRACK: undefined,
    });
    expect(pluginOptions(config, "./plugins/withRewardedAdsAndroid")).toMatchObject({
      requireAppId: false,
    });
    expect(pluginOptions(config, "./plugins/withGototrackUsageAccess")).toEqual({
      enabled: true,
    });
  });
});

describe("app.config.js > hardening plugin wiring", () => {
  const config = evaluateConfig("production");

  it("turns off expo-secure-store's own backup rules in favour of the app-owned ones", () => {
    expect(pluginOptions(config, "expo-secure-store")).toMatchObject({
      configureAndroidBackup: false,
    });
    expect(pluginOptions(config, "./plugins/withAndroidBackupRules")).not.toBeNull();
  });

  it("registers the release network security config and the FileProvider path overrides", () => {
    expect(
      pluginOptions(config, "./plugins/withReleaseNetworkSecurityConfig"),
    ).not.toBeNull();
    expect(pluginOptions(config, "./plugins/withNarrowFileProviderPaths")).not.toBeNull();
  });

  it("tells the Facebook privacy plugin whether native Facebook login is configured", () => {
    expect(pluginOptions(config, "./plugins/withFacebookStorePrivacy")).toEqual({
      facebookLoginConfigured: false,
    });
  });

  it("has a real configureAndroidBackup option in the installed expo-secure-store plugin", () => {
    const pluginSource = readFileSync(
      require.resolve("expo-secure-store/plugin/build/withSecureStore.js", {
        paths: [mobileRoot],
      }),
      "utf8",
    );
    expect(pluginSource).toContain("configureAndroidBackup");
  });
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const backup = require("../../plugins/withAndroidBackupRules.js") as {
  BACKUP_EXCLUDED_DOMAINS: readonly string[];
  DATA_EXTRACTION_RULES_RESOURCE: string;
  FULL_BACKUP_CONTENT_RESOURCE: string;
  applyAndroidBackupRulesManifest: (manifest: Manifest) => Manifest;
  renderDataExtractionRulesXml: () => string;
  renderFullBackupContentXml: () => string;
  writeAndroidBackupRules: (androidRoot: string) => Promise<void>;
};

type ManifestNode = { $?: Record<string, string> } & Record<string, unknown>;
type Manifest = {
  $?: Record<string, string>;
  application?: Array<ManifestNode & { activity?: ManifestNode[] }>;
};

function sampleManifest(): Manifest {
  return {
    $: { "xmlns:android": "http://schemas.android.com/apk/res/android" },
    application: [
      {
        $: {
          "android:name": ".MainApplication",
          "android:allowBackup": "true",
          "android:fullBackupContent": "@xml/secure_store_backup_rules",
          "android:dataExtractionRules": "@xml/secure_store_data_extraction_rules",
        },
      },
    ],
  };
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("withAndroidBackupRules", () => {
  it("points both backup attributes at the app-owned rule files", () => {
    const manifest = backup.applyAndroidBackupRulesManifest(sampleManifest());
    const attrs = manifest.application?.[0]?.$ ?? {};
    expect(attrs["android:dataExtractionRules"]).toBe(
      `@xml/${backup.DATA_EXTRACTION_RULES_RESOURCE}`,
    );
    expect(attrs["android:fullBackupContent"]).toBe(
      `@xml/${backup.FULL_BACKUP_CONTENT_RESOURCE}`,
    );
    expect(backup.DATA_EXTRACTION_RULES_RESOURCE).not.toMatch(/^secure_store/);
    expect(backup.FULL_BACKUP_CONTENT_RESOURCE).not.toMatch(/^secure_store/);
  });

  it("keeps every app-private domain out of cloud backup and device transfer (API 31+)", () => {
    const xml = backup.renderDataExtractionRulesXml();
    for (const domain of ["root", "file", "database", "sharedpref", "external"]) {
      expect(backup.BACKUP_EXCLUDED_DOMAINS).toContain(domain);
    }
    expect(xml).toContain("<data-extraction-rules>");
    expect(xml).toContain('<cloud-backup disableIfNoEncryptionCapabilities="true">');
    expect(xml).toContain("<device-transfer>");
    // Exclude-only: an <include> would narrow the set and re-admit that path.
    expect(xml).not.toContain("<include");
    for (const domain of backup.BACKUP_EXCLUDED_DOMAINS) {
      expect(
        countOccurrences(xml, `<exclude domain="${domain}" path="." />`),
        `${domain} must be excluded from both cloud-backup and device-transfer`,
      ).toBe(2);
    }
  });

  it("mirrors the same exclusions for Android 11 and lower", () => {
    const xml = backup.renderFullBackupContentXml();
    expect(xml).toContain("<full-backup-content>");
    expect(xml).not.toContain("<include");
    for (const domain of backup.BACKUP_EXCLUDED_DOMAINS) {
      expect(xml).toContain(`<exclude domain="${domain}" path="." />`);
    }
  });

  it("writes both rule files into the app's main res/xml", async () => {
    const androidRoot = mkdtempSync(join(tmpdir(), "backup-rules-"));
    try {
      await backup.writeAndroidBackupRules(androidRoot);
      const xmlDir = join(androidRoot, "app/src/main/res/xml");
      expect(
        readFileSync(join(xmlDir, `${backup.DATA_EXTRACTION_RULES_RESOURCE}.xml`), "utf8"),
      ).toBe(backup.renderDataExtractionRulesXml());
      expect(
        readFileSync(join(xmlDir, `${backup.FULL_BACKUP_CONTENT_RESOURCE}.xml`), "utf8"),
      ).toBe(backup.renderFullBackupContentXml());
    } finally {
      rmSync(androidRoot, { recursive: true, force: true });
    }
  });
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const nsc = require("../../plugins/withReleaseNetworkSecurityConfig.js") as {
  NETWORK_SECURITY_CONFIG_RESOURCE: string;
  renderNetworkSecurityConfigXml: () => string;
  renderReleaseManifestXml: () => string;
  writeReleaseNetworkSecurityConfig: (androidRoot: string) => Promise<void>;
};

describe("withReleaseNetworkSecurityConfig", () => {
  it("refuses cleartext, trusts only system CAs and opts into Certificate Transparency", () => {
    const xml = nsc.renderNetworkSecurityConfigXml();
    expect(xml).toContain("<network-security-config>");
    expect(xml).toContain('<base-config cleartextTrafficPermitted="false">');
    expect(xml).toContain('<certificates src="system" />');
    expect(xml).not.toContain('src="user"');
    expect(xml).toContain('<certificateTransparency enabled="true" />');
    expect(xml).not.toContain("<domain-config");
  });

  it("declares the config only in the release source set so debug builds still reach Metro", async () => {
    const manifest = nsc.renderReleaseManifestXml();
    expect(manifest).toContain(
      `android:networkSecurityConfig="@xml/${nsc.NETWORK_SECURITY_CONFIG_RESOURCE}"`,
    );

    const androidRoot = mkdtempSync(join(tmpdir(), "release-nsc-"));
    try {
      await nsc.writeReleaseNetworkSecurityConfig(androidRoot);
      expect(
        readFileSync(join(androidRoot, "app/src/release/AndroidManifest.xml"), "utf8"),
      ).toBe(manifest);
      expect(
        readFileSync(
          join(
            androidRoot,
            `app/src/release/res/xml/${nsc.NETWORK_SECURITY_CONFIG_RESOURCE}.xml`,
          ),
          "utf8",
        ),
      ).toBe(nsc.renderNetworkSecurityConfigXml());
      // Nothing lands in main/ or debug/: the template's debug manifest keeps
      // usesCleartextTraffic for the Metro dev server.
      expect(() =>
        readFileSync(join(androidRoot, "app/src/main/AndroidManifest.xml"), "utf8"),
      ).toThrow();
    } finally {
      rmSync(androidRoot, { recursive: true, force: true });
    }
  });
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const fileProviders = require("../../plugins/withNarrowFileProviderPaths.js") as {
  NARROWED_PROVIDER_PATHS: Record<string, string>;
  writeNarrowFileProviderPaths: (androidRoot: string) => Promise<void>;
};

describe("withNarrowFileProviderPaths", () => {
  it("limits expo-image-picker to the cache/ImagePicker directory it writes camera and crop files to", () => {
    const xml = fileProviders.NARROWED_PROVIDER_PATHS.image_picker_provider_paths;
    expect(xml).toContain('<cache-path name="cached_expo_files" path="ImagePicker/" />');
    expect(xml).not.toContain("<files-path");
    expect(xml).not.toContain('path="."');
  });

  it("limits react-native-webview's capture provider to getExternalFilesDir(null)", () => {
    const xml = fileProviders.NARROWED_PROVIDER_PATHS.file_provider_paths;
    expect(xml).toContain('<external-files-path name="shared" path="." />');
    expect(xml).not.toContain("<external-path");
  });

  it("does not touch expo-file-system, whose provider serves caller-chosen files", () => {
    expect(
      Object.keys(fileProviders.NARROWED_PROVIDER_PATHS).sort(),
    ).toEqual(["file_provider_paths", "image_picker_provider_paths"]);
  });

  it("writes app-level overrides with the library resource names", async () => {
    const androidRoot = mkdtempSync(join(tmpdir(), "file-provider-"));
    try {
      await fileProviders.writeNarrowFileProviderPaths(androidRoot);
      for (const [name, xml] of Object.entries(
        fileProviders.NARROWED_PROVIDER_PATHS,
      )) {
        expect(
          readFileSync(join(androidRoot, `app/src/main/res/xml/${name}.xml`), "utf8"),
        ).toBe(xml);
      }
    } finally {
      rmSync(androidRoot, { recursive: true, force: true });
    }
  });

  it("matches the directories the installed libraries actually grant", () => {
    const pickerUtils = readFileSync(
      require.resolve(
        "expo-image-picker/android/src/main/java/expo/modules/imagepicker/ImagePickerUtils.kt",
        { paths: [mobileRoot] },
      ),
      "utf8",
    );
    const pickerConstants = readFileSync(
      require.resolve(
        "expo-image-picker/android/src/main/java/expo/modules/imagepicker/ImagePickerConstants.kt",
        { paths: [mobileRoot] },
      ),
      "utf8",
    );
    expect(pickerUtils).toContain(
      "FileUtilities.generateOutputPath(cacheDir, ImagePickerConstants.CACHE_DIR_NAME, extension)",
    );
    expect(pickerConstants).toContain('CACHE_DIR_NAME = "ImagePicker"');

    const webviewModule = readFileSync(
      require.resolve(
        "react-native-webview/android/src/main/java/com/reactnativecommunity/webview/RNCWebViewModuleImpl.java",
        { paths: [mobileRoot] },
      ),
      "utf8",
    );
    expect(webviewModule).toContain("File storageDir = mContext.getExternalFilesDir(null);");
    expect(countOccurrences(webviewModule, "FileProvider.getUriForFile(")).toBe(1);
  });
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const facebook = require("../../plugins/withFacebookStorePrivacy.js") as {
  FACEBOOK_LOGIN_ACTIVITIES: readonly string[];
  applyFacebookStorePrivacyManifest: (
    manifest: Manifest,
    options?: { facebookLoginConfigured?: boolean },
  ) => Manifest;
};

describe("withFacebookStorePrivacy > login activities", () => {
  it("removes Meta's login activities when native Facebook login is not configured", () => {
    const manifest = facebook.applyFacebookStorePrivacyManifest(sampleManifest(), {
      facebookLoginConfigured: false,
    });
    expect(facebook.FACEBOOK_LOGIN_ACTIVITIES).toEqual([
      "com.facebook.FacebookActivity",
      "com.facebook.CustomTabMainActivity",
      "com.facebook.CustomTabActivity",
    ]);
    const activities = manifest.application?.[0]?.activity ?? [];
    for (const name of facebook.FACEBOOK_LOGIN_ACTIVITIES) {
      expect(activities).toContainEqual({
        $: { "android:name": name, "tools:node": "remove" },
      });
    }
    expect(manifest.$?.["xmlns:tools"]).toBe("http://schemas.android.com/tools");
  });

  it("marks an existing declaration instead of duplicating it", () => {
    const manifest = sampleManifest();
    manifest.application![0]!.activity = [
      { $: { "android:name": "com.facebook.CustomTabActivity", "android:exported": "true" } },
    ];
    facebook.applyFacebookStorePrivacyManifest(manifest, { facebookLoginConfigured: false });
    const matches = (manifest.application?.[0]?.activity ?? []).filter(
      (activity) => activity.$?.["android:name"] === "com.facebook.CustomTabActivity",
    );
    expect(matches).toEqual([
      { $: { "android:name": "com.facebook.CustomTabActivity", "tools:node": "remove" } },
    ]);
  });

  it("keeps the activities when native Facebook login is configured, or when the option is absent", () => {
    for (const options of [{ facebookLoginConfigured: true }, undefined]) {
      const manifest = facebook.applyFacebookStorePrivacyManifest(sampleManifest(), options);
      const removed = (manifest.application?.[0]?.activity ?? []).filter(
        (activity) => activity.$?.["tools:node"] === "remove",
      );
      expect(removed).toEqual([]);
    }
  });
});
