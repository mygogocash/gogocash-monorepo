import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  bundledGoogleMobileAdsSdkVersion,
  googleMobileAdsSdkOverrides,
} from "../test-support/googleMobileAdsSdk";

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
  // Camera and gallery. GoGoSpend's slip photos left the JS with #6834; the
  // consent screen's Camera & photos row still asks through this module.
  { dependency: "expo-image-picker", rows: [/^Photos\b/] },
  // File import. No JS opens it since GoGoSpend left (#6834), but the native
  // module and its plugin ship until a native release drops them, so the row
  // stays Yes until then.
  { dependency: "expo-document-picker", rows: [/^Files and docs$/] },
  // EAS Observe + expo-app-metrics: crash handler, exit reasons, route timing.
  {
    dependency: "expo-observe",
    rows: [/^Crash logs$/, /^Diagnostics$/, /^Other app performance data$/],
  },
  // AdMob reads the Android advertising ID once ads are served, and Google's
  // disclosure for the SDK also lists the IP address (general location), app
  // launches, taps and video views, and app and SDK diagnostics (#4009).
  {
    dependency: "react-native-google-mobile-ads",
    rows: [
      /^Device or other IDs$/,
      /^Approximate location$/,
      /^App interactions$/,
      /^Diagnostics$/,
    ],
  },
];

/**
 * The text of one `## ` section of the kit, up to the next `## ` heading or
 * `---` rule, so a check cannot be satisfied by a later section.
 */
function kitSection(heading: string): string {
  const start = dataSafety.indexOf(`\n${heading}\n`);
  if (start < 0) {
    throw new Error(`DATA_SAFETY.md has no "${heading}" section`);
  }
  const rest = dataSafety.slice(start + heading.length + 2);
  const ends = [rest.indexOf("\n## "), rest.indexOf("\n---")].filter(
    (index) => index >= 0,
  );
  return rest.slice(0, ends.length > 0 ? Math.min(...ends) : undefined);
}

/** The data types Google's Mobile Ads SDK collects and shares (#4009). */
const AD_SDK_SHARED_TYPES = [
  "Device or other IDs",
  "Approximate location",
  "App interactions",
  "Diagnostics",
] as const;

/** Google's purposes for those types, as the Play Console words them (#4009). */
const AD_SDK_PURPOSES = [
  /Advertising or marketing/,
  /\bAnalytics\b/,
  /Fraud prevention, security, and compliance/,
] as const;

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

  it.each(AD_SDK_SHARED_TYPES)(
    "given AdMob is in the binary > then the %s row carries Advertising, Analytics and Fraud prevention and says it is shared with Google (#4009)",
    (type) => {
      // Google's Play disclosure for the Mobile Ads SDK: the IP address, user
      // product interactions, diagnostics and device identifiers are collected
      // and shared for advertising, analytics and fraud prevention. The purpose
      // names are the Play Console's own labels, so the founder can tick them.
      const row = findRow(new RegExp(`^${type}$`));
      const [collected = "", purpose = "", notes = ""] = row.cells;
      expect(collected).toMatch(/^Yes\b/);
      for (const playPurpose of AD_SDK_PURPOSES) {
        expect(purpose, `${type} purposes`).toMatch(playPurpose);
      }
      expect(notes, `${type} notes`).toMatch(/shared with Google/i);
    },
  );

  it("given AdMob is in the binary > then the Advertising ID declaration ticks the same three purposes as the Device or other IDs row (#4009)", () => {
    // The founder pastes the Advertising ID declaration from DECLARATIONS.md.
    // Play compares it with the Data safety answer for the same identifier.
    const declarations = fs.readFileSync(
      path.join(mobileRoot, "store/play/DECLARATIONS.md"),
      "utf8",
    );
    const start = declarations.indexOf("### Advertising ID");
    expect(
      start,
      "DECLARATIONS.md has an Advertising ID section",
    ).toBeGreaterThanOrEqual(0);
    const rest = declarations.slice(start + 1);
    const ends = [
      rest.indexOf("\n## "),
      rest.indexOf("\n### "),
      rest.indexOf("\n---"),
    ].filter((index) => index >= 0);
    // Markdown wraps lines anywhere, so compare with whitespace collapsed.
    const section = declarations
      .slice(start, ends.length > 0 ? start + 1 + Math.min(...ends) : undefined)
      .replace(/\s+/g, " ");
    for (const playPurpose of AD_SDK_PURPOSES) {
      expect(section, "Advertising ID purposes").toMatch(playPurpose);
    }
    expect(section).toMatch(
      /shared with Google\*\* for advertising, analytics and fraud prevention/,
    );
    expect(section).not.toMatch(/shared with Google\*\* for advertising \(/);
  });

  it("given AdMob is in the binary > then the launch runbook's Data safety summary names all four types shared with Google (#4009)", () => {
    const launchRunbook = fs.readFileSync(
      path.join(mobileRoot, "../../docs/PLAYSTORE_LAUNCH.md"),
      "utf8",
    );
    const start = launchRunbook.indexOf(
      "Summary (re-derive from the exact AAB before submit):",
    );
    expect(
      start,
      "PLAYSTORE_LAUNCH.md has the Data safety summary",
    ).toBeGreaterThanOrEqual(0);
    // The summary is one bullet list: from its first item to the blank line.
    const listStart = launchRunbook.indexOf("\n- ", start);
    const listEnd = launchRunbook.indexOf("\n\n", listStart);
    const summary = launchRunbook.slice(
      listStart,
      listEnd < 0 ? undefined : listEnd,
    );
    const sharedLine = summary
      .split("\n- ")
      .map((item) => item.replace(/\s+/g, " "))
      .find((item) => /shared with Google/i.test(item));
    expect(
      sharedLine,
      "a summary item for the ad SDK's shared types",
    ).toBeDefined();
    for (const type of AD_SDK_SHARED_TYPES) {
      expect(sharedLine).toContain(type);
    }
    expect(sharedLine).toMatch(/advertising, analytics and fraud prevention/);
  });

  it("given AdMob is in the binary > then the Data sharing section names Google as the recipient of each ad SDK type, with all three purposes (#4009)", () => {
    const sharing = kitSection("## Data sharing");
    expect(sharing).toMatch(/Shared = Yes/);
    expect(sharing).toMatch(/recipient \*\*Google\*\*/);
    expect(sharing).toMatch(/\*\*Advertising or marketing\*\*/);
    expect(sharing).toMatch(/\*\*Analytics\*\*/);
    expect(sharing).toMatch(
      /\*\*Fraud prevention, security, and compliance\*\*/,
    );
    const sharedTypes = kitRows(sharing).map((row) => row.label);
    for (const type of AD_SDK_SHARED_TYPES) {
      expect(sharedTypes, `${type} is listed as shared`).toContain(type);
    }
    // The old wording carved out only the advertising ID, which left the other
    // three types answered "not shared".
    expect(sharing).not.toMatch(
      /every type marked Collected except \*\*Device or other IDs\*\*/,
    );
  });

  it("given AdMob is in the binary > then the evidence table traces the ad SDK's shared types to the dependency and Google's disclosure (#4009)", () => {
    const evidence = kitSection("## Evidence — where each answer comes from");
    const row = kitRows(evidence).find((candidate) =>
      /shared with Google/i.test(candidate.label),
    );
    expect(row, "an evidence row for the ad SDK's shared types").toBeDefined();
    for (const type of AD_SDK_SHARED_TYPES) {
      expect(row?.label).toContain(type);
    }
    const sources = row?.cells[0] ?? "";
    expect(sources).toContain("react-native-google-mobile-ads");
    expect(sources).toContain("EXPO_PUBLIC_ENABLE_REWARDED_ADS");
    expect(sources).toContain(
      "https://developers.google.com/admob/android/privacy/play-data-disclosure",
    );
  });

  it("given AdMob is in the binary > then the evidence row names the SDK version the AAB ships, so a bump forces a re-read of Google's disclosure (#4009)", () => {
    // Google's page covers only the latest SDK, which can be newer than the one
    // in the AAB. The row records both; bumping the dependency fails here until
    // someone re-reads the disclosure for the version that ships.
    const evidence = kitSection("## Evidence — where each answer comes from");
    const row = kitRows(evidence).find((candidate) =>
      /shared with Google/i.test(candidate.label),
    );
    const shipped = bundledGoogleMobileAdsSdkVersion(mobileRoot, "android");
    expect(row?.cells.join(" ")).toContain(`the AAB ships ${shipped}`);
    expect(row?.cells.join(" ")).toMatch(/read for \d+\.\d+\.\d+/);
  });

  it("given AdMob is in the binary > then nothing in the app pins another ads SDK, so the version the evidence row names is the one the AAB links (#4009)", () => {
    // build.gradle reads sdkVersions.android.googleMobileAds. A direct
    // play-services-ads dependency in a config plugin or a local module would
    // win Gradle's version resolution, and the row above would name the wrong
    // SDK while its test still passed.
    expect(googleMobileAdsSdkOverrides(mobileRoot)).toEqual([]);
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
