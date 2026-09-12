import fs from "node:fs";
import path from "node:path";

/**
 * WHO the spend guards read, and HOW they decide a style is a figure.
 *
 * The list this replaced was a hand-kept array of style NAMES in ONE file, and
 * it failed in both directions at once: `frameValuePos` was never added to it,
 * and CustomerSpendAllScreen.tsx — which keeps its own stylesheet and does not
 * import spendStyles at all — was never opened. A `colors.primary` on a baht
 * figure survived in BOTH files for exactly as long as the list was the only
 * thing looking.
 *
 * So nothing here is hand-kept. A style is a figure style because the source
 * says so, three ways:
 *
 *   D1  it is applied to a <Text>/<TextInput> that renders a formatted baht
 *       amount — the definition that matters, and the one that catches a style
 *       whose only job is to recolour a number;
 *   D2  it declares `fontVariant: ["tabular-nums"]` — the file's own marker
 *       for "this renders digits", which keeps the typed-amount field and the
 *       delta captions in scope even though no formatter runs through them;
 *   D3  a name that is a figure style in ANY sheet is a figure style in EVERY
 *       sheet that declares it, so a second copy of `amountInput` cannot drift
 *       away from the first.
 *
 * The two file lists below are still written out, because a path cannot be
 * derived from itself — but they are not trusted. spend-figure-scanner.test.ts
 * rebuilds both from the contents of `src/spend` and the Spend screens and
 * fails if either has gone stale, which is the check the old list never had.
 */

/** Files that DECLARE spend styles. Each keeps its own style object. */
export const SPEND_STYLE_SHEETS = [
  "src/spend/spendStyles.ts",
  "src/spend/spendSharedControlStyles.ts",
  "src/screens/CustomerSpendAllScreen.tsx",
  "src/screens/CustomerSpendImportScreen.tsx",
] as const;

/** Files that APPLY spend styles, paired with the sheet they apply from. */
export const SPEND_STYLE_CONSUMERS: ReadonlyArray<readonly [string, string]> = [
  ["src/screens/CustomerSpendScreen.tsx", "src/spend/spendStyles.ts"],
  ["src/spend/SpendIntroScreen.tsx", "src/spend/spendStyles.ts"],
  [
    "src/screens/CustomerSpendAllScreen.tsx",
    "src/screens/CustomerSpendAllScreen.tsx",
  ],
  [
    "src/screens/CustomerSpendImportScreen.tsx",
    "src/screens/CustomerSpendImportScreen.tsx",
  ],
];

/**
 * Every way this codebase turns minor units into baht on screen.
 *
 * Deliberately `format*Baht` rather than the four names in use today: a fifth
 * formatter is exactly the kind of addition nobody thinks to come back and
 * declare here, and this scanner exists because that kind of omission is what
 * went wrong last time. `formatMinorBaht` already exists elsewhere in the app.
 */
const MONEY_CALL = /\bformat\w*Baht\s*\(/;

export function readSpendSources(mobileRoot: string): Record<string, string> {
  const sources: Record<string, string> = {};
  const files = new Set<string>([
    ...SPEND_STYLE_SHEETS,
    ...SPEND_STYLE_CONSUMERS.map(([consumer]) => consumer),
  ]);
  for (const file of files) {
    sources[file] = fs.readFileSync(path.join(mobileRoot, file), "utf8");
  }
  return sources;
}

/**
 * Every top-level `name: { ... },` inside a style object, by name.
 *
 * Same indentation-backreference shape display-type-scale.test.ts already
 * walks, plus one guard it does not need: only the SHALLOWEST indentation is
 * kept, so a nested object literal (`shadowOffset: { ... }`) can never be
 * mistaken for a style of its own or shadow a real one.
 */
export function styleBlocks(source: string): Map<string, string> {
  // The trailing `\n` is a lookahead, not consumed: adjacent blocks share the
  // blank line between them, and eating it skips every other block.
  const pattern = /\n(\s*)(\w+): \{([\s\S]*?)\n\1\},(?=\n)/g;
  const found: Array<{ indent: number; name: string; body: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    found.push({ indent: match[1].length, name: match[2], body: match[3] });
  }
  if (found.length === 0) return new Map();
  const top = Math.min(...found.map((entry) => entry.indent));
  return new Map(
    found
      .filter((entry) => entry.indent === top)
      .map((entry) => [entry.name, entry.body]),
  );
}

/** The body of one named style block. Throws rather than returning nothing. */
export function styleBody(styles: string, name: string): string {
  const body = styleBlocks(styles).get(name);
  if (body === undefined) throw new Error(`no ${name} style in this sheet`);
  return body;
}

/**
 * Every <Text>/<TextInput> element, split into its attributes and children.
 *
 * The opening tag ends at the first `>` OUTSIDE a JSX brace expression. A
 * non-greedy `<Text[\s\S]*?>` ends at the `>` in `leftOver >= 0` instead, and
 * silently drops every style listed after it — which is precisely the
 * expression the Left-over frame uses on both tabs.
 */
export function textElements(
  source: string,
): Array<{ tag: string; attrs: string; children: string }> {
  const out: Array<{ tag: string; attrs: string; children: string }> = [];
  const opening = /<(Text|TextInput)(?=[\s/>])/g;
  let match: RegExpExecArray | null;
  while ((match = opening.exec(source))) {
    const tag = match[1];
    const attrsFrom = match.index + match[0].length;
    let i = attrsFrom;
    let depth = 0;
    let quote: string | null = null;
    let selfClosing = false;
    for (; i < source.length; i++) {
      const c = source[i];
      if (quote) {
        if (c === "\\") i++;
        else if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) {
        selfClosing = source[i - 1] === "/";
        break;
      }
    }
    const attrs = source.slice(attrsFrom, i);
    let children = "";
    if (!selfClosing) {
      const edge = new RegExp(`<${tag}(?=[\\s/>])|</${tag}>`, "g");
      edge.lastIndex = i + 1;
      let open = 1;
      let edgeMatch: RegExpExecArray | null;
      while ((edgeMatch = edge.exec(source))) {
        if (edgeMatch[0].startsWith("</")) {
          if (--open === 0) {
            children = source.slice(i + 1, edgeMatch.index);
            break;
          }
        } else open++;
      }
    }
    out.push({ tag, attrs, children });
  }
  return out;
}

/** The inside of `style={...}`, brace-balanced so a nested literal survives. */
export function styleExpression(attrs: string): string | null {
  const at = attrs.indexOf("style={");
  if (at < 0) return null;
  const from = at + "style={".length;
  let depth = 1;
  let quote: string | null = null;
  for (let i = from; i < attrs.length; i++) {
    const c = attrs[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return attrs.slice(from, i);
  }
  return null;
}

/**
 * The WHOLE right-hand side of a block's `color:`, or null if it sets none.
 *
 * Paren-balanced and newline-tolerant, which the guard this replaced was
 * neither. `/color:\s*(.+)/` stops at the first newline, so a prettier-wrapped
 *
 *     color: pickThemed(
 *       colors,
 *       "#F0A868",
 *
 * captured the eleven characters `pickThemed(` and nothing else — every
 * argument, hex literals included, hid behind the line break.
 *
 * The leading `[^A-Za-z]` is what keeps `backgroundColor:` / `shadowColor:`
 * out; they differ only by case today, and a lowercase alias would not.
 */
export function figureColour(body: string): string | null {
  const at = body.search(/(?:^|[^A-Za-z])color:/);
  if (at < 0) return null;
  let i = body.indexOf("color:", at) + "color:".length;
  let depth = 0;
  let value = "";
  for (; i < body.length; i++) {
    const c = body[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) break;
    value += c;
  }
  return value.trim();
}

export type SpendFigureScan = {
  /** Every figure style this sheet declares (D1 ∪ D2 ∪ D3). */
  all: Set<string>;
  /** The subset applied to a Text that renders a formatted baht amount. */
  money: Set<string>;
  /** Applied only behind `&&` — layered over a base, never alone. */
  overlays: Set<string>;
};

export function scanSpendFigures(
  sources: Record<string, string>,
): Map<string, SpendFigureScan> {
  const scans = new Map<string, SpendFigureScan>();
  const bases = new Map<string, Set<string>>();
  const guarded = new Map<string, Set<string>>();
  const sheets = SPEND_STYLE_SHEETS.filter((sheet) => sheet in sources);
  const consumers =
    sheets.length > 0
      ? SPEND_STYLE_CONSUMERS.filter(([consumer]) => consumer in sources)
      : // A synthetic single-file source: it is both sheet and consumer.
        Object.keys(sources).map((file) => [file, file] as const);
  const sheetList: string[] =
    sheets.length > 0 ? [...sheets] : Object.keys(sources);

  for (const sheet of sheetList) {
    scans.set(sheet, { all: new Set(), money: new Set(), overlays: new Set() });
    bases.set(sheet, new Set());
    guarded.set(sheet, new Set());
  }

  // D1 — applied to a rendered baht amount.
  for (const [consumer, sheet] of consumers) {
    const scan = scans.get(sheet);
    if (!scan) continue;
    for (const element of textElements(sources[consumer])) {
      if (!MONEY_CALL.test(element.attrs + element.children)) continue;
      const expression = styleExpression(element.attrs);
      if (!expression) continue;
      for (const ref of expression.matchAll(/(&&\s*)?styles\.(\w+)/g)) {
        scan.all.add(ref[2]);
        scan.money.add(ref[2]);
        (ref[1] ? guarded : bases).get(sheet)!.add(ref[2]);
      }
    }
  }

  // D2 — declares tabular digits.
  for (const sheet of sheetList) {
    for (const [name, body] of styleBlocks(sources[sheet])) {
      if (!body.includes('fontVariant: ["tabular-nums"]')) continue;
      scans.get(sheet)!.all.add(name);
      bases.get(sheet)!.add(name);
    }
  }

  // D3 — a figure name anywhere is a figure name everywhere it is declared.
  const everyName = new Set(
    [...scans.values()].flatMap((scan) => [...scan.all]),
  );
  for (const sheet of sheetList) {
    const blocks = styleBlocks(sources[sheet]);
    for (const name of everyName) {
      if (blocks.has(name)) scans.get(sheet)!.all.add(name);
    }
  }

  for (const sheet of sheetList) {
    for (const name of guarded.get(sheet)!) {
      if (!bases.get(sheet)!.has(name)) scans.get(sheet)!.overlays.add(name);
    }
  }
  return scans;
}

/*
 * ---------------------------------------------------------------------------
 * LEGACY. The hand-kept list itself, and the single-file reader it came with.
 *
 * Kept only so spend-tabular-figures.test.ts and
 * spend-figures-stay-monochrome.test.ts keep compiling and passing while they
 * still read it. They are the two guards the scanner above is meant to replace;
 * moving them onto `scanSpendFigures` widens what they assert over files and
 * names that do not satisfy them yet, which is adoption work, not this change.
 * Both of these go when the last reader does — nothing new may use them.
 * ---------------------------------------------------------------------------
 */

/** @deprecated Derive the set with `scanSpendFigures` instead. */
export const FIGURE_STYLES = [
  "amountCurrency",
  "amountInput",
  "amountHint",
  "deltaDown",
  "deltaUp",
  "metric",
  "cashbackValue",
  "frameValue",
  "duoValueIn",
  "duoValueOut",
] as const;

/** @deprecated Reads one sheet of four. Use `readSpendSources`. */
export function readSpendStylesSource(mobileRoot: string): string {
  return fs.readFileSync(
    path.join(mobileRoot, "src/spend/spendStyles.ts"),
    "utf8",
  );
}
