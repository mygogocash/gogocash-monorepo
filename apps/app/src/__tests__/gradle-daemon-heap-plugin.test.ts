import { createRequire } from "node:module";

import { afterEach, describe, expect, it } from "vitest";

const requireFromTest = createRequire(import.meta.url);

type GradleProperty =
  | { type: "property"; key: string; value: string }
  | { type: "comment"; value: string };

type GradleDaemonHeapConfig = {
  name: string;
  slug: string;
  mods?: { android?: Record<string, unknown> };
};

type GradleDaemonHeapPlugin = ((
  config: GradleDaemonHeapConfig,
) => GradleDaemonHeapConfig) & {
  applyGradleDaemonHeap: (
    props: GradleProperty[],
    jvmArgs: string,
  ) => GradleProperty[];
  JVM_ARGS_ENV: string;
};

const plugin = requireFromTest(
  "../../plugins/withGradleDaemonHeap.js",
) as GradleDaemonHeapPlugin;

const TEMPLATE_JVM_ARGS = "-Xmx2048m -XX:MaxMetaspaceSize=512m";
const EAS_JVM_ARGS =
  "-Xmx8g -XX:+HeapDumpOnOutOfMemoryError -Dfile.encoding=UTF-8";

function jvmArgsEntries(props: GradleProperty[]) {
  return props.filter(
    (entry) => entry.type === "property" && entry.key === "org.gradle.jvmargs",
  );
}

describe("Gradle daemon heap plugin (#3126)", () => {
  const originalJvmArgs = process.env[plugin.JVM_ARGS_ENV];

  afterEach(() => {
    if (originalJvmArgs === undefined) {
      delete process.env[plugin.JVM_ARGS_ENV];
    } else {
      process.env[plugin.JVM_ARGS_ENV] = originalJvmArgs;
    }
  });

  it("given the template's jvmargs > then the EAS heap replaces it", () => {
    const props: GradleProperty[] = [
      { type: "comment", value: "Project-wide Gradle settings." },
      { type: "property", key: "org.gradle.jvmargs", value: TEMPLATE_JVM_ARGS },
    ];

    const next = plugin.applyGradleDaemonHeap(props, EAS_JVM_ARGS);

    expect(jvmArgsEntries(next)).toEqual([
      { type: "property", key: "org.gradle.jvmargs", value: EAS_JVM_ARGS },
    ]);
    expect(next[0]).toEqual({
      type: "comment",
      value: "Project-wide Gradle settings.",
    });
  });

  it("given no jvmargs line > then it is added once", () => {
    const next = plugin.applyGradleDaemonHeap([], EAS_JVM_ARGS);

    expect(jvmArgsEntries(next)).toEqual([
      { type: "property", key: "org.gradle.jvmargs", value: EAS_JVM_ARGS },
    ]);
  });

  it("given the env unset > then the config is returned without a gradle.properties mod", () => {
    delete process.env[plugin.JVM_ARGS_ENV];

    const result = plugin({ name: "x", slug: "x" });

    expect(result.mods?.android?.gradleProperties).toBeUndefined();
  });

  it("given the env set > then a gradle.properties mod is registered", () => {
    process.env[plugin.JVM_ARGS_ENV] = EAS_JVM_ARGS;

    const result = plugin({ name: "x", slug: "x" });

    expect(typeof result.mods?.android?.gradleProperties).toBe("function");
  });
});
