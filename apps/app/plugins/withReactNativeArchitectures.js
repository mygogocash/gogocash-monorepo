// Config plugin: persist reactNativeArchitectures into gradle.properties when
// set via EAS env (ORG_GRADLE_PROJECT_reactNativeArchitectures).
//
// Why (#1131 Gate 1): the ORG_GRADLE_PROJECT_* env alone left expo-updates
// building x86/x86_64 CMake tasks while :app correctly built only 2 ABIs.
// Writing the property into gradle.properties during prebuild makes every
// native module honor the store ABI trim. development/preview omit the env
// so this plugin is a no-op there (4 ABIs retained).

const {
  createRunOncePlugin,
  withGradleProperties,
} = require("@expo/config-plugins");

function withReactNativeArchitectures(config) {
  const arches =
    process.env.ORG_GRADLE_PROJECT_reactNativeArchitectures?.trim() ||
    process.env.REACT_NATIVE_ARCHITECTURES?.trim() ||
    "";

  if (!arches) {
    return config;
  }

  return withGradleProperties(config, (modConfig) => {
    const props = modConfig.modResults;
    const existing = props.find(
      (entry) =>
        entry.type === "property" && entry.key === "reactNativeArchitectures",
    );
    if (existing) {
      existing.value = arches;
    } else {
      props.push({
        type: "property",
        key: "reactNativeArchitectures",
        value: arches,
      });
    }
    return modConfig;
  });
}

module.exports = createRunOncePlugin(
  withReactNativeArchitectures,
  "withReactNativeArchitectures",
  "1.0.0",
);
