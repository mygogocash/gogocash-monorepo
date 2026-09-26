import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import mobileExpoConfig from "../../app.config";

// Plain CJS config plugin — imported directly so the source rewrite is
// unit-testable without a prebuild.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require("../../plugins/withLineLoginActivityAccessor.js");

// The upstream 6.0.1 shape, inline: the installed copy may already have been
// rewritten by a local prebuild, which would skip the rewrite branch.
const UPSTREAM_SOURCE = `    override fun login(args: ReadableMap, promise: Promise) {
        val activity = currentActivity
            ?: return promise.reject("NO_ACTIVITY", "Activity is not available", null)
    }
`;

function installedModuleSource() {
  const manifest = require.resolve(
    "@xmartlabs/react-native-line/package.json",
    { paths: [join(__dirname, "../..")] },
  );
  return readFileSync(
    join(
      dirname(manifest),
      "android/src/main/java/com/xmartlabs/line/LineLoginModule.kt",
    ),
    "utf8",
  );
}

describe("LINE Login currentActivity accessor fix", () => {
  it("rewrites the accessor React Native 0.88 removed", () => {
    const fixed = plugin.fixLineLoginActivityAccessor(UPSTREAM_SOURCE);

    expect(fixed).toContain(
      "val activity = reactApplicationContext.currentActivity\n",
    );
    expect(fixed).not.toMatch(/(?<![.\w])currentActivity\b/);
  });

  it("leaves an already fixed module unchanged", () => {
    const fixed = plugin.fixLineLoginActivityAccessor(UPSTREAM_SOURCE);

    expect(plugin.fixLineLoginActivityAccessor(fixed)).toBe(fixed);
  });

  it("recognises the installed module, whether upstream or already rewritten", () => {
    const fixed = plugin.fixLineLoginActivityAccessor(installedModuleSource());

    expect(fixed).toContain(
      "val activity = reactApplicationContext.currentActivity",
    );
    expect(fixed).not.toMatch(/(?<![.\w])currentActivity\b/);
  });

  it("fails loudly when the module no longer reads the activity at all", () => {
    expect(() =>
      plugin.fixLineLoginActivityAccessor("class LineLoginModule {}\n"),
    ).toThrow(/LineLoginModule/);
  });

  it("is applied to every build, including ones without LINE login configured", () => {
    const config = mobileExpoConfig({ config: {} } as Parameters<
      typeof mobileExpoConfig
    >[0]);

    expect(config.plugins).not.toContain("./plugins/withLineAndroidLogin");
    expect(config.plugins).toContain("./plugins/withLineLoginActivityAccessor");
  });
});
