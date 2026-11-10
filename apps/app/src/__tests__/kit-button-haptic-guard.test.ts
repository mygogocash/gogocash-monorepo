import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * One tap, one haptic (owner, 2026-11-10, #6058 task 6).
 *
 * A kit primary button plays `primaryPress` when its caller passes no `haptic`
 * prop. If the handler it is given plays a haptic of its own on the same tap,
 * the member feels two. Two scans keep that from happening:
 *
 * 1. Every kit primary in the app: one with no `haptic` attribute must not be
 *    handed an inline handler, or a handler declared in the same file, that
 *    plays a haptic before its first `await`. Say what the tap plays, or that
 *    it plays nothing (`haptic={undefined}`, or a moment the policy keeps
 *    silent such as `haptic="navigate"`), or drop the handler's own play.
 *    What a handler plays after it has waited for the server is the answer,
 *    the second beat (a press, then success or failure), exactly as Shop Now
 *    and the Daily Rewards claim already do; that is not a second haptic.
 * 2. `playHaptic("primaryPress")` appears only in the files below, each on a
 *    control that is not a kit button. Anywhere else it is the kit's press
 *    played a second time, and this one also sees the handlers that reach a
 *    button as a prop from another file (GoGoTrack's Turn on did exactly that).
 *
 * Neither sees every handler: one that arrives as a prop and plays something
 * other than `primaryPress` has its haptics in another file, so reading that
 * file is the author's job (design-guide-pass.render.test.tsx pins one).
 */
const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SKIPPED_DIRS = new Set(["node_modules", "__tests__", "test-support"]);
const KIT_PRIMARIES = ["GuideButton", "GuideShopNowButton", "AuthPrimaryButtonV2", "GoLinkPrimaryPillV2"];
/** The GuideButton kinds that are not the primary button. */
const NOT_PRIMARY_KIND = /^["'](?:outline|bandBig|bandSmall)["']$/;

/** Index just past the bracket that closes the one at `open`, skipping strings and comments. */
function matchClose(source: string, open: number): number {
  const close = { "{": "}", "(": ")", "[": "]" }[source[open] as "{" | "(" | "["];
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    const char = source[i];
    if (char === '"' || char === "'" || char === "`") {
      i += 1;
      while (i < source.length && source[i] !== char) i += source[i] === "\\" ? 2 : 1;
    } else if (char === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i += 1;
    } else if (char === "/" && source[i + 1] === "*") {
      i = source.indexOf("*/", i + 2);
      if (i < 0) return source.length;
      i += 1;
    } else if (char === source[open]) {
      depth += 1;
    } else if (char === close) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return source.length;
}

/** Comments removed, newlines kept, so a prose mention of `haptic=` or `playHaptic(` never counts and line numbers hold. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ""))
    .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

/** The opening tag that starts at `<Name`, through its closing `>`. */
function openingTag(source: string, start: number): string {
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === "{") {
      i = matchClose(source, i) - 1;
    } else if (source[i] === '"' || source[i] === "'") {
      const end = source.indexOf(source[i], i + 1);
      if (end < 0) break;
      i = end;
    } else if (source[i] === ">" && source[i - 1] !== "=") {
      return source.slice(start, i + 1);
    }
  }
  return source.slice(start);
}

/** The raw text of attribute `name` in a tag: the inside of `{...}`, or the quoted string. */
function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\b${name}=`).exec(tag);
  if (!match) return null;
  const at = match.index + match[0].length;
  if (tag[at] === "{") return tag.slice(at + 1, matchClose(tag, at) - 1).trim();
  if (tag[at] === '"' || tag[at] === "'") return tag.slice(at, tag.indexOf(tag[at], at + 1) + 1);
  return null;
}

/** The body of a function or arrow handler declared in this file, or null. */
function localBody(source: string, name: string): string | null {
  const declaration = new RegExp(
    `(?:function\\s+${name}\\s*\\([^)]*\\)[^{]*\\{|(?:const|let)\\s+${name}\\s*(?::[^=]+)?=\\s*(?:async\\s*)?(?:\\([^)]*\\)|\\w+)\\s*(?::[^=]+)?=>\\s*\\{)`,
  ).exec(source);
  if (declaration) {
    const open = declaration.index + declaration[0].length - 1;
    return source.slice(open, matchClose(source, open));
  }
  const expression = new RegExp(
    `(?:const|let)\\s+${name}\\s*(?::[^=]+)?=\\s*(?:async\\s*)?(?:\\([^)]*\\)|\\w+)\\s*=>\\s*([^{;][^;]*);`,
  ).exec(source);
  return expression ? expression[1] : null;
}

/**
 * Whether `expression`, or a same-file handler it names (up to three calls deep), plays a haptic
 * ON THE TAP: before its first `await`. What a handler plays after it has waited for the server is
 * the answer (success, failure), the second beat of the language, and the press does not collide
 * with it.
 */
function playsHaptic(source: string, expression: string, seen = new Set<string>(), depth = 0): boolean {
  const onTheTap = expression.split(/\bawait\b/)[0];
  if (/\bplayHaptic\(/.test(onTheTap)) return true;
  if (depth >= 3) return false;
  for (const name of new Set(onTheTap.match(/\b[A-Za-z_]\w*\b/g) ?? [])) {
    if (seen.has(name)) continue;
    const body = localBody(source, name);
    if (body === null) continue;
    seen.add(name);
    if (playsHaptic(source, body, seen, depth + 1)) return true;
  }
  return false;
}

type Site = { readonly component: string; readonly line: number; readonly explicit: boolean; readonly doubled: boolean };

/** Every kit primary in `source`, with whether it names a haptic and whether its handler plays one. */
function kitPrimarySites(raw: string): Site[] {
  const source = withoutComments(raw);
  const sites: Site[] = [];
  for (const component of KIT_PRIMARIES) {
    for (const match of source.matchAll(new RegExp(`<${component}\\b`, "g"))) {
      const tag = openingTag(source, match.index);
      const kind = attribute(tag, "kind");
      if (component === "GuideButton" && kind !== null && NOT_PRIMARY_KIND.test(kind)) continue;
      // A spread may carry `haptic`; the file cannot say, so it counts as a decision.
      const explicit = /\bhaptic=/.test(tag) || /\{\s*\.\.\./.test(tag);
      const onPress = attribute(tag, "onPress");
      sites.push({
        component,
        doubled: !explicit && onPress !== null && playsHaptic(source, onPress),
        explicit,
        line: source.slice(0, match.index).split("\n").length,
      });
    }
  }
  return sites;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) out.push(...sourceFiles(path.join(dir, entry.name)));
    } else if (/\.tsx$/.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

describe("kit primary buttons play one haptic per tap", () => {
  it("flags a default-press primary whose handler plays a haptic, inline and through a same-file handler", () => {
    const doubled = (source: string) => kitPrimarySites(source).map((site) => site.doubled);

    expect(doubled(`<GuideButton label="x" onPress={() => { playHaptic("commit"); go(); }} />`)).toEqual([true]);
    expect(
      doubled(`const save = async () => {\n  playHaptic("saveLanded");\n};\nreturn <AuthPrimaryButtonV2 onPress={save} />;`),
    ).toEqual([true]);
    expect(
      doubled(`const send = () => { void submit(); };\nconst submit = () => {\n  playHaptic("primaryPress");\n};\n<GoLinkPrimaryPillV2 onPress={() => send()} />`),
    ).toEqual([true]);
    expect(doubled(`function turnOn() { playHaptic("primaryPress"); }\n<GuideButton onPress={turnOn} />`)).toEqual([true]);
    // Before the first await is the tap itself, even when an answer follows later.
    expect(
      doubled(`const pay = async () => {\n  playHaptic("commit");\n  await charge();\n  playHaptic("rewardLanded");\n};\n<GuideButton onPress={() => void pay()} />`),
    ).toEqual([true]);
  });

  it("reads a tag with a comment inside it, apostrophes and haptic names in the prose included", () => {
    const sites = (source: string) => kitPrimarySites(source).map((site) => [site.explicit, site.doubled]);

    // The apostrophe must not start a string, and the prose must not count as the prop or the play.
    expect(
      sites(`<GuideButton\n  // the kit's press would be a second haptic\n  haptic={undefined}\n  onPress={() => playHaptic("commit")}\n/>\n<GuideButton kind="outline" />`),
    ).toEqual([[true, false]]);
    expect(sites(`<GuideButton\n  // pass haptic={undefined} here if the handler plays\n  onPress={() => { go(); }}\n/>`)).toEqual([[false, false]]);
    expect(sites(`<GuideButton onPress={() => {\n  // playHaptic("commit") is the answer\n  go();\n}} />`)).toEqual([[false, false]]);
    // An unmatched quote ends the scan instead of looping back to the start of the file.
    expect(sites(`<GuideButton onPress={go} label=" />`)).toHaveLength(1);
  });

  it("lets through an answer that is only played after the handler has waited", () => {
    const doubled = (source: string) => kitPrimarySites(source).map((site) => site.doubled);

    expect(
      doubled(`const confirm = async () => {\n  const ok = await check();\n  if (ok) playHaptic("saveLanded");\n};\n<GuideButton onPress={() => void confirm()} />`),
    ).toEqual([false]);
    expect(
      doubled(`const confirm = async () => {\n  await check();\n  playHaptic("saveFailed");\n};\n<AuthPrimaryButtonV2 onPress={confirm} />`),
    ).toEqual([false]);
  });

  it("lets through a silent handler, an explicit haptic prop, a spread, and any button that is not primary", () => {
    const sites = (source: string) => kitPrimarySites(source);

    expect(sites(`const go = () => { router.push("/x"); };\n<GuideButton onPress={go} />`).map((s) => s.doubled)).toEqual([false]);
    expect(sites(`<GuideButton haptic={undefined} onPress={() => playHaptic("commit")} />`).map((s) => [s.explicit, s.doubled])).toEqual([[true, false]]);
    expect(sites(`<GuideButton haptic="navigate" onPress={() => playHaptic("commit")} />`).map((s) => s.doubled)).toEqual([false]);
    expect(sites(`<AuthPrimaryButtonV2 {...rest} onPress={() => playHaptic("commit")} />`).map((s) => s.doubled)).toEqual([false]);
    for (const kind of ["outline", "bandBig", "bandSmall"]) {
      expect(sites(`<GuideButton kind="${kind}" onPress={() => playHaptic("commit")} />`)).toEqual([]);
    }
    expect(sites(`<GuideButton kind={kind} onPress={() => playHaptic("commit")} />`).map((s) => s.doubled)).toEqual([true]);
    expect(sites(`<GuideTextLink onPress={() => playHaptic("commit")} />`)).toEqual([]);
  });

  const files = ["src", "app"].flatMap((dir) => sourceFiles(path.join(mobileRoot, dir)));
  const toRelative = (file: string) => path.relative(mobileRoot, file).split(path.sep).join("/");
  const sites = files.map((file) => ({
    file: toRelative(file),
    sites: kitPrimarySites(fs.readFileSync(file, "utf8")),
  }));

  it("scans the real app source, where kit primaries both opt out and take the default", () => {
    // A broken walk or a broken tag reader would pass the scan below by finding nothing.
    const all = sites.flatMap((entry) => entry.sites);
    expect(files.length).toBeGreaterThan(300);
    expect(all.length).toBeGreaterThan(40);
    expect(all.filter((site) => site.explicit).length).toBeGreaterThan(10);
    expect(all.filter((site) => !site.explicit).length).toBeGreaterThan(10);
  });

  it("no kit primary on the default press is handed a handler that plays its own haptic", () => {
    const offenders = sites.flatMap((entry) =>
      entry.sites.filter((site) => site.doubled).map((site) => `${entry.file}:${site.line} <${site.component}>`),
    );

    // Pass `haptic={undefined}` (or a silent moment) there, or drop the handler's own playHaptic.
    expect(offenders).toEqual([]);
  });
});

/** Files that play `primaryPress` themselves, each on a control that is not a kit button. */
const OWN_PRIMARY_PRESS = new Map<string, string>([
  ["src/components/OsGrantChecklistSection.tsx", "opening an OS setting from a permission row, which is a raw row"],
  ["src/gototrack/GoGoTrackDetectionBanner.tsx", "the banner's Activate cashback is a raw pressable"],
  ["src/screens/CustomerCreditScoreScreen.tsx", "the older page's Try again is a raw Pressable"],
  ["src/screens/CustomerShopDetailScreen.tsx", "the older shop page's Shop now is a raw MotionPressable"],
  ["src/screens/customerShopDetail/ShopLinksSection.tsx", "a shop-link row, not a kit button"],
  ["src/screens/guide/brand/BrandGuide.tsx", "the brand page's Shop now bar is its own MotionPressable"],
  ["src/screens/guide/gototrack/GoGoTrackGuideScreen.tsx", "Turn off is a QuietButton, not a kit primary"],
  ["src/screens/guide/settings/SettingsGuideRoute.tsx", "the OS permission rows are raw rows, not kit buttons"],
]);
const PLAYS_PRIMARY_PRESS = /\bplayHaptic\(\s*["']primaryPress["']\s*\)/;

describe("primaryPress belongs to the kit's primary buttons", () => {
  const files = ["src", "app"].flatMap((dir) => sourceFiles(path.join(mobileRoot, dir)));
  const toRelative = (file: string) => path.relative(mobileRoot, file).split(path.sep).join("/");
  const playing = files
    .map(toRelative)
    .filter((relative) => PLAYS_PRIMARY_PRESS.test(fs.readFileSync(path.join(mobileRoot, relative), "utf8")));

  it("recognises a primaryPress play, and not another moment or a haptic prop", () => {
    expect('playHaptic("primaryPress");').toMatch(PLAYS_PRIMARY_PRESS);
    expect("playHaptic('primaryPress')").toMatch(PLAYS_PRIMARY_PRESS);
    expect('playHaptic("commit");').not.toMatch(PLAYS_PRIMARY_PRESS);
    expect('<SpringPressable haptic="primaryPress" />').not.toMatch(PLAYS_PRIMARY_PRESS);
  });

  it("only the files below play it themselves", () => {
    // A kit primary button plays it already. A handler that plays it too is two haptics for one
    // tap: drop the handler's play, or (for a control that is not a kit button) list the file
    // above with the reason.
    expect(playing.filter((relative) => !OWN_PRIMARY_PRESS.has(relative))).toEqual([]);
  });

  it("every file listed above still plays it, and says why", () => {
    for (const [relative, reason] of OWN_PRIMARY_PRESS) {
      expect(reason.trim(), relative).not.toBe("");
      expect(playing, relative).toContain(relative);
    }
  });
});
