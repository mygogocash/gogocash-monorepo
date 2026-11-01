import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { GUIDE_LINE } from "@mobile/design/guide/guideTokens";
import {
  exportedKitParts,
  scanKitTouchables,
  type KitSource,
} from "@mobile/test-support/guideTouchTargets";

/*
 * The design guide kit's safety check (#3352). Every touchable in
 * src/design/guide reaches 44pt by its size or its hitSlop, and every control
 * a screen reader lands on has a spoken name and a role. The rules and the
 * way sizes are read are in test-support/guideTouchTargets.ts.
 *
 * The files come from the folder itself, never from a list: the spend tap
 * guard read a hand-kept list of files and missed the stylesheet with the 36pt
 * Open Settings button (#2669). Two floors stop the scan from passing over
 * nothing: the files it finds and the touchables it finds, today's counts.
 * Lower one only when a file or a control really leaves the kit.
 */

const appRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const kitDir = path.join(appRoot, "src/design/guide");

/** Every source file under the kit folder, at any depth; tests and type declarations aside. */
function kitFiles(dir = kitDir): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return kitFiles(full);
    const isSource =
      /\.tsx?$/.test(entry.name) &&
      !/\.(?:test|spec)\.tsx?$/.test(entry.name) &&
      !entry.name.endsWith(".d.ts");
    return isSource
      ? [path.relative(kitDir, full).split(path.sep).join("/")]
      : [];
  });
}

const sources: KitSource[] = kitFiles().map((file) => ({
  file,
  text: fs.readFileSync(path.join(kitDir, file), "utf8"),
}));
const lineHeights = GUIDE_LINE;
const touchables = scanKitTouchables(sources, { lineHeights });

/** 27 on 1 Nov 2026: 13 .tsx parts and 14 .ts models, tokens and hooks. */
const KIT_FILE_FLOOR = 27;
/** 17 on 1 Nov 2026, across 8 files. */
const TOUCHABLE_FLOOR = 17;
/** 58 on 1 Nov 2026: 41 components and 17 hooks. */
const PART_FLOOR = 58;

/**
 * Touchables whose 44pt floor the source cannot prove, keyed by touchable and
 * never by size, each with why it holds on screen or the open point it waits
 * on. A fix that adds only hitSlop or a label belongs in the kit, not here.
 */
const FLOOR_NOT_PROVEN: ReadonlyMap<string, string> = new Map([
  [
    "GuideSheet.tsx > GuideSheet > Pressable",
    "the dim backdrop fills the screen above the panel (flex: 1): its size comes from the window, not the source",
  ],
  [
    "GuideShareSheet.tsx > GuideShareTile > MotionPressable",
    "sized by the tile its caller passes: every caller passes a 56 tile, so the column is 56 + 8 + 16 = 80 tall",
  ],
  [
    "GuideBlocks.tsx > GuideSearch > TextInput",
    "open point (#3352): the field is one 20pt line inside the 44pt search pill, so a tap on the pill's edge does not focus it; stretching it to the pill is a size change, left for the owner with a device check",
  ],
]);

/** Touchables exempt from the spoken-name and role rule, with why. */
const SILENT_BY_DESIGN: ReadonlyMap<string, string> = new Map([
  [
    "GuideSheet.tsx > GuideSheet > Pressable",
    "the dim backdrop is hidden from screen readers (accessible={false}); they close the sheet with its labelled 44pt close button",
  ],
]);

function probe(text: string) {
  return scanKitTouchables([{ file: "Probe.tsx", text }], { lineHeights });
}

describe("guide kit touch targets > the scan bites", () => {
  it("fails a 32pt button with no slop", () => {
    const [button] = probe(`
      export function ProbeButton({ onPress }: { onPress(): void }) {
        return (
          <MotionPressable accessibilityRole="button" onPress={onPress} style={{ height: 32, paddingHorizontal: 16 }}>
            <GText size={14}>Go</GText>
          </MotionPressable>
        );
      }
    `);
    expect(button.key).toBe("Probe.tsx > ProbeButton > MotionPressable");
    expect(button.floor).toEqual([
      "32 tall + 0 above + 0 below = 32, under 44",
    ]);
    expect(button.spoken).toEqual([]);
  });

  it("passes the same button once 6 slop above and below makes up the 12", () => {
    const [button] = probe(`
      export function ProbeButton({ onPress }: { onPress(): void }) {
        return (
          <MotionPressable accessibilityRole="button" hitSlop={{ bottom: 6, top: 6 }} onPress={onPress} style={{ height: 32 }}>
            <GText size={14}>Go</GText>
          </MotionPressable>
        );
      }
    `);
    expect(button.floor).toEqual([]);
  });

  it("fails an icon-only Pressable with no accessibilityLabel, and passes it with one", () => {
    const close = (label: string) => `
      export function ProbeClose({ onPress }: { onPress(): void }) {
        return (
          <Pressable ${label} accessibilityRole="button" onPress={onPress} style={{ height: 44, width: 44 }}>
            <X size={20} />
          </Pressable>
        );
      }
    `;
    const [silent] = probe(close(""));
    expect(silent.key).toBe("Probe.tsx > ProbeClose > Pressable");
    expect(silent.floor).toEqual([]);
    expect(silent.spoken).toEqual([
      "no words inside and no accessibilityLabel",
    ]);
    expect(probe(close('accessibilityLabel="Close"'))[0].spoken).toEqual([]);
  });

  it("checks an icon-only control's width as well as its height", () => {
    const [chip] = probe(`
      export function ProbeChip({ onPress }: { onPress(): void }) {
        return (
          <MotionPressable accessibilityLabel="More" accessibilityRole="button" hitSlop={{ bottom: 12, top: 12 }} onPress={onPress}>
            <DotsThree size={20} />
          </MotionPressable>
        );
      }
    `);
    expect(chip.floor).toEqual(["20 wide + 0 left + 0 right = 20, under 44"]);
  });

  it("checks a slop worked out from the control's own height branch by branch", () => {
    const sized = (slop: string) => `
      function slop(height: number) {
        const extra = Math.max(0, (44 - height) / 2);
        return { bottom: ${slop}, left: 8, right: 8, top: ${slop} };
      }
      export function ProbeSized({ onPress, small }: { onPress(): void; small: boolean }) {
        const height = small ? 32 : 52;
        return (
          <MotionPressable accessibilityLabel="Go" accessibilityRole="button" hitSlop={slop(height)} onPress={onPress} style={{ height }}>
            <GText size={14}>Go</GText>
          </MotionPressable>
        );
      }
    `;
    expect(probe(sized("extra"))[0].floor).toEqual([]);
    expect(probe(sized("4"))[0].floor).toEqual([
      "32 tall + 4 above + 4 below = 40, under 44",
    ]);
  });

  it("fails an icon-only control whose label comes from an optional prop", () => {
    const [round] = probe(`
      export function ProbeRound({ label, onPress }: { label?: string; onPress(): void }) {
        return (
          <MotionPressable accessibilityLabel={label} accessibilityRole="button" onPress={onPress} style={{ height: 44, width: 44 }}>
            <X size={20} />
          </MotionPressable>
        );
      }
    `);
    expect(round.spoken).toEqual([
      "its accessibilityLabel comes from the optional label prop and may be missing",
    ]);
  });

  it("fails a size it cannot read instead of passing it", () => {
    const [button] = probe(`
      import { buttonStyle } from "@mobile/somewhere";
      export function ProbeOpaque({ onPress }: { onPress(): void }) {
        return (
          <MotionPressable accessibilityRole="button" onPress={onPress} style={buttonStyle}>
            <GText size={14}>Go</GText>
          </MotionPressable>
        );
      }
    `);
    expect(button.floor).toEqual([
      "its height cannot be read (a style the scan cannot read)",
    ]);
  });
});

describe("guide kit touch targets > the kit", () => {
  it(`finds the kit by pattern, at least ${KIT_FILE_FLOOR} files`, () => {
    expect(
      sources.length,
      `found ${sources.length} kit files:\n${sources.map((s) => s.file).join("\n")}`,
    ).toBeGreaterThanOrEqual(KIT_FILE_FLOOR);
  });

  it(`finds at least ${TOUCHABLE_FLOOR} touchables in it`, () => {
    expect(
      touchables.length,
      `found:\n${touchables.map((t) => t.key).join("\n")}`,
    ).toBeGreaterThanOrEqual(TOUCHABLE_FLOOR);
  });

  it("every touchable reaches 44pt by its size or its slop, except the listed ones", () => {
    const short = touchables
      .filter((t) => t.floor.length > 0 && !FLOOR_NOT_PROVEN.has(t.key))
      .map((t) => `${t.key} (line ${t.line}): ${t.floor.join("; ")}`);
    expect(short, `under the 44pt floor:\n${short.join("\n")}`).toEqual([]);
  });

  it("every touchable has a spoken name and a role, except the listed ones", () => {
    const silent = touchables
      .filter((t) => t.spoken.length > 0 && !SILENT_BY_DESIGN.has(t.key))
      .map((t) => `${t.key} (line ${t.line}): ${t.spoken.join("; ")}`);
    expect(
      silent,
      `without a spoken name or role:\n${silent.join("\n")}`,
    ).toEqual([]);
  });

  it("every listed exception still names a touchable that still needs it", () => {
    const byKey = new Map(touchables.map((t) => [t.key, t]));
    const stale = [
      ...[...FLOOR_NOT_PROVEN.keys()]
        .filter((key) => !byKey.get(key)?.floor.length)
        .map((key) => `${key} (44pt floor)`),
      ...[...SILENT_BY_DESIGN.keys()]
        .filter((key) => !byKey.get(key)?.spoken.length)
        .map((key) => `${key} (spoken name)`),
    ];
    expect(
      stale,
      `gone, or now proven; remove from the list:\n${stale.join("\n")}`,
    ).toEqual([]);
  });
});

describe("guide kit touch targets > the props table", () => {
  it("apps/app/docs/design_system.md lists every exported kit component and hook", () => {
    const doc = fs.readFileSync(
      path.join(appRoot, "docs/design_system.md"),
      "utf8",
    );
    const start = doc.indexOf("## 6. Design guide kit");
    expect(start, "the Design guide kit section is missing").toBeGreaterThan(
      -1,
    );
    const section = doc.slice(start);
    const parts = exportedKitParts(sources);
    expect(parts.length).toBeGreaterThanOrEqual(PART_FLOOR);
    const missing = parts.filter((name) => !section.includes(`\`${name}\``));
    expect(missing, `not in the props table:\n${missing.join("\n")}`).toEqual(
      [],
    );
  });
});
