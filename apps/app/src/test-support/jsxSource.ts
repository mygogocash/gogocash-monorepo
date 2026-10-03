/**
 * Source-reading helpers for the guards that pin JSX structure (#2666).
 *
 * The guards these replace found an element by searching for the literal text
 * of its `style` prop — `indexOf("style={styles.summaryBody}")` — and sliced
 * from there. The day that prop took the pressed form every other control
 * uses, the search missed: the slice came back empty, one guard went red for
 * no reason and its sibling, a `not.toContain`, went green over nothing. A
 * regex for `style={[...]}` lost seven subjects the same way when they became
 * `style={({ pressed }) => [...]}`.
 *
 * So these read structure, not spelling. An element is found by its opening
 * tag and closed on its matching close tag; a style prop is read to its
 * matching brace, whatever form it takes. Both throw rather than return
 * nothing, so a lost anchor is a red test instead of a vacuous one.
 *
 * Not a parser. Comments are stripped by a small lexer that knows string and
 * template literals but not regex literals or JSX text, so a `//` or an
 * apostrophe in either can confuse it. Callers keep count checks so that a
 * confusion fails loudly. jsx-source-helpers.test.ts holds the cases.
 */

/**
 * The index of the `>` that actually closes a JSX opening tag.
 *
 * A naive `indexOf(">")` breaks the moment a prop comes before `style` and
 * itself holds an arrow function — `onPress={() => ...}` puts a `>` (from
 * `=>`) at brace-depth 1, and that is earlier in the string than the tag's
 * real close. Tracking `{`/`}` balance and only accepting a `>` at depth 0
 * skips every such prop correctly, including a template literal's `${...}`,
 * because its braces balance too.
 */
export function jsxOpenTagEnd(afterTagName: string): number {
  let depth = 0;
  for (let i = 0; i < afterTagName.length; i += 1) {
    const char = afterTagName[i];
    if (char === "{") depth += 1;
    else if (char === "}") depth -= 1;
    else if (char === ">" && depth === 0) return i;
  }
  return afterTagName.length;
}

/** The index just past the string or template literal opening at `at`. */
function stringEnd(source: string, at: number): number {
  const quote = source[at];
  for (let i = at + 1; i < source.length; i += 1) {
    const char = source[i];
    if (char === "\\") i += 1;
    else if (char === quote) return i + 1;
    // A quoted string cannot cross a line, so this was an apostrophe in JSX
    // text, not a string. Stop here rather than swallow the rest of the file.
    else if (char === "\n" && quote !== "`") return i;
  }
  return source.length;
}

/** `source` with every `//` and `/* *\/` comment removed, strings kept. */
export function stripJsComments(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];
    if (char === "/" && (next === "*" || next === "/")) {
      const end = source.indexOf(next === "*" ? "*/" : "\n", i + 2);
      if (end === -1) break;
      i = next === "*" ? end + 2 : end;
    } else if (char === '"' || char === "'" || char === "`") {
      const end = stringEnd(source, i);
      out += source.slice(i, end);
      i = end;
    } else {
      out += char;
      i += 1;
    }
  }
  return out;
}

/** The index of the `}` closing the `{` at `openAt`. Throws if none does. */
function closingBrace(source: string, openAt: number): number {
  let depth = 0;
  for (let i = openAt; i < source.length; i += 1) {
    const char = source[i];
    if (char === '"' || char === "'" || char === "`") {
      i = stringEnd(source, i) - 1;
    } else if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  throw new Error(`unclosed { at ${source.slice(openAt, openAt + 80)}`);
}

function escapeForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** `<tag` and not the start of a longer name: `<View` but not `<ViewShot`. */
function openingTagPattern(tag: string): string {
  return `<${escapeForRegExp(tag)}(?![\\w$.])`;
}

/** Where the `</tag>` matching an opening tag ending at `from` begins. */
function closingTagAt(code: string, tag: string, from: number): number {
  const tokens = new RegExp(
    `${openingTagPattern(tag)}|</${escapeForRegExp(tag)}\\s*>`,
    "g",
  );
  tokens.lastIndex = from;
  let depth = 0;
  for (let token = tokens.exec(code); token; token = tokens.exec(code)) {
    if (token[0].startsWith("</")) {
      if (depth === 0) return token.index;
      depth -= 1;
      continue;
    }
    const headStart = token.index + token[0].length;
    const headEnd = headStart + jsxOpenTagEnd(code.slice(headStart));
    // `<Tag ... />` opens nothing, so it must not raise the depth.
    if (!code.slice(headStart, headEnd).trimEnd().endsWith("/")) depth += 1;
    tokens.lastIndex = headEnd;
  }
  throw new Error(`<${tag}> never closes after ${code.slice(from, from + 80)}`);
}

/**
 * The children of the one `<tag>` whose opening tag satisfies `predicate` —
 * the text between that tag's `>` and its matching `</tag>`, nested `<tag>`s
 * counted, comments stripped. `predicate` sees the opening tag after the name
 * (its props), so it can match on any prop in any form.
 *
 * Throws unless exactly one element matches: none means the anchor is gone,
 * two means it no longer says which element it is about.
 */
export function jsxElementWhere(
  source: string,
  tag: string,
  predicate: (openingTag: string) => boolean,
): string {
  const code = stripJsComments(source);
  const bodies: string[] = [];
  for (const match of code.matchAll(new RegExp(openingTagPattern(tag), "g"))) {
    const headStart = match.index + match[0].length;
    const headEnd = headStart + jsxOpenTagEnd(code.slice(headStart));
    const head = code.slice(headStart, headEnd);
    if (!predicate(head)) continue;
    bodies.push(
      head.trimEnd().endsWith("/")
        ? ""
        : code.slice(headEnd + 1, closingTagAt(code, tag, headEnd + 1)),
    );
  }
  if (bodies.length !== 1) {
    throw new Error(`expected one <${tag}> to match, found ${bodies.length}`);
  }
  return bodies[0];
}

/**
 * The expression inside every `style={...}` prop, in source order and in any
 * form — `styles.x`, `[styles.x, ...]` or `({ pressed }) => [...]` — read to
 * its matching brace with comments stripped. Throws on a prop that never
 * closes. Scanning resumes after each prop, so a brace miscount swallows the
 * props after it and shows up in a caller's count check.
 */
export function styleProps(source: string): string[] {
  const code = stripJsComments(source);
  const opener = /(?<![\w$])style=\{/g;
  const props: string[] = [];
  for (let match = opener.exec(code); match; match = opener.exec(code)) {
    const openAt = match.index + match[0].length - 1;
    const closeAt = closingBrace(code, openAt);
    props.push(code.slice(openAt + 1, closeAt));
    opener.lastIndex = closeAt + 1;
  }
  return props;
}
