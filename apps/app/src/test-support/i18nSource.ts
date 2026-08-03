/**
 * Source-of-truth extraction for the i18n suites (#500, #1398).
 *
 * The catalogs cannot be asserted against a hand-maintained list of English
 * strings: `translateCopy` resolves by English VALUE through `EN_VALUE_TO_KEY`,
 * so renaming a string at the render site silently misses the index and falls
 * back to the English it was handed. No error, no type failure. A test that
 * pins its own copy of the literals passes right through that — which is the
 * drift it was written to catch. These helpers read the real source instead, so
 * a rename either updates the catalog or fails the suite.
 */

/**
 * Every static literal passed to `tc("…")` / `tc('…')` in `source`.
 *
 * Deliberately skips `tc(varName)` and `tc(\`tmpl\`)`: those resolve at runtime
 * and cannot be checked from source. Copy behind them is covered by the
 * overlay-integrity assertion instead.
 */
export function extractTcLiterals(source: string): string[] {
  const out = new Set<string>();
  const re = /\btc\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    const value = parseStringLiteral(match[1]);
    if (value !== null && value.trim().length > 0) out.add(value);
  }
  return [...out];
}

/**
 * Every double-quoted string value inside the `const <name> = { … }` object
 * literal in `source`.
 *
 * Exists for copy that reaches `tc()` through a lookup rather than a literal —
 * `ShopRedirectOverlay`'s `FAILURE_DISCLOSURE` record is rendered as
 * `tc(FAILURE_DISCLOSURE[failureKind])`, so `extractTcLiterals` cannot see a
 * single one of its sentences. Throws rather than returning `[]` when the
 * declaration is missing, so a rename or refactor of the constant fails loudly
 * instead of quietly asserting nothing.
 */
export function extractStringRecordValues(
  source: string,
  declarationName: string,
): string[] {
  const start = source.indexOf(`const ${declarationName}`);
  if (start === -1) {
    throw new Error(
      `i18n source extraction: no \`const ${declarationName}\` in the given source. ` +
        `If it was renamed, update the test to match — do not delete the assertion.`,
    );
  }
  const open = source.indexOf("{", start);
  const close = source.indexOf("\n};", open);
  if (open === -1 || close === -1) {
    throw new Error(
      `i18n source extraction: could not find the object literal body of \`${declarationName}\`.`,
    );
  }
  const body = source.slice(open, close);
  const out = new Set<string>();
  // Match `key: "value"` pairs rather than bare quoted tokens: the record's
  // own explanatory comments quote fragments of the copy they discuss, and a
  // bare-string scan would assert those as catalog entries.
  const re = /(?:^|[\s,{])[A-Za-z_$][\w$]*\s*:\s*("(?:[^"\\]|\\.)*")/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(body)) !== null) {
    const value = parseStringLiteral(match[1]);
    if (value !== null && value.trim().length > 0) out.add(value);
  }
  return [...out];
}

function parseStringLiteral(raw: string): string | null {
  try {
    const value =
      raw[0] === "'"
        ? raw.slice(1, -1).replace(/\\'/g, "'").replace(/\\\\/g, "\\")
        : (JSON.parse(raw) as unknown);
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}
