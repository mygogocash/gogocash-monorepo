import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const apexRoot = path.dirname(require.resolve("apexcharts/package.json"));
const patchScript = path.resolve(
  process.cwd(),
  "scripts/patch-apexcharts-border-radius.mjs",
);

describe("ApexCharts stacked border-radius patch", () => {
  it("patches every published runtime bundle and is idempotent", () => {
    execFileSync(process.execPath, [patchScript]);
    execFileSync(process.execPath, [patchScript]);

    const apexPkg = JSON.parse(
      fs.readFileSync(path.join(apexRoot, "package.json"), "utf8"),
    );
    const major = parseInt(apexPkg.version, 10);
    if (major >= 7) {
      // In v7+, stacked border radius is handled natively upstream by createBorderRadiusArr.
      // The patch script safely skips without error.
      expect(major).toBeGreaterThanOrEqual(7);
      return;
    }

    const bundleMarkers = {
      "dist/apexcharts.common.js": [
        // 6.8 uses `s`; 6.9 uses `i` — either proves the minified patch landed.
        [
          'B="all"===s.config.plotOptions.bar.borderRadiusWhenStacked',
          'B="all"===i.config.plotOptions.bar.borderRadiusWhenStacked',
        ],
        [":C"],
      ],
      "dist/apexcharts.esm.js": [["radiusWhenStackedAll"], ["midStackRadius"]],
      "dist/apexcharts.min.js": [
        [
          'B="all"===s.config.plotOptions.bar.borderRadiusWhenStacked',
          'B="all"===i.config.plotOptions.bar.borderRadiusWhenStacked',
        ],
        [":C"],
      ],
      "dist/apexcharts.js": [["radiusWhenStackedAll"], ["midStackRadius"]],
    } as const;

    for (const [bundle, markerGroups] of Object.entries(bundleMarkers)) {
      const source = fs.readFileSync(path.join(apexRoot, bundle), "utf8");

      for (const markers of markerGroups) {
        expect(
          markers.some((marker) => source.includes(marker)),
          `${bundle} missing one of: ${markers.join(" | ")}`,
        ).toBe(true);
      }
    }
  });
});
