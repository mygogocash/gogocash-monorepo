import { describe, expect, it } from "vitest";

// Plain CJS config plugin — imported directly so the manifest mutations are
// unit-testable without a prebuild.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require("../../plugins/withGototrackUsageAccess.js");

type ManifestEntry = { $: Record<string, string> };
type Manifest = {
  $?: Record<string, string>;
  "uses-permission"?: ManifestEntry[];
  application?: Array<{
    $?: Record<string, string>;
    service?: ManifestEntry[];
    receiver?: ManifestEntry[];
  }>;
};

const FGS = "android.permission.FOREGROUND_SERVICE";
const FGS_SPECIAL = "android.permission.FOREGROUND_SERVICE_SPECIAL_USE";
const USAGE = "android.permission.PACKAGE_USAGE_STATS";
const NOTIF = "android.permission.POST_NOTIFICATIONS";
const MONITOR_SERVICE = "co.gogocash.gototrack.GototrackMonitorService";
const PROMPT_RECEIVER = "co.gogocash.gototrack.GototrackPromptReceiver";

function permissions(manifest: Manifest) {
  return (manifest["uses-permission"] ?? []).map((entry) => ({
    name: entry.$["android:name"],
    node: entry.$["tools:node"],
  }));
}

// Field bug 2026-07-11 (Play Console closed-testing release): gating the
// config plugin off removed PACKAGE_USAGE_STATS but the store AAB (vc42)
// STILL carried FOREGROUND_SERVICE + FOREGROUND_SERVICE_SPECIAL_USE — the
// local expo module modules/gototrack-detector declares them in its own
// library manifest, which merges at GRADLE time. Verified by extracting the
// compiled manifest from the actual EAS artifact. Disabled builds must now
// actively STRIP those entries with tools:node="remove", which outranks
// library manifests in the merge.
describe("gototrack manifest gate", () => {
  it("strip mode > given the module library manifest merges later > then every gototrack permission is force-removed", () => {
    const manifest: Manifest = { application: [{}] };

    plugin.applyGototrackStripManifest(manifest);

    const perms = permissions(manifest);
    for (const name of [FGS, FGS_SPECIAL, USAGE]) {
      expect(perms).toContainEqual({ name, node: "remove" });
    }
    expect(manifest.$?.["xmlns:tools"]).toBe("http://schemas.android.com/tools");
  });

  // REGRESSION (found reviewing #2215): POST_NOTIFICATIONS is NOT gototrack's to
  // strip. modules/gototrack-detector declares it, but so does expo-notifications
  // in its OWN library manifest, and that package's config plugin adds nothing to
  // the app manifest. tools:node="remove" matches by permission NAME and the app
  // manifest outranks every library manifest, so stripping it here removed it for
  // the WHOLE app. targetSdkVersion is 36 and production runs the strip branch
  // (enableGototrack defaults to "0" there), so production AABs shipped with no
  // POST_NOTIFICATIONS at all: on Android 13+ the runtime prompt can never be
  // shown and push is silently dead. Strip only what gototrack exclusively owns.
  it("strip mode > given expo-notifications shares POST_NOTIFICATIONS > then it is NOT force-removed", () => {
    const manifest: Manifest = { application: [{}] };

    plugin.applyGototrackStripManifest(manifest);

    expect(permissions(manifest)).not.toContainEqual({
      name: NOTIF,
      node: "remove",
    });
  });

  it("strip mode > given the specialUse service and receiver in the module manifest > then both components are force-removed", () => {
    const manifest: Manifest = { application: [{}] };

    plugin.applyGototrackStripManifest(manifest);

    const services = (manifest.application?.[0]?.service ?? []).map((s) => s.$);
    const receivers = (manifest.application?.[0]?.receiver ?? []).map((r) => r.$);
    expect(services).toContainEqual(
      expect.objectContaining({ "android:name": MONITOR_SERVICE, "tools:node": "remove" }),
    );
    expect(receivers).toContainEqual(
      expect.objectContaining({ "android:name": PROMPT_RECEIVER, "tools:node": "remove" }),
    );
  });

  it("strip mode > given a double application > then entries are not duplicated", () => {
    const manifest: Manifest = { application: [{}] };

    plugin.applyGototrackStripManifest(manifest);
    plugin.applyGototrackStripManifest(manifest);

    const removeEntries = permissions(manifest).filter((p) => p.name === FGS_SPECIAL);
    expect(removeEntries).toHaveLength(1);
    expect(manifest.application?.[0]?.service ?? []).toHaveLength(1);
  });

  it("enabled mode > given gototrack ships > then the additive behavior is unchanged", () => {
    const manifest: Manifest = {};

    plugin.applyGototrackUsageAccessManifest(manifest);

    const perms = permissions(manifest);
    expect(perms).toContainEqual({ name: USAGE, node: undefined });
    expect(perms).toContainEqual({ name: FGS, node: undefined });
  });

  it("plugin entry > given the app config > then the plugin is ALWAYS applied with an enabled flag", () => {
    // The conditional-spread form silently skipped the strip in disabled
    // builds — the plugin must always run so disabled builds get the removes.
    const fs = require("node:fs");
    const path = require("node:path");
    const appConfig = fs.readFileSync(
      path.resolve(__dirname, "../../app.config.js"),
      "utf8",
    );
    expect(appConfig).toMatch(
      /\["\.\/plugins\/withGototrackUsageAccess", \{ enabled: enableGototrack \}\]/,
    );
    expect(appConfig).not.toMatch(/enableGototrack \? \["\.\/plugins\/withGototrackUsageAccess"\] : \[\]/);
  });

  // #1290 item 3 — the drift guard. The strip list in the plugin is a
  // hand-copied literal, and nothing cross-read it against the library manifest
  // it exists to neutralise. The two files could diverge silently: add a sixth
  // uses-permission / service / receiver to
  // modules/gototrack-detector/.../AndroidManifest.xml and it merges into the
  // AAB at GRADLE time with every source-level test still green.
  //
  // That is precisely how EAS build vc42 shipped FOREGROUND_SERVICE_SPECIAL_USE
  // from a "disabled" plugin and tripped Play's Foreground Service declaration.
  //
  // This drives the REAL strip path over whatever the library manifest actually
  // declares today, rather than asserting a second hand-copied list — so the
  // guard cannot itself go stale.
  it("drift guard > given every entry the library manifest declares > then the plugin strips each one", () => {
    const fs = require("node:fs");
    const path = require("node:path");
    const xml = fs.readFileSync(
      path.resolve(
        __dirname,
        "../../modules/gototrack-detector/android/src/main/AndroidManifest.xml",
      ),
      "utf8",
    );

    const namesOf = (element: string): string[] => [
      ...xml.matchAll(
        new RegExp(`<${element}\\b[^>]*android:name="([^"]+)"`, "g"),
      ),
    ].map((match) => match[1]);

    const declared = {
      permissions: namesOf("uses-permission"),
      services: namesOf("service"),
      receivers: namesOf("receiver"),
    };

    // Guards the guard: a rename or a parser slip must not make this vacuous.
    expect(declared.permissions.length).toBeGreaterThan(0);
    expect(declared.services.length).toBeGreaterThan(0);
    expect(declared.receivers.length).toBeGreaterThan(0);

    const manifest: Manifest = { application: [{}] };
    plugin.applyGototrackStripManifest(manifest);

    const removed = {
      permissions: permissions(manifest)
        .filter((entry) => entry.node === "remove")
        .map((entry) => entry.name),
      services: (manifest.application?.[0]?.service ?? [])
        .filter((entry) => entry.$["tools:node"] === "remove")
        .map((entry) => entry.$["android:name"]),
      receivers: (manifest.application?.[0]?.receiver ?? [])
        .filter((entry) => entry.$["tools:node"] === "remove")
        .map((entry) => entry.$["android:name"]),
    };

    // A permission another installed library also declares is deliberately NOT
    // stripped — see SHARED_NON_GOTOTRACK_PERMISSIONS in the plugin. That
    // exclusion is itself guarded by the justification test below, so it cannot
    // become a silent escape hatch for muting this drift guard.
    const shared: string[] = plugin.SHARED_NON_GOTOTRACK_PERMISSIONS;

    const unstripped = [
      ...declared.permissions
        .filter((name) => !shared.includes(name))
        .filter((name) => !removed.permissions.includes(name))
        .map((name) => `uses-permission ${name}`),
      ...declared.services
        .filter((name) => !removed.services.includes(name))
        .map((name) => `service ${name}`),
      ...declared.receivers
        .filter((name) => !removed.receivers.includes(name))
        .map((name) => `receiver ${name}`),
    ];

    expect(
      unstripped,
      "library manifest declares entries the disabled-path plugin does not strip — " +
        "they WILL merge into the AAB at Gradle time (vc42 class)",
    ).toEqual([]);
  });

  // Guards the exclusion, so SHARED_NON_GOTOTRACK_PERMISSIONS cannot be used to
  // quietly mute the drift guard above. A permission earns its place on that
  // list ONLY because a second installed library genuinely declares it and would
  // lose it app-wide to a name-matched tools:node="remove". If that stops being
  // true, this fails and the exclusion has to be re-argued.
  it("strip allowlist > given a permission is excluded from the strip > then another installed library really declares it", () => {
    const fs = require("node:fs");
    const path = require("node:path");

    const shared: string[] = plugin.SHARED_NON_GOTOTRACK_PERMISSIONS;
    expect(shared).toEqual([NOTIF]);

    // Hoisting puts expo-notifications at the workspace root, but tolerate a
    // nested install so a hoisting change does not silently skip the check.
    const candidates = [
      "../../../../node_modules/expo-notifications/android/src/main/AndroidManifest.xml",
      "../../node_modules/expo-notifications/android/src/main/AndroidManifest.xml",
    ].map((relative) => path.resolve(__dirname, relative));
    const found = candidates.find((candidate) => fs.existsSync(candidate));

    expect(
      found,
      `expo-notifications android manifest not found — checked ${candidates.join(", ")}`,
    ).toBeTruthy();
    expect(
      fs.readFileSync(found as string, "utf8"),
      "expo-notifications no longer declares POST_NOTIFICATIONS — the reason it " +
        "is excluded from the gototrack strip list no longer holds",
    ).toContain(NOTIF);
  });

  it("module library manifest > given specialUse FGS > then service + subtype match the Play checklist", () => {
    // Play rejects missing PROPERTY_SPECIAL_USE_FGS_SUBTYPE. The string must
    // stay byte-identical to docs/gototrack-play-internal-checklist.md.
    const fs = require("node:fs");
    const path = require("node:path");
    const manifestPath = path.resolve(
      __dirname,
      "../../modules/gototrack-detector/android/src/main/AndroidManifest.xml",
    );
    const manifest = fs.readFileSync(manifestPath, "utf8");
    const checklist = fs.readFileSync(
      path.resolve(__dirname, "../../../../docs/gototrack-play-internal-checklist.md"),
      "utf8",
    );
    const subtype =
      "GoGoTrack merchant cashback detection while the customer shops in supported apps.";
    expect(manifest).toContain(MONITOR_SERVICE);
    expect(manifest).toContain('android:foregroundServiceType="specialUse"');
    expect(manifest).toContain("android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE");
    expect(manifest).toContain(subtype);
    expect(checklist).toContain(subtype);
  });

});
