/**
 * The comment scanner the admin's class gates share: `check-dark-pairs.mjs`,
 * `check-control-system.mjs` and `placeholderContrast.test.ts` (#5705).
 *
 * It has no imports on purpose, so any gate can use it without a cycle:
 * `dark-pairing.mjs` imports `design-set.mjs`, so `design-set.mjs` could not
 * take a scanner from there.
 *
 * Strings are stepped over, so `accept="image/*"` or `"https://…"` never opens
 * a comment. The regex this replaced did, and hid everything from an upload
 * box's `image/*` to the next `*\/`: lines 200 to 240 of
 * `WithdrawPanelParts.tsx` were invisible to the dark gate (#5705, review
 * round 1). A `'` or `"` string ends at its match or at the line's end, so an
 * apostrophe in JSX text (`member's`) can only keep a comment on its own line,
 * never hide the lines after it. A template literal's `${…}` holes are code
 * again, so a comment inside one (a prettier-wrapped ternary) is still a
 * comment. A regex literal (`/"/g`) is stepped over too, to the end of its line
 * at most, so its quote opens no string.
 */

/**
 * Whether a `/` after `before` (the code so far, comments blanked) opens a
 * regex literal rather than dividing: it follows an operator, an opening
 * bracket, a comma or a keyword such as `return`. Not after `}`, `)` or `<`,
 * so a JSX `/>` or `</div>` is never read as one.
 */
function regexCanStart(before) {
  let k = before.length - 1;
  while (k >= 0 && /\s/.test(before[k])) k -= 1;
  if (k < 0 || "(,=:[!&|?{;+-*%>~^".includes(before[k])) return true;
  return /\b(?:return|typeof|case|in|of|void|yield|await|else|do)$/.test(
    before.slice(Math.max(0, k - 9), k + 1),
  );
}

/**
 * Every comment in a source file, and the file with those comments blanked.
 *
 * @param {string} text a whole source file
 * @returns {{
 *   masked: string,
 *   spans: { start: number, end: number, block: boolean }[],
 * }} `masked` is the same text with each comment replaced by spaces (byte
 *   offsets and newlines kept, so line numbers stay exact); `spans` lists each
 *   comment in order, `end` exclusive, a `//` comment ending before its newline
 */
export function scanComments(text) {
  const blank = (s) => s.replace(/[^\n]/g, " ");
  const spans = [];
  // The brace depth at which each open `${` hole began, innermost last.
  const holes = [];
  let depth = 0;
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "/" && (next === "/" || next === "*")) {
      const close = next === "/" ? "\n" : "*/";
      const at = text.indexOf(close, i + 2);
      const stop =
        at === -1 ? text.length : next === "/" ? at : at + close.length;
      spans.push({ start: i, end: stop, block: next === "*" });
      out += blank(text.slice(i, stop));
      i = stop;
    } else if (c === "/" && regexCanStart(out)) {
      let j = i + 1;
      let inClass = false;
      while (j < text.length && text[j] !== "\n") {
        const ch = text[j];
        if (ch === "\\") j += 1;
        else if (ch === "[") inClass = true;
        else if (ch === "]") inClass = false;
        else if (ch === "/" && !inClass) break;
        j += 1;
      }
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== "\n") {
        j += text[j] === "\\" ? 2 : 1;
      }
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "`" || (c === "}" && holes.at(-1) === depth)) {
      // Template text, from a backtick or the end of a hole, up to the next
      // backtick (the literal ends) or `${` (a hole opens).
      if (c === "}") holes.pop();
      let j = i + 1;
      while (
        j < text.length &&
        text[j] !== "`" &&
        !(text[j] === "$" && text[j + 1] === "{")
      ) {
        j += text[j] === "\\" ? 2 : 1;
      }
      if (text[j] === "$") {
        holes.push(depth);
        out += text.slice(i, j + 2);
        i = j + 2;
      } else {
        out += text.slice(i, j + 1);
        i = j + 1;
      }
    } else {
      if (c === "{") depth += 1;
      else if (c === "}") depth -= 1;
      out += c;
      i += 1;
    }
  }
  return { masked: out, spans };
}

/**
 * Blanks out comment bodies while keeping every byte offset and newline, so
 * line numbers stay exact and a JSDoc that quotes class strings in prose
 * (e.g. `ui/StatusTag.tsx`) is never read as code.
 *
 * @param {string} text a whole source file
 * @returns {string} the same text, comments replaced by spaces
 */
export function maskComments(text) {
  return scanComments(text).masked;
}
