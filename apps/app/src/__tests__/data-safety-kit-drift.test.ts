import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

/**
 * The Play Data safety kit drifts when an SDK that collects a data type lands
 * in the binary while the paste-ready answer still says "No". The kit was
 * written before the GoGoSpend slip camera and file import, and before EAS
 * Observe, and kept answering "No" for photos, files and crash logs after all
 * three shipped. This suite ties each collecting dependency to the Data safety
 * row it forces, so adding the dependency without updating the kit fails CI.
 *
 * The reverse is deliberately not enforced: a row may say "Yes" for a data
 * type that no dependency here implies (for example the server-side address
 * and date-of-birth fields).
 */

type PackageJson = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

const packageJson = JSON.parse(
  fs.readFileSync(path.join(mobileRoot, "package.json"), "utf8"),
) as PackageJson;
const runtimeDependencies = new Set(
  Object.keys(packageJson.dependencies ?? {}),
);

const dataSafety = fs.readFileSync(
  path.join(mobileRoot, "store/play/DATA_SAFETY.md"),
  "utf8",
);

type KitRow = { label: string; cells: string[] };

const stripMarkdown = (cell: string) => cell.replace(/\*\*/g, "").trim();

/** Every markdown table row in the kit, with bold markers removed. */
function kitRows(markdown: string): KitRow[] {
  return markdown
    .split("\n")
    .filter((line) => line.trim().startsWith("|"))
    .map((line) =>
      line
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map(stripMarkdown),
    )
    .filter((cells) => cells.length >= 2 && !/^-+$/.test(cells[0] ?? ""))
    .map((cells) => ({ label: cells[0] ?? "", cells: cells.slice(1) }));
}

function findRow(label: RegExp): KitRow {
  const row = kitRows(dataSafety).find((candidate) =>
    label.test(candidate.label),
  );
  if (!row) {
    throw new Error(
      `DATA_SAFETY.md has no table row whose type matches ${label}`,
    );
  }
  return row;
}

/** The "Collected" answer is always the first cell after the type name. */
function collectedAnswer(label: RegExp): string {
  return findRow(label).cells[0] ?? "";
}

const drift: ReadonlyArray<{
  dependency: string;
  rows: readonly RegExp[];
}> = [
  // Slip photos from the camera or gallery (GoGoSpend).
  { dependency: "expo-image-picker", rows: [/^Photos\b/] },
  // CSV / XLSX / image import (GoGoSpend).
  { dependency: "expo-document-picker", rows: [/^Files and docs$/] },
  // EAS Observe + expo-app-metrics: crash handler, exit reasons, route timing.
  {
    dependency: "expo-observe",
    rows: [/^Crash logs$/, /^Diagnostics$/, /^Other app performance data$/],
  },
  // AdMob reads the Android advertising ID once ads are served.
  {
    dependency: "react-native-google-mobile-ads",
    rows: [/^Device or other IDs$/],
  },
];

describe("Play Data safety kit > collecting dependencies", () => {
  it("given the drift table > then every dependency it names is still a real runtime dependency", () => {
    // Keeps the table honest: a renamed or removed package would otherwise
    // turn its rows below into assertions that never run.
    for (const { dependency } of drift) {
      expect(runtimeDependencies.has(dependency), dependency).toBe(true);
    }
  });

  it.each(
    drift.flatMap(({ dependency, rows }) =>
      rows.map((row) => ({ dependency, row })),
    ),
  )(
    "given $dependency is a dependency > then the $row row is declared collected",
    ({ dependency, row }) => {
      if (!runtimeDependencies.has(dependency)) return;
      const answer = collectedAnswer(row);
      expect(
        answer,
        `${dependency} ships in the binary, so ${row} cannot be answered "${answer}"`,
      ).toMatch(/^Yes\b/);
    },
  );

  it("given AdMob is in the binary > then Device or other IDs lists Advertising and says it is shared with Google", () => {
    const deviceIds = findRow(/^Device or other IDs$/);
    expect(deviceIds.cells.join(" ")).toMatch(/Advertising/);
    expect(deviceIds.cells.join(" ")).toMatch(/App functionality/);
    expect(dataSafety).toMatch(/Shared = Yes/i);
    expect(dataSafety).toMatch(/recipient \*\*Google\*\*/);
  });

  it("given AdMob is in the binary > then no paste-ready store text says the app serves no ads, and the Advertising ID declaration is Yes", () => {
    // The appeal paste once said "We do not serve ads" while the AAB carried
    // the AdMob SDK and the AD_ID permission. Play compares answers with the
    // binary, not with the rewarded-ads flag.
    expect(runtimeDependencies.has("react-native-google-mobile-ads")).toBe(
      true,
    );
    const declarations = fs.readFileSync(
      path.join(mobileRoot, "store/play/DECLARATIONS.md"),
      "utf8",
    );
    const launchRunbook = fs.readFileSync(
      path.join(mobileRoot, "../../docs/PLAYSTORE_LAUNCH.md"),
      "utf8",
    );
    const noAdsClaim = /\b(?:do not|don't|never) serve ads\b|\*\*no ads\*\*/i;
    expect(declarations).not.toMatch(noAdsClaim);
    expect(launchRunbook).not.toMatch(noAdsClaim);
    expect(declarations).toMatch(
      /Does your app use advertising ID\?\s*\*\*Yes\.?\*\*/,
    );
  });

  it("given the Play Integrity native module ships > then the kit declares its fraud-prevention collection, retention and no sharing", () => {
    const moduleConfig = path.join(
      mobileRoot,
      "modules/play-integrity/expo-module.config.json",
    );
    expect(fs.existsSync(moduleConfig)).toBe(true);

    // Play Integrity's device attestation is counted in the Device IDs row.
    const deviceIds = findRow(/^Device or other IDs$/);
    expect(deviceIds.cells[0]).toMatch(/^Yes\b/);
    expect(deviceIds.cells[1]).toMatch(/Fraud prevention/i);

    // Only this section may satisfy the checks below, not later ones.
    const start = dataSafety.indexOf("## Play Integrity");
    expect(start).toBeGreaterThanOrEqual(0);
    const rest = dataSafety.slice(start + 1);
    const ends = [rest.indexOf("\n## "), rest.indexOf("\n---")].filter(
      (index) => index >= 0,
    );
    const section = dataSafety.slice(
      start,
      ends.length > 0 ? start + 1 + Math.min(...ends) : undefined,
    );
    expect(section.startsWith("## Play Integrity")).toBe(true);
    expect(section).toMatch(/Fraud prevention/i);
    expect(section).toMatch(/90 days/);
    expect(section).toMatch(/not shared|never shared/i);
    expect(section).toMatch(/not sold|never sold/i);
  });

  it("given the native PostHog client leaves GeoIP on > then Approximate location is declared collected", () => {
    // PostHog derives a coarse location from the request IP unless the client
    // opts out. Until `disableGeoip: true` lands, the kit must say Yes.
    const posthogClient = fs.readFileSync(
      path.join(mobileRoot, "src/analytics/createPostHogClient.native.ts"),
      "utf8",
    );
    if (/disableGeoip:\s*true/.test(posthogClient)) return;
    expect(collectedAnswer(/^Approximate location$/)).toMatch(/^Yes\b/);
  });
});
