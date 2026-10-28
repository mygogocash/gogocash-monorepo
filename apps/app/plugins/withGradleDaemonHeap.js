// Config plugin: persist the Gradle daemon heap into gradle.properties when
// EAS sets it via ORG_GRADLE_PROJECT_org.gradle.jvmargs (#3126).
//
// Why: an ORG_GRADLE_PROJECT_* variable only sets a Gradle PROJECT property;
// the daemon reads its JVM args from gradle.properties, so EAS cloud builds kept
// the template's 2 GiB heap and R8 could thrash. Writing org.gradle.jvmargs during
// prebuild gives the daemon the heap eas.json asks for. No env, no change (local
// `expo run:android` keeps the template's heap). Same shape as
// withReactNativeArchitectures.js.

const {
  createRunOncePlugin,
  withGradleProperties,
} = require("@expo/config-plugins");

const JVM_ARGS_ENV = "ORG_GRADLE_PROJECT_org.gradle.jvmargs";

/** Sets org.gradle.jvmargs to `jvmArgs`, replacing the template's value; returns the same list. */
function applyGradleDaemonHeap(props, jvmArgs) {
  const existing = props.find(
    (entry) => entry.type === "property" && entry.key === "org.gradle.jvmargs",
  );
  if (existing) {
    existing.value = jvmArgs;
  } else {
    props.push({
      type: "property",
      key: "org.gradle.jvmargs",
      value: jvmArgs,
    });
  }
  return props;
}

function withGradleDaemonHeap(config) {
  const jvmArgs = process.env[JVM_ARGS_ENV]?.trim() || "";
  if (!jvmArgs) {
    return config;
  }

  return withGradleProperties(config, (modConfig) => {
    applyGradleDaemonHeap(modConfig.modResults, jvmArgs);
    return modConfig;
  });
}

module.exports = createRunOncePlugin(
  withGradleDaemonHeap,
  "withGradleDaemonHeap",
  "1.0.0",
);
module.exports.applyGradleDaemonHeap = applyGradleDaemonHeap;
module.exports.JVM_ARGS_ENV = JVM_ARGS_ENV;
