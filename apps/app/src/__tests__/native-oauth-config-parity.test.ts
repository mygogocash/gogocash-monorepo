import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const appRoot = resolve(__dirname, "../..");
const requireFromApp = createRequire(resolve(appRoot, "package.json"));

const readAppFile = (rel: string) =>
  readFileSync(resolve(appRoot, rel), "utf8");

describe("native oauth config parity", () => {
  it(".env.example documents the native Facebook SDK config contract", () => {
    const envExample = readAppFile(".env.example");
    expect(envExample).toContain("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS=");
    expect(envExample).toContain("EXPO_PUBLIC_FACEBOOK_APP_ID=");
    expect(envExample).toContain("EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN=");
    expect(envExample).toContain("EXPO_PUBLIC_LINE_CHANNEL_ID=");
  });

  it("eas.json non-production store builds carry the Google web client id", () => {
    // eas.json's schema REJECTS empty-string env values ("is not allowed to be
    // empty" — it broke the staging OTA publish). LINE is now a real value
    // (`line` + channel id). Only non-empty envs live in eas.json; pin both
    // directions.
    const easJson = JSON.parse(readAppFile("eas.json")) as {
      build: Record<string, { extends?: string; env?: Record<string, string> }>;
    };
    for (const profile of ["closedtest", "preview", "beta"] as const) {
      const env = easJson.build[profile]?.env ?? {};
      expect(env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID).toBeTruthy();
      for (const value of Object.values(env)) {
        expect(value).not.toBe("");
      }
    }
    expect(easJson.build["production-closed"]?.extends).toBe("production");
    expect(easJson.build.preview?.env?.EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS).toBe(
      "line",
    );
    expect(easJson.build.preview?.env?.EXPO_PUBLIC_LINE_CHANNEL_ID).toBe(
      "2009098578",
    );
    // Production builds carry native Facebook from 1.0.12 (owner, 2026-10-24); the
    // OTA preflight pins the same value for updates.
    expect(easJson.build.production?.env?.EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS).toBe(
      "line,facebook",
    );
    expect(easJson.build.production?.env?.EXPO_PUBLIC_LINE_CHANNEL_ID).toBe(
      "2009098578",
    );
  });

  it("eas.json > given a Google WEB client id > then pins the matching iOS client id (#1118)", () => {
    // Native Google Sign-In needs WEB for Firebase credential exchange and IOS
    // for iosUrlScheme / GoogleSignin.configure. WEB alone still falls back to
    // Safari Firebase redirect — the #1118 bounce. Staging profiles use the
    // committed GoogleService-Info.plist CLIENT_ID; production gogocash-7518f
    // IDs stay on the EAS production environment until those files land.
    const easJson = JSON.parse(readAppFile("eas.json")) as {
      build: Record<string, { env?: Record<string, string> }>;
    };
    const plist = readAppFile("GoogleService-Info.plist");
    const plistIosClient = plist.match(
      /<key>CLIENT_ID<\/key>\s*<string>([^<]+\.apps\.googleusercontent\.com)<\/string>/,
    )?.[1];
    expect(plistIosClient).toBeTruthy();

    for (const profile of [
      "preview",
      "closedtest",
      "beta",
      "gototrack",
    ] as const) {
      const env = easJson.build[profile]?.env ?? {};
      if (!env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID) continue;
      expect(
        env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID,
        `${profile} missing EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`,
      ).toBe(plistIosClient);
    }

    // Production must not silently pin staging Google clients against
    // gogocash-7518f. Either both unset here (EAS production env supplies
    // prod IDs) or both set to non-empty prod values together.
    const productionEnv = easJson.build.production?.env ?? {};
    const prodWeb = productionEnv.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;
    const prodIos = productionEnv.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID;
    if (prodWeb || prodIos) {
      expect(prodWeb).toBeTruthy();
      expect(prodIos).toBeTruthy();
      expect(prodIos).not.toBe(plistIosClient);
    }
  });

  it("pins the Facebook Android SDK bridge and moves to a fresh OTA runtime", () => {
    const pkg = JSON.parse(readAppFile("package.json")) as {
      dependencies?: Record<string, string>;
      expo?: { autolinking?: { ios?: { exclude?: string[] } } };
    };
    expect(pkg.dependencies?.["react-native-fbsdk-next"]).toBe("13.4.3");
    // Facebook Limited Login on iPhone (owner, 2026-10-19): the Meta SDK links on iOS too.
    expect(pkg.expo?.autolinking?.ios?.exclude ?? []).not.toContain(
      "react-native-fbsdk-next",
    );
    expect(pkg.dependencies?.["@xmartlabs/react-native-line"]).toBe("6.0.1");
    // LINE on iPhone (owner, 2026-10-19): the SDK now links on iOS as well.
    expect(pkg.expo?.autolinking?.ios?.exclude ?? []).not.toContain(
      "@xmartlabs/react-native-line",
    );

    const deferredModuleConfig = JSON.parse(
      readAppFile(
        "modules/facebook-deferred-initializer/expo-module.config.json",
      ),
    ) as {
      android?: { modules?: string[] };
      platforms?: string[];
    };
    expect(deferredModuleConfig.platforms).toEqual(["android"]);
    expect(deferredModuleConfig.android?.modules).toEqual([
      "co.gogocash.facebook.FacebookDeferredInitializerModule",
    ]);
    const deferredNativeSource = readAppFile(
      "modules/facebook-deferred-initializer/android/src/main/java/co/gogocash/facebook/FacebookDeferredInitializerModule.kt",
    );
    expect(deferredNativeSource).toContain(
      "FacebookSdk.sdkInitialize(context)",
    );
    expect(deferredNativeSource).toContain("FacebookSdk.fullyInitialize()");
    expect(deferredNativeSource).toContain(
      "LoginManager.getInstance().logOut()",
    );

    const androidPlugin = requireFromApp(
      "./plugins/withFacebookAndroidLogin",
    ) as {
      FACEBOOK_ANDROID_SDK_VERSION: string;
      pinFacebookAndroidSdkVersion: (source: string) => string;
    };
    expect(androidPlugin.FACEBOOK_ANDROID_SDK_VERSION).toBe("18.2.3");
    const pinnedGradle = androidPlugin.pinFacebookAndroidSdkVersion(
      "buildscript { repositories { google() } }",
    );
    expect(pinnedGradle).toContain('ext.facebookSdkVersion = "18.2.3"');
    expect(
      androidPlugin
        .pinFacebookAndroidSdkVersion(pinnedGradle)
        .match(/ext\.facebookSdkVersion/g),
    ).toHaveLength(1);

    const appConfigSource = readAppFile("app.config.js");
    // 0.6.0 is the version whose binaries FIRST contain the fbsdk native bridge,
    // and runtimeVersion follows appVersion — so the invariant is a floor, not an
    // equality. Pinning the literal made every legitimate version bump fail this
    // Facebook test for no reason (it broke on the 0.7.0 expo-observe bump).
    const appVersion =
      /version: "([\d.]+)"/.exec(appConfigSource)?.[1] ?? "0.0.0";
    const [major, minor] = appVersion.split(".").map(Number);
    expect(
      major > 0 || minor >= 6,
      `fbsdk native bridge needs version >= 0.6.0, config says ${appVersion}`,
    ).toBe(true);
    expect(appConfigSource).toContain('policy: "appVersion"');
  });

  it("links the Meta SDK on both platforms, but the Android-only deferred initializer stays off iOS", () => {
    type AutolinkerOutput = {
      dependencies?: Record<
        string,
        { platforms?: { android?: unknown; ios?: unknown } }
      >;
      modules?: Array<{ packageName?: string }>;
    };
    const autolinkerRoot = dirname(
      requireFromApp.resolve("expo-modules-autolinking/package.json"),
    );
    const autolinker = resolve(
      autolinkerRoot,
      "bin/expo-modules-autolinking.js",
    );
    const runAutolinker = (...args: string[]) =>
      JSON.parse(
        execFileSync(process.execPath, [autolinker, ...args], {
          cwd: appRoot,
          encoding: "utf8",
          env: { ...process.env, NO_COLOR: "1" },
        }),
      ) as AutolinkerOutput;

    const appleModules = runAutolinker(
      "resolve",
      "--platform",
      "apple",
      "--project-root",
      appRoot,
      "--json",
    );
    // Its Expo AppDelegate subscriber links too; withFacebookIosDeferredInit
    // rewrites it at prebuild so Meta's SDK never starts at launch.
    expect(
      appleModules.modules?.some(
        (module) => module.packageName === "react-native-fbsdk-next",
      ),
    ).toBe(true);
    expect(
      appleModules.modules?.some(
        (module) => module.packageName === "facebook-deferred-initializer",
      ),
    ).toBe(false);

    const androidModules = runAutolinker(
      "resolve",
      "--platform",
      "android",
      "--project-root",
      appRoot,
      "--json",
    );
    expect(
      androidModules.modules?.some(
        (module) => module.packageName === "facebook-deferred-initializer",
      ),
    ).toBe(true);

    const iosConfig = runAutolinker(
      "react-native-config",
      "--platform",
      "ios",
      "--project-root",
      appRoot,
      "--json",
    );
    expect(iosConfig.dependencies?.["react-native-fbsdk-next"]?.platforms?.ios).toBeTruthy();
    expect(
      iosConfig.dependencies?.["@xmartlabs/react-native-line"],
    ).toBeDefined();

    const androidConfig = runAutolinker(
      "react-native-config",
      "--platform",
      "android",
      "--project-root",
      appRoot,
      "--json",
    );
    expect(
      androidConfig.dependencies?.["react-native-fbsdk-next"]?.platforms
        ?.android,
    ).toBeTruthy();
    expect(
      androidConfig.dependencies?.["@xmartlabs/react-native-line"]?.platforms
        ?.android,
    ).toBeTruthy();
  });

  it("registers the privacy-restricted Android Facebook plugin only with complete config", () => {
    const configPath = requireFromApp.resolve("./app.config.js");
    const facebookEnvNames = [
      "EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS",
      "EXPO_PUBLIC_FACEBOOK_APP_ID",
      "EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN",
    ] as const;
    const evaluateConfig = (
      env: Partial<Record<(typeof facebookEnvNames)[number], string>>,
    ) => {
      const previous = Object.fromEntries(
        facebookEnvNames.map((name) => [name, process.env[name]]),
      );
      try {
        for (const name of facebookEnvNames) {
          const value = env[name];
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
        delete requireFromApp.cache[configPath];
        const factory = requireFromApp(configPath) as (context: {
          config: Record<string, unknown>;
        }) => { plugins?: Array<string | [string, Record<string, unknown>]> };
        return factory({ config: {} });
      } finally {
        delete requireFromApp.cache[configPath];
        for (const name of facebookEnvNames) {
          const value = previous[name];
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
    };
    const facebookPlugin = (config: ReturnType<typeof evaluateConfig>) =>
      config.plugins?.find(
        (plugin) =>
          Array.isArray(plugin) &&
          plugin[0] === "./plugins/withFacebookAndroidLogin",
      );

    expect(
      facebookPlugin(
        evaluateConfig({
          EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS: "facebook",
        }),
      ),
    ).toBeUndefined();
    // Always registered; without native login config it also strips Meta's
    // login activities.
    expect(evaluateConfig({}).plugins).toContainEqual([
      "./plugins/withFacebookStorePrivacy",
      { facebookLoginConfigured: false },
    ]);
    expect(
      facebookPlugin(
        evaluateConfig({
          EXPO_PUBLIC_FACEBOOK_APP_ID: "1234567890",
          EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN: "public-client-token",
        }),
      ),
    ).toBeUndefined();
    expect(
      facebookPlugin(
        evaluateConfig({
          EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS: "google, facebook",
          EXPO_PUBLIC_FACEBOOK_APP_ID: "1234567890",
          EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN: "public-client-token",
        }),
      ),
    ).toEqual([
      "./plugins/withFacebookAndroidLogin",
      {
        advertiserIDCollectionEnabled: false,
        appID: "1234567890",
        autoLogAppEventsEnabled: false,
        clientToken: "public-client-token",
        displayName: "GoGoCash",
        isAutoInitEnabled: false,
        scheme: "fb1234567890",
      },
    ]);

    const enabledConfig = evaluateConfig({
      EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS: "facebook",
      EXPO_PUBLIC_FACEBOOK_APP_ID: "1234567890",
      EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN: "public-client-token",
    });
    expect(enabledConfig.plugins).toContainEqual([
      "./plugins/withFacebookStorePrivacy",
      { facebookLoginConfigured: true },
    ]);
  });

  it("registers the Android LINE package-query plugin only with complete config", () => {
    const configPath = requireFromApp.resolve("./app.config.js");
    const lineEnvNames = [
      "EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS",
      "EXPO_PUBLIC_LINE_CHANNEL_ID",
    ] as const;
    const evaluateConfig = (
      env: Partial<Record<(typeof lineEnvNames)[number], string>>,
    ) => {
      const previous = Object.fromEntries(
        lineEnvNames.map((name) => [name, process.env[name]]),
      );
      try {
        for (const name of lineEnvNames) {
          const value = env[name];
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
        delete requireFromApp.cache[configPath];
        const factory = requireFromApp(configPath) as (context: {
          config: Record<string, unknown>;
        }) => { plugins?: Array<string | [string, Record<string, unknown>]> };
        return factory({ config: {} });
      } finally {
        delete requireFromApp.cache[configPath];
        for (const name of lineEnvNames) {
          const value = previous[name];
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
    };
    const linePlugin = (config: ReturnType<typeof evaluateConfig>) =>
      config.plugins?.find(
        (plugin) =>
          plugin === "./plugins/withLineAndroidLogin" ||
          (Array.isArray(plugin) &&
            plugin[0] === "./plugins/withLineAndroidLogin"),
      );

    expect(
      linePlugin(
        evaluateConfig({
          EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS: "line",
        }),
      ),
    ).toBeUndefined();
    expect(
      linePlugin(
        evaluateConfig({
          EXPO_PUBLIC_LINE_CHANNEL_ID: "2008237916",
        }),
      ),
    ).toBeUndefined();
    expect(
      linePlugin(
        evaluateConfig({
          EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS: "google, line",
          EXPO_PUBLIC_LINE_CHANNEL_ID: "2008237916",
        }),
      ),
    ).toBe("./plugins/withLineAndroidLogin");

    const androidPlugin = requireFromApp("./plugins/withLineAndroidLogin") as {
      LINE_ANDROID_PACKAGE: string;
      addLinePackageQuery: (manifest: {
        manifest: { queries?: Array<{ package?: Array<{ $?: { "android:name"?: string } }> }> };
      }) => {
        manifest: { queries?: Array<{ package?: Array<{ $?: { "android:name"?: string } }> }> };
      };
    };
    expect(androidPlugin.LINE_ANDROID_PACKAGE).toBe("jp.naver.line.android");
    const withQuery = androidPlugin.addLinePackageQuery({ manifest: {} });
    expect(
      withQuery.manifest.queries?.[0]?.package?.some(
        (entry) => entry.$?.["android:name"] === "jp.naver.line.android",
      ),
    ).toBe(true);
  });
});
