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
 * Open Settings button (#2669). Three floors stop the scan from passing over
 * nothing: the files it finds, the touchables it finds and the exported parts
 * it finds, today's counts. Lower one only when a file, a control or a part
 * really leaves the kit.
 */

const appRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const kitDir = path.join(appRoot, "src/design/guide");

/** The files the scan reads: TypeScript and JavaScript, with or without JSX. */
const SCANNED = /\.[jt]sx?$/;
/** Tests and type declarations sit beside the kit but draw nothing. */
const SKIPPED = /\.(?:test|spec)\.[jt]sx?$|\.d\.ts$/;

/** Every file under the kit folder, at any depth, relative to it. */
function filesUnder(dir = kitDir): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(full);
    return [path.relative(kitDir, full).split(path.sep).join("/")];
  });
}

const kitFiles = filesUnder();
const sources: KitSource[] = kitFiles
  .filter((file) => SCANNED.test(file) && !SKIPPED.test(file))
  .map((file) => ({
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

type Listed = {
  readonly reason: string;
  readonly floor: readonly string[];
  readonly spoken: readonly string[];
};

/**
 * Touchables that fail on purpose, each with why and with the exact problems
 * that reason covers. Any other problem on a listed control fails the test,
 * and so does fixing it: then the entry goes. A fix that adds only hitSlop or
 * a label belongs in the kit, not here.
 */
const LISTED: ReadonlyMap<string, Listed> = new Map([
  [
    "GuideSheet.tsx > GuideSheet > Pressable",
    {
      floor: ["0 tall + 0 above + 0 below = 0, under 44"],
      reason:
        "the dim backdrop fills the screen above the panel (flex: 1), so its size comes from the window, not the source; it is hidden from screen readers, which close the sheet with its labelled 44pt close button",
      spoken: [
        "hidden from screen readers (accessible={false})",
        "no words inside and no accessibilityLabel",
        "no accessibilityRole",
      ],
    },
  ],
  [
    "GuideShareSheet.tsx > GuideShareTile > MotionPressable",
    {
      floor: ["16 tall + 0 above + 0 below = 16, under 44"],
      reason:
        "sized by the tile its caller passes: every caller passes a 56 tile, so the column is 56 + 8 + 16 = 80 tall",
      spoken: [],
    },
  ],
  [
    "GuideBlocks.tsx > GuideSearch > TextInput",
    {
      floor: ["20 tall + 0 above + 0 below = 20, under 44"],
      reason:
        "open point (#3352): the field is one 20pt line inside the 44pt search pill, so a tap on the pill's edge does not focus it; stretching it to the pill is a size change, left for the owner with a device check",
      spoken: [],
    },
  ],
]);

type Found = {
  readonly key: string;
  readonly floor: readonly string[];
  readonly spoken: readonly string[];
};

/** Scans hand-written kit files; the first is Probe.tsx unless named. */
function probe(text: string, ...more: [string, string][]): Found[] {
  const files: KitSource[] = [
    { file: "Probe.tsx", text },
    ...more.map(([file, body]) => ({ file, text: body })),
  ];
  return scanKitTouchables(files, { lineHeights }).map(
    ({ floor, key, spoken }) => ({ floor, key, spoken }),
  );
}

/** A GText like the kit's: words at a guide size, drawing no touchable of its own. */
const GTEXT: [string, string] = [
  "GuideText.tsx",
  `
  import { Text, type TextProps } from "react-native";
  export function GText({ size, ...rest }: TextProps & { size: number }) {
    return <Text {...rest} style={{ fontSize: size }} />;
  }
`,
];

/** A 44 by 44 icon-only Pressable, given the props under test. */
function iconButton(props: string, extra = ""): string {
  return `
  import { Pressable, View } from "react-native";
  ${extra}
  export function P({ label, on, onPress }: { label?: string; on: boolean; onPress(): void }) {
    return (
      <Pressable ${props} onPress={onPress} style={{ height: 44, width: 44 }}>
        <X size={20} />
      </Pressable>
    );
  }
`;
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
    expect(button).toEqual({
      floor: ["32 tall + 0 above + 0 below = 32, under 44"],
      key: "Probe.tsx > ProbeButton > MotionPressable",
      spoken: [],
    });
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
    const [silent] = probe(iconButton('accessibilityRole="button"'));
    expect(silent).toEqual({
      floor: [],
      key: "Probe.tsx > P > Pressable",
      spoken: ["no words inside and no accessibilityLabel"],
    });
    expect(
      probe(
        iconButton('accessibilityLabel="Close" accessibilityRole="button"'),
      )[0].spoken,
    ).toEqual([]);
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
    const [round] = probe(
      iconButton('accessibilityLabel={label} accessibilityRole="button"'),
    );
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

describe("guide kit touch targets > the scan finds every kind of control", () => {
  const cases: readonly {
    name: string;
    text: string;
    found: Found[];
    more?: [string, string][];
  }[] = [
    {
      name: "GText with an onPress (a kit part that draws no touchable)",
      text: `import { GText } from "./GuideText";
      export function P({ onPress }: { onPress(): void }) { return <GText onPress={onPress} size={12}>Terms</GText>; }`,
      found: [
        {
          floor: ["16 tall + 0 above + 0 below = 16, under 44"],
          key: "Probe.tsx > P > GText",
          spoken: ["no accessibilityRole"],
        },
      ],
      more: [GTEXT],
    },
    {
      name: "a createAnimatedComponent(Pressable)",
      text: `import { Pressable } from "react-native";
      import Animated from "react-native-reanimated";
      const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
      export function P({ onPress }: { onPress(): void }) { return <AnimatedPressable accessibilityLabel="Go" accessibilityRole="button" onPress={onPress} style={{ height: 20, width: 20 }} />; }`,
      found: [
        {
          floor: [
            "20 tall + 0 above + 0 below = 20, under 44",
            "20 wide + 0 left + 0 right = 20, under 44",
          ],
          key: "Probe.tsx > P > AnimatedPressable",
          spoken: [],
        },
      ],
    },
    {
      name: "a constant alias of Pressable",
      text: `import { Pressable } from "react-native";
      const Tap = Pressable;
      export function P({ onPress }: { onPress(): void }) { return <Tap accessibilityLabel="Go" accessibilityRole="button" onPress={onPress} style={{ height: 20, width: 20 }} />; }`,
      found: [
        {
          floor: [
            "20 tall + 0 above + 0 below = 20, under 44",
            "20 wide + 0 left + 0 right = 20, under 44",
          ],
          key: "Probe.tsx > P > Tap",
          spoken: [],
        },
      ],
    },
    {
      name: "an imported alias of Pressable with spread handlers",
      text: `import { Pressable as Tap } from "react-native";
      export function P({ onPress }: { onPress(): void }) { const press = { onPress }; return <Tap {...press} accessibilityLabel="Go" accessibilityRole="button" style={{ height: 44, width: 44 }} />; }`,
      found: [
        {
          floor: ["spreads props the scan cannot read"],
          key: "Probe.tsx > P > Tap",
          spoken: [],
        },
      ],
    },
    {
      name: "a local icon with an onPress",
      text: `import { X } from "@mobile/theme/icons";
      export function P({ onPress }: { onPress(): void }) { const Icon = X; return <Icon onPress={onPress} size={16} />; }`,
      found: [
        {
          floor: [
            "16 tall + 0 above + 0 below = 16, under 44",
            "16 wide + 0 left + 0 right = 16, under 44",
          ],
          key: "Probe.tsx > P > Icon",
          spoken: [
            "no words inside and no accessibilityLabel",
            "no accessibilityRole",
          ],
        },
      ],
    },
    {
      name: "a View with onClick",
      text: `import { View } from "react-native";
      export function P({ onPress }: { onPress(): void }) { return <View accessibilityLabel="Go" onClick={onPress} role="button" style={{ height: 20, width: 20 }} />; }`,
      found: [
        {
          floor: [
            "20 tall + 0 above + 0 below = 20, under 44",
            "20 wide + 0 left + 0 right = 20, under 44",
          ],
          key: "Probe.tsx > P > View",
          spoken: [],
        },
      ],
    },
    {
      name: "a View with a responder",
      text: `import { View } from "react-native";
      export function P({ onPress }: { onPress(): void }) { return <View accessibilityLabel="Go" accessibilityRole="button" onResponderRelease={onPress} onStartShouldSetResponder={() => true} style={{ height: 20, width: 44 }} />; }`,
      found: [
        {
          floor: ["20 tall + 0 above + 0 below = 20, under 44"],
          key: "Probe.tsx > P > View",
          spoken: [],
        },
      ],
    },
    {
      name: "a View with onTouchEnd",
      text: `import { View } from "react-native";
      export function P({ onPress }: { onPress(): void }) { return <View accessibilityLabel="Go" accessibilityRole="button" onTouchEnd={onPress} style={{ height: 20, width: 44 }} />; }`,
      found: [
        {
          floor: ["20 tall + 0 above + 0 below = 20, under 44"],
          key: "Probe.tsx > P > View",
          spoken: [],
        },
      ],
    },
    {
      name: "a View with an interactive role and no handler",
      text: `import { View } from "react-native";
      export function P() { return <View accessibilityLabel="Go" accessibilityRole="button" style={{ height: 20, width: 44 }} />; }`,
      found: [
        {
          floor: ["20 tall + 0 above + 0 below = 20, under 44"],
          key: "Probe.tsx > P > View",
          spoken: [],
        },
      ],
    },
    {
      name: "a Switch",
      text: `import { Switch } from "react-native";
      export function P({ on, onChange }: { on: boolean; onChange(v: boolean): void }) { return <Switch onValueChange={onChange} value={on} />; }`,
      found: [
        {
          floor: ["31 tall + 0 above + 0 below = 31, under 44"],
          key: "Probe.tsx > P > Switch",
          spoken: ["no words inside and no accessibilityLabel"],
        },
      ],
    },
    {
      name: "an expo-router Link",
      text: `import { Link } from "expo-router";
      import { GText } from "./GuideText";
      export function P() { return <Link accessibilityRole="link" href="/brand"><GText size={12}>All shops</GText></Link>; }`,
      found: [
        {
          floor: ["16 tall + 0 above + 0 below = 16, under 44"],
          key: "Probe.tsx > P > Link",
          spoken: [],
        },
      ],
      more: [GTEXT],
    },
    {
      name: "React.createElement(Pressable)",
      text: `import { createElement } from "react";
      import { Pressable } from "react-native";
      export function P({ onPress }: { onPress(): void }) { return createElement(Pressable, { onPress, style: { height: 44, width: 44 } }); }`,
      found: [
        {
          floor: [
            "drawn with createElement, which the scan cannot read: draw it as JSX",
          ],
          key: "Probe.tsx > P > createElement(Pressable)",
          spoken: [],
        },
      ],
    },
  ];

  it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(probe(c.text, ...(c.more ?? []))).toEqual(c.found);
  });

  it("checks a kit part where it is drawn, not where it is used, and leaves an icon called Link alone", () => {
    expect(
      probe(`
        import { Pressable } from "react-native";
        import { Link } from "@mobile/theme/icons";
        export function GuideGo({ onPress }: { onPress(): void }) {
          return <Pressable accessibilityLabel="Go" accessibilityRole="button" onPress={onPress} style={{ height: 52, width: 52 }}><Link size={24} /></Pressable>;
        }
        export function GuideCard({ onGo }: { onGo(): void }) { return <GuideGo onPress={onGo} />; }
      `),
    ).toEqual([
      { floor: [], key: "Probe.tsx > GuideGo > Pressable", spoken: [] },
    ]);
  });
});

describe("guide kit touch targets > the scan does not trust a size it cannot prove", () => {
  const sized = (props: string) => `
    import { Platform, Pressable, View } from "react-native";
    import { compact } from "@mobile/somewhere";
    export function P({ onPress, small }: { onPress(): void; small: boolean }) {
      return <Pressable accessibilityLabel="Go" accessibilityRole="button" onPress={onPress} ${props}><X size={20} /></Pressable>;
    }
  `;
  const cases: readonly [string, string, readonly string[]][] = [
    [
      "a conditional spread after the size",
      sized(
        "style={{ height: 44, width: 44, ...(small ? { height: 20, width: 20 } : null) }}",
      ),
      [
        "20 tall + 0 above + 0 below = 20, under 44",
        "20 wide + 0 left + 0 right = 20, under 44",
      ],
    ],
    [
      "an && spread after the size",
      sized(
        "style={{ height: 44, width: 44, ...(small && { height: 20, width: 20 }) }}",
      ),
      [
        "20 tall + 0 above + 0 below = 20, under 44",
        "20 wide + 0 left + 0 right = 20, under 44",
      ],
    ],
    [
      "a Platform.select spread after the size",
      sized(
        "style={{ height: 44, width: 44, ...Platform.select({ default: {}, web: { height: 20 } }) }}",
      ),
      [
        "its height cannot be read (a style the scan cannot read)",
        "its width cannot be read (a style the scan cannot read)",
      ],
    ],
    [
      "a spread of a call after the size",
      sized("style={{ height: 44, width: 44, ...compact() }}"),
      [
        "its height cannot be read (a style the scan cannot read)",
        "its width cannot be read (a style the scan cannot read)",
      ],
    ],
    [
      "a conditional spread in the hitSlop",
      sized(
        "hitSlop={{ bottom: 12, left: 12, right: 12, top: 12, ...(small ? { bottom: 0, top: 0 } : null) }}",
      ),
      ["20 tall + 0 above + 0 below = 20, under 44"],
    ],
    [
      "a maxHeight under the content",
      sized(
        'style={{ maxHeight: 20, overflow: "hidden", paddingVertical: 12, width: 44 }}',
      ),
      ["20 tall + 0 above + 0 below = 20, under 44"],
    ],
    [
      "a scale transform",
      sized("style={{ height: 44, transform: [{ scale: 0.5 }], width: 44 }}"),
      [
        "44 tall + 0 above + 0 below, scaled by 0.5 = 22, under 44",
        "44 wide + 0 left + 0 right, scaled by 0.5 = 22, under 44",
      ],
    ],
  ];

  it.each(cases)("%s", (_name, text, floor) => {
    expect(probe(text)[0].floor).toEqual(floor);
  });

  it("fails a child pulled in by a negative margin", () => {
    const [box] = probe(`
      import { Pressable, View } from "react-native";
      export function P({ onPress }: { onPress(): void }) {
        return <Pressable accessibilityLabel="Go" accessibilityRole="button" onPress={onPress} style={{ width: 44 }}><View style={{ height: 44, marginVertical: -12 }} /></Pressable>;
      }
    `);
    expect(box.floor).toEqual(["20 tall + 0 above + 0 below = 20, under 44"]);
  });

  it("counts no hitSlop on Text", () => {
    const [text] = probe(
      `import { GText } from "./GuideText";
      export function P({ onPress }: { onPress(): void }) { return <GText accessibilityRole="link" hitSlop={14} onPress={onPress} size={14}>Terms</GText>; }`,
      GTEXT,
    );
    expect(text.floor).toEqual([
      "20 tall + 0 above + 0 below = 20, under 44 (Text takes no hitSlop)",
    ]);
  });

  it("fails a kit call that passes a part a style setting its size", () => {
    expect(
      probe(`
        import { Pressable, type StyleProp, type ViewStyle } from "react-native";
        export function GuideGo({ onPress, style }: { onPress(): void; style?: StyleProp<ViewStyle> }) {
          return <Pressable accessibilityLabel="Go" accessibilityRole="button" onPress={onPress} style={[{ height: 52 }, style]}><GText size={14}>Go</GText></Pressable>;
        }
        export function GuideCard({ onGo }: { onGo(): void }) { return <GuideGo onPress={onGo} style={{ height: 24, marginTop: 8 }} />; }
      `),
    ).toEqual([
      { floor: [], key: "Probe.tsx > GuideGo > Pressable", spoken: [] },
      {
        floor: [
          "passes a style that sets height, so the 44pt floor of GuideGo is not proven",
        ],
        key: "Probe.tsx > GuideCard > GuideGo (style)",
        spoken: [],
      },
    ]);
  });
});

describe("guide kit touch targets > the scan does not trust a name it cannot prove", () => {
  const cases: readonly [string, string, readonly string[]][] = [
    [
      "an undefined label",
      iconButton('accessibilityLabel={undefined} accessibilityRole="button"'),
      ["its accessibilityLabel is empty"],
    ],
    [
      "a label with an empty branch",
      iconButton(
        'accessibilityLabel={on ? "Close" : ""} accessibilityRole="button"',
      ),
      ["its accessibilityLabel may be empty or missing"],
    ],
    [
      "an optional label through ??",
      iconButton(
        'accessibilityLabel={label ?? undefined} accessibilityRole="button"',
      ),
      ["its accessibilityLabel may be empty or missing"],
    ],
    [
      "an optional label in a template",
      iconButton('accessibilityLabel={`${label}`} accessibilityRole="button"'),
      ["its accessibilityLabel may be empty or missing"],
    ],
    [
      "an optional label through a constant",
      iconButton(
        'accessibilityLabel={name} accessibilityRole="button"',
      ).replace("return (", "const name = label;\n    return ("),
      ["its accessibilityLabel may be empty or missing"],
    ],
    [
      "a label typed string | undefined",
      iconButton(
        'accessibilityLabel={label} accessibilityRole="button"',
      ).replace("label?: string", "label: string | undefined"),
      [
        "its accessibilityLabel comes from the optional label prop and may be missing",
      ],
    ],
    [
      "a label from Partial<Props>",
      iconButton('accessibilityLabel={label} accessibilityRole="button"')
        .replace(
          "{ label?: string; on: boolean; onPress(): void }",
          "Partial<Props>",
        )
        .replace(
          "export function",
          "type Props = { label: string; on: boolean; onPress(): void };\n  export function",
        ),
      [
        "its accessibilityLabel comes from the optional label prop and may be missing",
      ],
    ],
    [
      "role none",
      iconButton('accessibilityLabel="Close" accessibilityRole="none"'),
      ["its accessibilityRole is none"],
    ],
    [
      "an undefined role",
      iconButton('accessibilityLabel="Close" accessibilityRole={undefined}'),
      ["no accessibilityRole"],
    ],
    [
      "aria-hidden",
      iconButton(
        'accessibilityLabel="Close" accessibilityRole="button" aria-hidden',
      ),
      ["hidden from screen readers (aria-hidden)"],
    ],
    [
      "importantForAccessibility",
      iconButton(
        'accessibilityLabel="Close" accessibilityRole="button" importantForAccessibility="no-hide-descendants"',
      ),
      ["hidden from screen readers (importantForAccessibility)"],
    ],
    [
      "accessibilityElementsHidden",
      iconButton(
        'accessibilityLabel="Close" accessibilityRole="button" accessibilityElementsHidden',
      ),
      ["hidden from screen readers (accessibilityElementsHidden)"],
    ],
    [
      "a parent that hides it",
      iconButton('accessibilityLabel="Close" accessibilityRole="button"')
        .replace(
          "return (",
          'return (\n      <View importantForAccessibility="no-hide-descendants">',
        )
        .replace("</Pressable>\n    );", "</Pressable>\n      </View>\n    );"),
      ["hidden from screen readers by a parent (importantForAccessibility)"],
    ],
  ];

  it.each(cases)("%s", (_name, text, spoken) => {
    expect(probe(text)[0].spoken).toEqual(spoken);
  });

  it("accepts an optional label with a fallback, and a template the code has checked", () => {
    expect(
      probe(
        iconButton(
          'accessibilityLabel={label ?? "Close"} accessibilityRole="button"',
        ),
      )[0].spoken,
    ).toEqual([]);
    expect(
      probe(
        iconButton(
          'accessibilityLabel={label ? `${label}, more` : "More"} accessibilityRole="button"',
        ),
      )[0].spoken,
    ).toEqual([]);
  });
});

describe("guide kit touch targets > the scan counts every exported part", () => {
  it("counts memo, forwardRef, class and export-list parts, and keys a memo component by its name", () => {
    const text = `
      import { Component, forwardRef, memo } from "react";
      import { Pressable } from "react-native";
      export const GuideMemoPart = memo(function GuideMemoPart({ onPress }: { onPress(): void }) {
        return <Pressable accessibilityLabel="Go" accessibilityRole="button" onPress={onPress} style={{ height: 20 }} />;
      });
      export const GuideFwdPart = forwardRef(function Inner() { return null; });
      export class GuideClassPart extends Component { render() { return null; } }
      function GuideLocal() { return null; }
      export { GuideLocal };
      export default function GuideDefault() { return null; }
      export function GuidePlain() { return null; }
      export const useGuideHookArrow = () => 1;
      export const GuideArrow = () => null;
    `;
    expect(exportedKitParts([{ file: "Probe.tsx", text }])).toEqual([
      "GuideArrow",
      "GuideClassPart",
      "GuideDefault",
      "GuideFwdPart",
      "GuideLocal",
      "GuideMemoPart",
      "GuidePlain",
      "useGuideHookArrow",
    ]);
    expect(probe(text).map((t) => t.key)).toEqual([
      "Probe.tsx > GuideMemoPart > Pressable",
    ]);
  });
});

describe("guide kit touch targets > the kit", () => {
  it("reads every file in the kit folder", () => {
    const unread = kitFiles.filter((f) => !SCANNED.test(f) && !SKIPPED.test(f));
    expect(
      unread,
      `files the scan does not read:\n${unread.join("\n")}`,
    ).toEqual([]);
  });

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

  it("every touchable reaches 44pt by its size or its slop; a listed one fails exactly as pinned", () => {
    const wrong = touchables
      .filter(
        (t) =>
          JSON.stringify(t.floor) !==
          JSON.stringify(LISTED.get(t.key)?.floor ?? []),
      )
      .map(
        (t) =>
          `${t.key} (line ${t.line}): ${JSON.stringify(t.floor)}${LISTED.has(t.key) ? `, pinned ${JSON.stringify(LISTED.get(t.key)?.floor)}` : ""}`,
      );
    expect(
      wrong,
      `under the 44pt floor, or not as pinned:\n${wrong.join("\n")}`,
    ).toEqual([]);
  });

  it("every touchable has a spoken name and a role; a listed one fails exactly as pinned", () => {
    const wrong = touchables
      .filter(
        (t) =>
          JSON.stringify(t.spoken) !==
          JSON.stringify(LISTED.get(t.key)?.spoken ?? []),
      )
      .map(
        (t) =>
          `${t.key} (line ${t.line}): ${JSON.stringify(t.spoken)}${LISTED.has(t.key) ? `, pinned ${JSON.stringify(LISTED.get(t.key)?.spoken)}` : ""}`,
      );
    expect(
      wrong,
      `without a spoken name or role, or not as pinned:\n${wrong.join("\n")}`,
    ).toEqual([]);
  });

  it("every listed touchable is still drawn", () => {
    const keys = new Set(touchables.map((t) => t.key));
    const gone = [...LISTED.keys()].filter((key) => !keys.has(key));
    expect(
      gone,
      `listed but gone; remove from the list:\n${gone.join("\n")}`,
    ).toEqual([]);
  });
});

describe("guide kit touch targets > the props table", () => {
  it("apps/app/docs/design_system.md gives every exported kit component and hook its own row", () => {
    const doc = fs.readFileSync(
      path.join(appRoot, "docs/design_system.md"),
      "utf8",
    );
    const start = doc.indexOf("## 6. Design guide kit");
    expect(start, "the Design guide kit section is missing").toBeGreaterThan(
      -1,
    );
    const next = doc.indexOf("\n## ", start + 1);
    const section = doc.slice(start, next === -1 ? undefined : next);
    const parts = exportedKitParts(sources);
    expect(parts.length).toBeGreaterThanOrEqual(PART_FLOOR);
    const missing = parts.filter(
      (name) => !new RegExp(`^\\| \`${name}\`\\s`, "m").test(section),
    );
    expect(
      missing,
      `no row in the props table:\n${missing.join("\n")}`,
    ).toEqual([]);
  });
});
