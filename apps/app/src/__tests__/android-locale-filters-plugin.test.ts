import { describe, expect, it } from "vitest";

/*
 * dApp Store lanes (#2995) keep Android resources for the three languages the
 * app ships (en, th, vi). The plugin is plain CJS, so its pure build.gradle
 * transform is pinned here the way play-android-window-contract.test.ts pins
 * withPlayAndroidWindow. Whether Gradle honours the filter is an artifact
 * check (`aapt2 dump badging` on the dappstore-devnet APK), not a unit test.
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require("../../plugins/withAndroidLocaleFilters.js") as ((
  config: unknown,
) => unknown) & {
  applyAndroidLocaleFilters: (contents: string) => string;
  LOCALE_FILTERS: readonly string[];
};

// The Expo SDK 58 bare template's androidResources block (android/app/build.gradle).
const TEMPLATE_GRADLE = `android {
    packagingOptions {
        jniLibs {
            def enableLegacyPackaging = findProperty('expo.useLegacyPackaging') ?: 'false'
            useLegacyPackaging enableLegacyPackaging.toBoolean()
        }
    }
    androidResources {
        ignoreAssetsPattern '!.svn:!.git:!.ds_store:!*.scc:!CVS:!thumbs.db:!picasa.ini:!*~'
    }
}
`;

function androidResourcesBody(contents: string): string {
  const start = contents.indexOf("androidResources {");
  expect(start).toBeGreaterThanOrEqual(0);
  const end = contents.indexOf("\n    }", start);
  return contents.slice(start, end);
}

describe("withAndroidLocaleFilters", () => {
  it("keeps exactly en, th and vi", () => {
    expect([...plugin.LOCALE_FILTERS]).toEqual(["en", "th", "vi"]);
  });

  it("app/build.gradle > adds the locale filter inside androidResources exactly once", () => {
    const next = plugin.applyAndroidLocaleFilters(TEMPLATE_GRADLE);

    const body = androidResourcesBody(next);
    expect(body).toContain('localeFilters.addAll(["en", "th", "vi"])');
    expect(next.match(/localeFilters/g)).toHaveLength(1);
    // The template's own asset pattern survives.
    expect(body).toContain("ignoreAssetsPattern '!.svn:!.git:");
  });

  it("app/build.gradle > a second pass is a no-op", () => {
    const once = plugin.applyAndroidLocaleFilters(TEMPLATE_GRADLE);
    expect(plugin.applyAndroidLocaleFilters(once)).toBe(once);
  });

  it("app/build.gradle > throws when androidResources is missing instead of shipping every locale", () => {
    expect(() =>
      plugin.applyAndroidLocaleFilters(
        "android {\n    namespace 'co.gogocash.app'\n}\n",
      ),
    ).toThrow(/androidResources/);
  });

  it("is a run-once config plugin", () => {
    expect(typeof plugin).toBe("function");
  });
});
