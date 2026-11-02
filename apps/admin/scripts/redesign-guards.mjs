/**
 * The rules behind `check-redesign-guards.mjs`: three review findings that kept
 * coming back on the admin redesign pages (#5307), written down as patterns.
 *
 * MONEY (non-test files). Money is cut to 2 decimals, never rounded (#3106).
 * The kit's `formatMoney` in `src/redesign/format.ts` cuts; these flag the
 * hand-rolled formatting that rounds instead:
 *   - `money-to-fixed`: `.toFixed(` on a money value that was not cut first
 *     (`cutMoney2(x).toFixed(2)` is fine: it prints a value already cut);
 *   - `money-math-round`: `Math.round(` over a money value;
 *   - `money-fraction-digits`: `Intl.NumberFormat(` or `.toLocaleString(` with
 *     fixed money decimals (`minimumFractionDigits`, or `maximumFractionDigits`
 *     next to a money name), anywhere but the kit formatter.
 *
 * QUERY CLIENT (test files). `test-query-client`: `new QueryClient(` in a
 * redesign test. A test on the library defaults refetches on every mount, so a
 * stale-cache bug the app's own client (`makeQueryClient`: a 2 minute
 * `staleTime`, no refetch on mount) would show never shows. Use
 * `makeTestQueryClient()` or `renderWithAppQueryClient()` from
 * `src/redesign/testing/appQueryClient.tsx`.
 *
 * TIME ZONE (non-test files). `viewer-zone-date`: `toLocaleDateString(`,
 * `toLocaleTimeString(`, `Intl.DateTimeFormat(`, or a date `toLocaleString(`
 * whose own arguments do not pin `timeZone` to Asia/Bangkok (the literal, or a
 * name with "bangkok" in it such as `BANGKOK_TIMEZONE`). Without it the day is
 * the viewer's: right on a Bangkok laptop, wrong in CI (UTC) and for a
 * reviewer in Los Angeles. The Bangkok helpers to reach for instead are
 * `bangkokDayKey`, `bangkokDayStartUtcMs`, `bangkokMidnight` and
 * `nextBangkokMidnight` from `@gogocash/contracts`, and `bangkokToday`
 * (`src/lib/programmeRules.ts`) and `bangkokYearMonth`
 * (`src/lib/scoreHistoryRange.ts`) in the admin.
 *
 * All of it is text matching on comment-masked source, tuned to keep false
 * positives low rather than to catch everything. Known false negatives,
 * accepted: options passed as a variable, a receiver named for neither money
 * nor a date, and `.getDate()`-style reads.
 */

const MONEY_WORD =
  /amount|satang|baht|cashback|commission|payout|balance|reward|prize|price|earned|earning|money/i;

/** `fee` and `thb` as names (`feePercent`, `totalFee`, `target_thb_minor`), not inside `feed` or `coffee`. */
const MONEY_SHORT =
  /(?<![A-Za-z])(?:fee|thb)(?![a-z])|(?:Fee|Thb|THB)(?![a-z])/;

const isMoneyName = (text) => MONEY_WORD.test(text) || MONEY_SHORT.test(text);

/** Receivers that are already cut, so printing them with `.toFixed` is fine. */
const CUT_FIRST =
  /^(?:[\w$]+\.)?(?:cutMoney2|cutMoneyToMinor|cutMoneyToMicro|sumMoneyLines)\s*\(/;

const DATE_OPTION =
  /\b(?:timeZone|dateStyle|timeStyle|weekday|era|year|month|day|hour|minute|second|hour12|hourCycle)\s*:/;

/** `date`, `now`, `createdAt`, `startDate`, `lastSeenTime`; not `update` or `count`. */
const DATE_RECEIVER =
  /^(?:date|time|day|now|today|when|timestamp)$|[a-z0-9_](?:Date|Time|At|Day|Stamp)$/;

const BANGKOK_ZONE =
  /\btimeZone\s*:\s*(?:["'`]Asia\/Bangkok["'`]|[\w$.]*bangkok[\w$]*)/i;

/** The kit formatter is the one place allowed to choose money decimals. */
const KIT_FORMATTER = "src/redesign/format.ts";

const TEST_FILE = /\.(?:test|spec)\.[cm]?tsx?$/;

/**
 * The balanced `( ... )` that opens at `open`, skipping parentheses inside
 * string and template literals. Returns the text including both parentheses.
 */
function balancedFrom(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return text.slice(open, i + 1);
    } else if (ch === "'" || ch === '"' || ch === "`") {
      for (i += 1; i < text.length && text[i] !== ch; i += 1) {
        if (text[i] === "\\") i += 1;
      }
    }
  }
  return text.slice(open);
}

/**
 * The expression a `.method(` is called on: identifiers, dots, optional
 * chaining and whole bracket or parenthesis groups, read backwards from the
 * dot. `cutMoney2(row.amount).toFixed(2)` gives `cutMoney2(row.amount)`.
 */
function receiverBefore(text, dot) {
  let i = dot - 1;
  while (i >= 0) {
    const ch = text[i];
    if (ch === ")" || ch === "]") {
      let depth = 0;
      for (; i >= 0; i -= 1) {
        if (text[i] === ")" || text[i] === "]") depth += 1;
        else if (text[i] === "(" || text[i] === "[") {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      i -= 1;
    } else if (/[\w$.?!]/.test(ch)) {
      i -= 1;
    } else {
      break;
    }
  }
  return text.slice(i + 1, dot);
}

const squash = (value) => value.replace(/\s+/g, " ").trim().slice(0, 100);

const USE = {
  "money-to-fixed":
    "formatMoney from src/redesign/format.ts (it cuts), or cutMoney2(x).toFixed(2)",
  "money-math-round":
    "cutMoney2 / cutMoneyToMinor from @gogocash/contracts: money is cut, never rounded",
  "money-fraction-digits":
    "formatMoney from src/redesign/format.ts, the one place that sets money decimals",
  "test-query-client":
    "makeTestQueryClient() or renderWithAppQueryClient() from src/redesign/testing/appQueryClient.tsx",
  "viewer-zone-date":
    "timeZone: BANGKOK_TIMEZONE in the options, or bangkokDayKey / bangkokMidnight from @gogocash/contracts",
};

/**
 * Every finding in one comment-masked source file. `relFile` is the path
 * relative to the admin root; a test file only gets the test rule, any other
 * file only the money and time-zone rules.
 */
export function redesignGuardFindings(text, relFile) {
  const findings = [];
  const add = (index, rule, token) =>
    findings.push({ index, rule, token: squash(token), use: USE[rule] });

  if (TEST_FILE.test(relFile)) {
    for (const m of text.matchAll(/\bnew\s+QueryClient\s*\(/g)) {
      const open = m.index + m[0].length - 1;
      add(
        m.index,
        "test-query-client",
        `new QueryClient${balancedFrom(text, open)}`,
      );
    }
    return findings;
  }

  for (const m of text.matchAll(/\.toFixed\s*\(/g)) {
    const receiver = receiverBefore(text, m.index);
    if (CUT_FIRST.test(receiver) || !isMoneyName(receiver)) continue;
    const open = m.index + m[0].length - 1;
    add(
      m.index,
      "money-to-fixed",
      `${receiver}.toFixed${balancedFrom(text, open)}`,
    );
  }

  for (const m of text.matchAll(/\bMath\.round\s*\(/g)) {
    const args = balancedFrom(text, m.index + m[0].length - 1);
    if (isMoneyName(args))
      add(m.index, "money-math-round", `Math.round${args}`);
  }

  const isKitFormatter = relFile.split("\\").join("/") === KIT_FORMATTER;
  for (const m of text.matchAll(
    /\bIntl\.NumberFormat\s*\(|\.toLocaleString\s*\(/g,
  )) {
    if (isKitFormatter) break;
    const args = balancedFrom(text, m.index + m[0].length - 1);
    const receiver = m[0].startsWith(".") ? receiverBefore(text, m.index) : "";
    const fixedDecimals =
      /\bminimumFractionDigits\b/.test(args) ||
      (/\bmaximumFractionDigits\b/.test(args) &&
        isMoneyName(`${receiver} ${args}`));
    if (fixedDecimals) {
      add(
        m.index,
        "money-fraction-digits",
        `${receiver}${m[0].trim()}${args.slice(1)}`,
      );
    }
  }

  for (const m of text.matchAll(
    /\.toLocale(Date|Time)?String\s*\(|\bIntl\.DateTimeFormat\s*\(/g,
  )) {
    const args = balancedFrom(text, m.index + m[0].length - 1);
    const isPlainToLocaleString = m[0].startsWith(".") && !m[1];
    const receiver = m[0].startsWith(".") ? receiverBefore(text, m.index) : "";
    if (isPlainToLocaleString) {
      const last =
        receiver
          .replace(/[?!]+$/, "")
          .split(".")
          .pop() ?? "";
      const looksLikeDate =
        DATE_OPTION.test(args) ||
        /\bnew\s+Date\s*\(/.test(receiver) ||
        DATE_RECEIVER.test(last);
      if (!looksLikeDate) continue;
    }
    if (BANGKOK_ZONE.test(args)) continue;
    add(
      m.index,
      "viewer-zone-date",
      `${receiver}${m[0].trim()}${args.slice(1)}`,
    );
  }

  return findings;
}
