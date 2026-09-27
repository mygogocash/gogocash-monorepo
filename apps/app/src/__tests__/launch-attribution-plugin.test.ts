import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  addLaunchAttribution,
} = require("../../plugins/withLaunchAttribution.js");

describe("native launch attribution", () => {
  it("survives repeated prebuilds without duplicating the footer or changing other splash settings", () => {
    const icon = {
      $: { name: "windowSplashScreenAnimatedIcon" },
      _: "@drawable/splashscreen_logo",
    };
    const appTheme = { $: { name: "AppTheme" }, item: [] };
    const styles = {
      resources: {
        style: [
          appTheme,
          { $: { name: "Theme.App.SplashScreen" }, item: [icon] },
        ],
      },
    };
    addLaunchAttribution(styles);
    addLaunchAttribution(styles);
    expect(styles.resources.style[0]).toEqual(appTheme);
    expect(styles.resources.style[1].item).toEqual([
      icon,
      {
        $: { name: "android:windowSplashScreenBrandingImage" },
        _: "@drawable/launch_attribution",
      },
    ]);
  });

  it("reports a missing native splash theme instead of silently omitting branding", () => {
    expect(() => addLaunchAttribution({ resources: { style: [] } })).toThrow(
      "Expo splash theme missing",
    );
  });
});
