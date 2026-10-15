// Lexical helpers for the W1 S5 kit's SQL files (design 2.3). Pure: no I/O.
//
// stripSql blanks comments, single-quoted strings and double-quoted
// identifiers, and dollar-quoted bodies when asked, so a keyword inside any of
// them never classifies a file. Blanked spans keep their newlines, so line
// anchors still hold. The lexer fails closed: an E'' string, or an unterminated
// quote, dollar quote or block comment, throws TX_LEX.

export class SqlTextError extends Error {
  constructor(code) {
    super(code);
    this.name = "SqlTextError";
    this.code = code;
  }
}

const IDENTIFIER_CHAR = /[A-Za-z0-9_$]/;
const DOLLAR_OPEN = /\$([A-Za-z_][A-Za-z0-9_]*)?\$/y;

/** `text` with comments, strings and identifiers blanked (and dollar bodies, when `bodies` is true). */
export function stripSql(text, { bodies = false } = {}) {
  const out = text.split("");
  const blank = (from, to) => {
    for (let index = from; index < to; index += 1) {
      if (out[index] !== "\n") out[index] = " ";
    }
  };
  const length = text.length;
  let at = 0;
  while (at < length) {
    const char = text[at];
    const next = text[at + 1];
    if (char === "-" && next === "-") {
      let end = text.indexOf("\n", at);
      if (end < 0) end = length;
      blank(at, end);
      at = end;
      continue;
    }
    if (char === "/" && next === "*") {
      let depth = 1;
      let end = at + 2;
      while (end < length && depth > 0) {
        if (text[end] === "/" && text[end + 1] === "*") {
          depth += 1;
          end += 2;
        } else if (text[end] === "*" && text[end + 1] === "/") {
          depth -= 1;
          end += 2;
        } else end += 1;
      }
      if (depth > 0) throw new SqlTextError("TX_LEX");
      blank(at, end);
      at = end;
      continue;
    }
    if ((char === "E" || char === "e") && next === "'" && (at === 0 || !IDENTIFIER_CHAR.test(text[at - 1]))) {
      throw new SqlTextError("TX_LEX");
    }
    if (char === "'" || char === '"') {
      let end = at + 1;
      for (;;) {
        if (end >= length) throw new SqlTextError("TX_LEX");
        if (text[end] === char) {
          if (text[end + 1] === char) {
            end += 2;
            continue;
          }
          end += 1;
          break;
        }
        end += 1;
      }
      blank(at, end);
      at = end;
      continue;
    }
    if (char === "$" && (at === 0 || !IDENTIFIER_CHAR.test(text[at - 1]))) {
      DOLLAR_OPEN.lastIndex = at;
      const open = DOLLAR_OPEN.exec(text);
      if (open !== null) {
        const delimiter = open[0];
        const close = text.indexOf(delimiter, at + delimiter.length);
        if (close < 0) throw new SqlTextError("TX_LEX");
        const end = close + delimiter.length;
        if (bodies) blank(at, end);
        at = end;
        continue;
      }
    }
    at += 1;
  }
  return out.join("");
}

/**
 * "self" when the file opens with a top-level BEGIN; and closes with a
 * top-level COMMIT; (nothing after it). "wrap" otherwise, when no top-level
 * COMMIT, ROLLBACK or END would end a transaction the wrapper opened.
 */
export function classifyTransaction(text) {
  const code = stripSql(text, { bodies: true });
  if (/^BEGIN;\s*$/m.test(code)) {
    const commits = [...code.matchAll(/^COMMIT;[ \t]*$/gm)];
    if (commits.length === 0) throw new SqlTextError("TX_UNBALANCED");
    const last = commits[commits.length - 1];
    if (code.slice(last.index + last[0].length).trim() !== "") throw new SqlTextError("TX_TRAILING");
    return "self";
  }
  if (/^\s*(COMMIT|ROLLBACK|END)\s*;/im.test(code)) throw new SqlTextError("TX_STRAY");
  return "wrap";
}
