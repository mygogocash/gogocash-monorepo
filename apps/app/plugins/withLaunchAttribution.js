const fs = require("node:fs/promises");
const path = require("node:path");
const {
  AndroidConfig,
  XML,
  withFinalizedMod,
} = require("@expo/config-plugins");

// Android 12+ owns the first launch frame, before React can render its footer.
// Keep this after Expo's splash mod, which replaces the entire splash theme.
function addLaunchAttribution(styles) {
  const splash = styles.resources.style?.find(
    (style) => style.$?.name === "Theme.App.SplashScreen",
  );
  if (!splash)
    throw new Error("Expo splash theme missing for launch attribution");
  const name = "android:windowSplashScreenBrandingImage";
  splash.item = (splash.item ?? []).filter((item) => item.$?.name !== name);
  splash.item.push({ $: { name }, _: "@drawable/launch_attribution" });
  return styles;
}

module.exports = function withLaunchAttribution(config) {
  return withFinalizedMod(config, [
    "android",
    async (mod) => {
      const res = path.join(
        mod.modRequest.platformProjectRoot,
        "app/src/main/res",
      );
      const { readResourcesXMLAsync } = AndroidConfig.Resources;
      const stylesPath = path.join(res, "values/styles.xml");
      const styles = addLaunchAttribution(
        await readResourcesXMLAsync({ path: stylesPath }),
      );
      await XML.writeXMLAsync({ path: stylesPath, xml: styles });
      await fs.mkdir(path.join(res, "drawable"), { recursive: true });
      await fs.copyFile(
        path.join(__dirname, "../assets/launch/attribution.xml"),
        path.join(res, "drawable/launch_attribution.xml"),
      );
      // The splash ground is white in both OS modes (day-mode default), so the
      // footer keeps the light palette's primaryDark at night too. values-night
      // is still written so a stale night colour from an older prebuild cannot
      // survive a non-clean prebuild.
      for (const [folder, color] of [
        ["values", "#00AA80"],
        ["values-night", "#00AA80"],
      ]) {
        const colorsPath = path.join(res, folder, "colors.xml");
        const colors = await readResourcesXMLAsync({ path: colorsPath });
        AndroidConfig.Colors.assignColorValue(colors, {
          name: "launch_attribution",
          value: color,
        });
        await XML.writeXMLAsync({ path: colorsPath, xml: colors });
      }
      return mod;
    },
  ]);
};
module.exports.addLaunchAttribution = addLaunchAttribution;
