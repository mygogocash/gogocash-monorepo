/**
 * The rules behind `check-redesign-guards.mjs`: three review findings that kept
 * coming back on the admin redesign pages (#5307), written down as patterns.
 *
 * MONEY (non-test files). Money is cut to 2 decimals, never rounded (#3106).
 * The kit's `formatMoney` in `src/redesign/format.ts` cuts; these flag the
 * hand-rolled formatting that rounds instead:
 *   - `money-to-fixed`: `.toFixed(` on a money value, unless it prints an
 *     amount already cut to 2 decimals (`cutMoney2(x).toFixed(2)`);
 *   - `money-math-round`: `Math.round(` over a money value;
 *   - `money-fraction-digits`: `Intl.NumberFormat(` or `.toLocaleString(` on
 *     money, anywhere (the kit formatter cuts on the digits and needs no Intl).
 *     Money decimals set (`style: "currency"`, or fraction digits next to a
 *     money name) round; Intl's default decimals (a money value with no
 *     fraction digits) round at the third decimal and do not pad. What is
 *     formatted is the receiver, an inline `.format(...)`, and every
 *     `NAME.format(...)` of the name a formatter is kept under, so
 *     `const TWO_DP = new Intl.NumberFormat(...)` is judged by what it prints.
 *     Options passed in a variable or spread from one declared in the same
 *     file are read too.
 *
 * QUERY CLIENT (every file). `test-query-client`: `new QueryClient(`, also
 * aliased (`QueryClient as QC`) or namespaced (`RQ.QueryClient`). A test on
 * the library defaults refetches on every mount, so a stale-cache bug the
 * app's own client (`makeQueryClient`: a 2 minute `staleTime`, no refetch on
 * mount) would show never shows. Use `makeTestQueryClient()` or
 * `renderWithAppQueryClient()` from `src/redesign/testing/appQueryClient.tsx`.
 *
 * TIME ZONE (non-test files). `viewer-zone-date`: `toLocaleDateString(`,
 * `toLocaleTimeString(`, `Intl.DateTimeFormat(`, or a date `toLocaleString(`
 * (on `new Date(...)`, a date-named value, or with date options) whose options
 * do not pin `timeZone` to Asia/Bangkok: the literal, or a name that is
 * "bangkok" plus at most the words time, zone, timezone or tz, such as
 * `BANGKOK_TIMEZONE`, as the whole value (`isBangkok ? ... :` or
 * `?? BANGKOK_TIMEZONE` leaves a branch in the viewer's zone, and a name that
 * merely holds the word, such as `isBangkok`, is not a zone). Without it
 * the day is the viewer's: right on a Bangkok laptop, wrong in CI (UTC) and
 * for a reviewer in Los Angeles.
 * The Bangkok helpers to reach for instead are `bangkokDayKey`,
 * `bangkokDayStartUtcMs`, `bangkokMidnight` and `nextBangkokMidnight` from
 * `@gogocash/contracts`, and `bangkokToday` (`src/lib/programmeRules.ts`) and
 * `bangkokYearMonth` (`src/lib/scoreHistoryRange.ts`) in the admin.
 *
 * MOTION (non-test files; #5709 M1). `raw-motion`: a Tailwind class that sets
 * a duration or a curve of its own (`duration-200`, `ease-out`,
 * `hover:duration-[250ms]`, `ease-(--x)`, `[transition-duration:300ms]`),
 * behind any variant. The kit's `duration-ggc-*` and `ease-ggc-*` utilities
 * (globals.css) carry the reduced-motion rule (the micro duration, a linear
 * curve); a raw class skips it, so motion keeps its full length and curve for
 * an admin who asked for less. Those utilities do not choose what moves: only
 * `transition-ggc` stops movement under reduced motion. Tailwind's
 * `transition`, `transition-all` and `transition-transform` still slide, so
 * they need `motion-reduce:transition-none`; this rule does not check that
 * (`src/app/ggcMotion.css.test.ts` scans the redesign for it). A test may
 * still name a raw class it checks for. "Ease-in" and "ease-out" are also
 * English, so copy is skipped: JSX text between tags, and a string or
 * template that reads as a sentence (a word with a capital letter, a clause
 * mark or a character no class has), unless it sits where classes go (a
 * `className` or `class` attribute, or the arguments of `cn`, `clsx`, `cva`,
 * `twMerge` and the like). Known false positive, accepted: a lowercase
 * fragment with neither, such as "an ease-in period" in a string, which takes
 * a `guard-ok: raw-motion`. Known false negatives, accepted: a duration in an
 * inline `style`, a class name built from pieces at runtime, and a class list
 * outside those places that holds a capital or a clause mark.
 *
 * SUPPRESSION. `// guard-ok: <rule> <reason>` in a real comment (never in a
 * string) covers one finding of its rule on one line: the line it shares with
 * code, else (alone on its line, or alone in JSX braces as
 * `{/* guard-ok: … *\/}`) the line right below it. A second finding of the
 * rule on that line needs a hatch of its own. The rule must be named and the
 * reason must be at least three words. A malformed or unused `guard-ok:` is
 * itself a failure.
 *
 * Comments are found with the TypeScript parser, so `accept="image/*"` or a
 * URL in a string hides nothing. The rules are text patterns over that
 * comment-masked source, tuned to keep false positives low rather than to
 * catch everything. Known false negatives, accepted: a receiver named for
 * neither money nor a date, options built at runtime, a formatter used from
 * another file, and `.getDate()`-style reads.
 */
import { parse } from "@typescript-eslint/parser";

export const RULES = [
  "money-to-fixed",
  "money-math-round",
  "money-fraction-digits",
  "test-query-client",
  "viewer-zone-date",
  "generic-error-copy",
  "raw-error-message",
  "error-line-mounted",
  "raw-motion",
];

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
  "generic-error-copy":
    "say what happened and what to do: ErrorLine or ToastStack, or describeError from src/redesign/ui/errorCases.ts",
  "raw-error-message":
    "the server's words through ErrorLine, ToastStack or describeError (src/redesign/ui/errorCases.ts), or getApiErrorMessage(error, '<plain words>')",
  "error-line-mounted":
    "keep <ErrorLine error={error} /> on the page and pass error={null}: its status region must be there before a wait arrives (docs/agents/LESSONS.md, #5226)",
  "raw-motion":
    "duration-ggc-* and ease-ggc-* (with transition-ggc, the property list that stops movement under reduced motion) from globals.css",
};

/**
 * ERROR WORDS (#5710 E1, non-test files). Every redesign error says what
 * happened in plain words, through the error kit (`src/redesign/ui/
 * errorCases.ts`, `ErrorLine`, `ToastStack`):
 *   - `generic-error-copy`: "Something went wrong" in any case, in a string,
 *     a template or JSX text, and the app's `GENERIC_ERROR_MESSAGE`;
 *   - `raw-error-message`: axios's own English ("Request failed with status
 *     code", "Network Error", "timeout of 30000ms exceeded") and the code that
 *     would show it: an Error's own `.message` shown for any Error
 *     (`x instanceof Error ? x.message`, `&& x.message` not compared), a cast
 *     to `Error`, `AxiosError` or a `{ message }` shape read for its message,
 *     a query's `.error?.message`, and `String(err)`, `${err}` or
 *     `err.toString()` on an error named `e`, `err` or `error`; and the
 *     `.message` of an error so named shown in JSX or a template
 *     (`{error?.message}`) or put into state (`setNotice(err.message)`).
 * `generic-error-copy` also catches `friendlyStatusMessage(status)` with any
 * argument but a status it names (401, 403, 404, 408, 429): it falls back to
 * the generic line for every other status, so a bare 400, 409 or 422 reads
 * "Something went wrong" (#5710 round 2). A comparison with it is not caught.
 * A comparison (`error.message === KNOWN_WORDS`) only reads the message and
 * is not caught; nor is a page's own Error class (`instanceof SaveRefused`).
 * Tests quote both to prove a page never shows them, so tests are exempt.
 * Known false negatives, accepted: `getApiErrorMessage(error)` with no
 * fallback (its default is the generic line; the kit's adoption ticket, E5 of
 * #5710, replaces those calls page by page) and a message read under another
 * name.
 *
 * MOUNTED ERROR LINE (#5710 round 2, non-test files). `error-line-mounted`:
 * the kit's `ErrorLine` (the default import of a module path ending in
 * `/ErrorLine`, under whatever name, `import { default as Line }` included)
 * drawn only once there is an error: after `?`, `:`, `&&` or `||`
 * (`{error ? <ErrorLine ... /> : null}`, `{error == null ? null : <ErrorLine
 * ... />}`, `{error && <ErrorLine ... />}`). Its status region then arrives
 * together with a wait's words, which is often not read
 * (docs/agents/LESSONS.md, #5226): keep it mounted and pass `error={null}`.
 * Another component that is also named `ErrorLine` (the brands' alert line)
 * is not the kit's and is not caught.
 *
 * Accepted false negatives (#5710 round 3), which review catches instead:
 * the line wrapped in another element inside the condition (`{error ? (<div>
 * <ErrorLine ... /></div>) : null}`), an early return (`if (!error) return
 * null;` before `return <ErrorLine ... />`), and the line re-exported or
 * passed on as a value. An object property (`{ line: <ErrorLine ... /> }`)
 * reads as a ternary's else branch: put the line in JSX, or use the hatch.
 */
const GENERIC_COPY = /something went wrong/gi;
const GENERIC_CONSTANT = /\bGENERIC_ERROR_MESSAGE\b/g;
/** Not compared, and not given a status it names: it may fall back to the generic line. */
const STATUS_FALLBACK =
  /(?<![!=]==?\s*)\bfriendlyStatusMessage\s*\((?!\s*(?:401|403|404|408|429)\s*\))/g;
/**
 * The kit's ErrorLine, by its default import: `import Line from
 * "../ui/ErrorLine"` (group 1) or `import { default as Line } from
 * "../ui/ErrorLine"` (group 2).
 */
const KIT_ERROR_LINE_IMPORT =
  /\bimport\s+(?:([A-Za-z_$][\w$]*)\s*(?:,\s*\{[^}]*\}\s*)?|\{[^}]*?\bdefault\s+as\s+([A-Za-z_$][\w$]*)[^}]*\}\s*)from\s*["'][^"']*\/ErrorLine["']/g;
const AXIOS_ENGLISH =
  /Request failed with status code|\bNetwork Error\b|\btimeout of \d+ms exceeded/g;
const ERROR_NAME = "(?:e|err|error)";
/** After a `.message`: it is compared or read further, not shown. */
const NOT_SHOWN = String.raw`(?!\s*(?:[!=]==?|\.|\(|\[))`;
const RAW_MESSAGE = [
  new RegExp(
    String.raw`\binstanceof\s+Error\s*\?\s*[\w$.]+\s*\??\.\s*message\b${NOT_SHOWN}`,
    "g",
  ),
  new RegExp(
    String.raw`\binstanceof\s+Error\s*&&\s*[\w$.]+\s*\??\.\s*message\b${NOT_SHOWN}`,
    "g",
  ),
  new RegExp(
    String.raw`\bas\s+(?:Error|AxiosError)\s*\)\s*\??\.\s*message\b${NOT_SHOWN}`,
    "g",
  ),
  new RegExp(
    String.raw`\bas\s*\{\s*message\??\s*:[^}]*\}\s*\)\s*\??\.\s*message\b${NOT_SHOWN}`,
    "g",
  ),
  new RegExp(String.raw`\.error\s*\??\.\s*message\b${NOT_SHOWN}`, "g"),
  new RegExp(`\\bString\\(\\s*${ERROR_NAME}\\s*\\)`, "g"),
  new RegExp(`\\$\\{\\s*${ERROR_NAME}\\s*\\}`, "g"),
  new RegExp(`(?<![\\w$.])${ERROR_NAME}\\s*\\??\\.\\s*toString\\(\\s*\\)`, "g"),
  // Shown in JSX or a template, or put into state: `{error?.message}`,
  // `setNotice(err.message)`. A typed `Error | null` needs no cast.
  new RegExp(
    String.raw`(?:\{\s*|\bset[A-Z][\w$]*\(\s*)${ERROR_NAME}\s*\??\.\s*message\b${NOT_SHOWN}`,
    "g",
  ),
];

/**
 * A Tailwind class that sets a duration or a curve of its own, as written:
 * any variants first (`hover:`, `md:`, `data-[open]:`, `[&>*]:`,
 * `group-hover/row:`, `*:` and `**:`, and a bracket holding one bracket of
 * its own, `has-[[data-open]]:`), the important mark at either end, then a
 * value Tailwind reads as motion: a number of milliseconds, `initial`, a stock
 * curve, an arbitrary `[...]` or a `(--var)`; or the arbitrary properties
 * `[transition:…]`, `[transition-duration:…]` and
 * `[transition-timing-function:…]`. The kit's `duration-ggc-*` and
 * `ease-ggc-*` match none of these values, and neither does copy such as
 * "ease-of-use", "duration-free", "ease-into" or "duration-3x", nor a file
 * name such as "ease-out.svg": the value must end the class. Copy that uses
 * the words themselves is left out by `copySpans`.
 */
const RAW_MOTION = new RegExp(
  [
    String.raw`(?<![\w$@/.:\[\]!*-])`,
    String.raw`((?:(?:\*{1,2}|[\w@/.-]*\[(?:[^\[\]\s]|\[[^\[\]\s]*\])*\][\w@/.-]*|[\w@/.-]+):)*!?`,
    String.raw`(?:(?:duration|ease)-(?:\d+(?:\.\d+)?|initial|linear|in-out|in|out|\[[^\]\s]+\]|\(--[\w-]+\))`,
    String.raw`|\[transition(?:-duration|-timing-function)?:[^\]\s]+\])!?)`,
    String.raw`(?![\w\[\].-])`,
  ].join(""),
  "g",
);

/** A JSX attribute that holds classes: `className`, `class`, `panelClassName`. */
const CLASS_ATTRIBUTE = /^(?:class|className|[\w$]+ClassName)$/;

/** Helpers whose arguments are class lists, at any depth. */
const CLASS_HELPERS = new Set([
  "cn",
  "clsx",
  "cx",
  "cva",
  "tv",
  "twMerge",
  "twJoin",
  "classNames",
  "classnames",
]);

/**
 * Text that reads as a sentence, not a class list: a word that, once its
 * bracketed and parenthesised values are dropped (`has-[[data-open]]:`,
 * `ease-(--x)`), holds a capital letter, a character no class has (Thai, an
 * apostrophe), or ends on a clause mark (`.`, `,`, `;`, `?`).
 */
function readsAsProse(text) {
  return text.split(/\s+/).some((word) => {
    let bare = word;
    for (let before = ""; before !== bare;) {
      before = bare;
      bare = bare.replace(/\[[^[\]]*\]|\([^()]*\)/g, "");
    }
    return /[A-Z]|[^\w:/.!@*%-]|[.,;?]$/.test(bare);
  });
}

const nameOf = (node) =>
  node?.type === "Identifier" || node?.type === "JSXIdentifier"
    ? node.name
    : node?.type === "MemberExpression"
      ? nameOf(node.property)
      : node?.type === "JSXNamespacedName"
        ? nameOf(node.name)
        : "";

/**
 * The source ranges that are copy, never classes (#5709 review round 2, L1):
 * JSX text between tags, and a string or a template whose text reads as a
 * sentence, unless it sits where classes go (a class attribute, or a class
 * helper's arguments), where every string is a class list.
 */
function copySpans(ast) {
  const spans = [];
  const visit = (node, inClasses) => {
    if (!node || typeof node.type !== "string") return;
    if (node.type === "JSXText") {
      spans.push(node.range);
      return;
    }
    if (!inClasses && node.type === "Literal" && typeof node.value === "string")
      if (readsAsProse(node.value)) spans.push(node.range);
    if (!inClasses && node.type === "TemplateLiteral") {
      const text = node.quasis.map((q) => q.value.cooked ?? q.value.raw);
      if (readsAsProse(text.join(" ")))
        for (const quasi of node.quasis) spans.push(quasi.range);
    }
    const classes =
      inClasses ||
      (node.type === "JSXAttribute" &&
        CLASS_ATTRIBUTE.test(nameOf(node.name))) ||
      (node.type === "CallExpression" &&
        CLASS_HELPERS.has(nameOf(node.callee)));
    for (const [key, child] of Object.entries(node)) {
      if (key === "parent" || key === "range" || key === "loc") continue;
      if (Array.isArray(child)) for (const c of child) visit(c, classes);
      else if (child && typeof child === "object") visit(child, classes);
    }
  };
  for (const statement of ast.body) visit(statement, false);
  return spans;
}

/** Name words that make an identifier money: `max_cap`, `totalFees`, `target_thb_minor`. */
const MONEY_WORDS = new Set([
  "amount",
  "amounts",
  "satang",
  "baht",
  "thb",
  "cashback",
  "commission",
  "commissions",
  "payout",
  "payouts",
  "balance",
  "balances",
  "reward",
  "rewards",
  "prize",
  "prizes",
  "price",
  "prices",
  "earned",
  "earning",
  "earnings",
  "money",
  "fee",
  "fees",
  "cap",
  "gmv",
  "minor",
  "cents",
  "payment",
  "payments",
]);

/** Name words that make an identifier a count or a ratio: `priceInPoints`, `feePercent`. */
const NOT_MONEY_WORDS = new Set([
  "point",
  "points",
  "percent",
  "percentage",
  "pct",
  "rate",
  "rates",
  "ratio",
  "count",
  "counts",
  "score",
  "scores",
  "weight",
  "weights",
  "share",
  "shares",
]);

/** `totalFees` -> ["total", "fees"]; `target_thb_minor` -> ["target", "thb", "minor"]. */
function nameWords(identifier) {
  return identifier
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_$]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

function isMoneyIdentifier(identifier) {
  const words = nameWords(identifier);
  if (words.some((word) => NOT_MONEY_WORDS.has(word))) return false;
  return words.some((word) => MONEY_WORDS.has(word));
}

const hasMoneyName = (text) =>
  (text.match(/[A-Za-z_$][\w$]*/g) ?? []).some(isMoneyIdentifier);

/**
 * The value an expression ends in is money: its last property chain ends in a
 * money name and no part of the chain is a count or ratio. `row.payout`,
 * `Number(row.amount)` and `(row.amount / 100)` are; `row.rewards.length`,
 * `data.counts.prohibits_cashback`, `(bytes / KB)` and a date such as
 * `row.payoutDate` are not. Stricter than `hasMoneyName`, for formatting that
 * names no decimals at all.
 */
function isMoneyValue(expression) {
  const chain =
    /([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)[^A-Za-z_$]*$/.exec(
      expression,
    )?.[1] ?? "";
  const parts = chain.split(".").map((part) => part.trim());
  const last = parts.at(-1) ?? "";
  return (
    isMoneyIdentifier(last) &&
    isMoneyIdentifier(parts.join("_")) &&
    !DATE_RECEIVER.test(last)
  );
}

/**
 * Receivers already cut to 2 decimals, so `.toFixed(2)` only prints them. Not
 * `cutMoneyToMinor`: it is whole satang, so `.toFixed(2)` prints 12.34 as
 * "1234.00".
 */
const CUT_FIRST = /^(?:[\w$]+\.)?(?:cutMoney2|sumMoneyLines)\s*\(/;

const DATE_OPTION =
  /\b(?:timeZone|dateStyle|timeStyle|weekday|era|year|month|day|hour|minute|second|hour12|hourCycle)\s*:/;

/** `date`, `now`, `createdAt`, `startDate`, `lastSeenTime`; not `update` or `count`. */
const DATE_RECEIVER =
  /^(?:date|time|day|now|today|when|timestamp)$|[a-z0-9_](?:Date|Time|At|Day|Stamp)$/;

/**
 * Every `timeZone:` value that is the whole value: a literal or a dotted name
 * with nothing after it but the next key or the end.
 */
const ZONE_VALUE = /\btimeZone\s*:\s*(["'`][^"'`]*["'`]|[\w$.]+)\s*(?=[,}]|$)/g;

/** The words that may follow "bangkok" in a zone's name: `BANGKOK_TIMEZONE`. */
const ZONE_WORDS = new Set(["time", "zone", "timezone", "tz"]);

/**
 * The options pin the zone to Bangkok: the literal "Asia/Bangkok", or a name
 * (its last dotted part) that is "bangkok" followed by nothing but zone words,
 * such as `BANGKOK`, `BANGKOK_TIMEZONE` or `contracts.bangkokTimeZone`. A name
 * that merely holds the word (`isBangkok`, `bangkokOffsetHours`) is not a zone.
 */
function pinsBangkok(options) {
  for (const m of options.matchAll(ZONE_VALUE)) {
    const value = m[1];
    if (/^["'`]Asia\/Bangkok["'`]$/.test(value)) return true;
    const [first, ...rest] = nameWords(value.split(".").pop() ?? "");
    if (first === "bangkok" && rest.every((word) => ZONE_WORDS.has(word)))
      return true;
  }
  return false;
}

const TEST_FILE = /\.(?:test|spec)\.[cm]?tsx?$/;

const SUPPRESSION = /^\s*\**\s*guard-ok:(.*)$/s;

/**
 * The balanced group that opens at `open` (`(` or `{`), skipping brackets
 * inside string and template literals. Returns the text including both ends.
 */
function balancedFrom(text, open) {
  const close = text[open] === "{" ? "}" : ")";
  const opener = text[open];
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === opener) depth += 1;
    else if (ch === close) {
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
 * dot, plus a `new ` in front. `cutMoney2(row.amount).toFixed(2)` gives
 * `cutMoney2(row.amount)`; `new Date(x).toLocaleString()` gives `new Date(x)`.
 * Whitespace right before a dot of the chain is skipped and left out, since
 * Prettier breaks a long chain there: `Number(row.payout)\n  .toFixed(2)`
 * gives `Number(row.payout)`. Comments are already blanked to spaces.
 */
function receiverBefore(text, dot) {
  const gaps = [];
  let i = dot - 1;
  while (i >= 0) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      if (!/^\??\./.test(text.slice(i + 1, i + 3))) break;
      const gapEnd = i + 1;
      while (i >= 0 && /\s/.test(text[i])) i -= 1;
      gaps.push([i + 1, gapEnd]);
    } else if (ch === ")" || ch === "]") {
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
  let receiver = "";
  let from = i + 1;
  for (const [start, end] of gaps.reverse()) {
    receiver += text.slice(from, start);
    from = end;
  }
  receiver += text.slice(from, dot);
  const before = text.slice(Math.max(0, i - 3), i + 1);
  return /\bnew\s$/.test(before) ? `new ${receiver}` : receiver;
}

/**
 * The options a formatter call really gets: its own argument text, plus the
 * object literal behind an identifier passed as an argument or spread into
 * one, when that identifier is declared in the same file.
 */
function optionsText(code, args) {
  const names = new Set();
  for (const m of args.matchAll(/(?:^\(|,)\s*([A-Za-z_$][\w$]*)\s*(?=[,)])/g)) {
    names.add(m[1]);
  }
  for (const m of args.matchAll(/\.\.\.\s*([A-Za-z_$][\w$]*)/g))
    names.add(m[1]);
  let resolved = args;
  for (const name of names) {
    const decl = new RegExp(
      `\\b(?:const|let|var)\\s+${escapeRegExp(name)}\\s*(?::[^=;]+)?=\\s*\\{`,
    ).exec(code);
    if (decl)
      resolved += ` ${balancedFrom(code, decl.index + decl[0].length - 1)}`;
  }
  return resolved;
}

/**
 * The argument text of every `NAME.format(...)` (or `formatToParts`,
 * `formatRange`) in the file: what a formatter kept under `NAME` prints.
 */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function keptFormatCalls(code, name) {
  if (!name) return [];
  const call = new RegExp(
    `(?<![\\w$.])${escapeRegExp(name)}\\s*\\??\\.\\s*format(?:ToParts|Range|RangeToParts)?\\s*\\(`,
    "g",
  );
  return [...code.matchAll(call)].map((m) =>
    balancedFrom(code, m.index + m[0].length - 1),
  );
}

/** `MONEY` in `const MONEY = new Intl.NumberFormat(`. */
function assignedName(code, index) {
  const before = code.slice(Math.max(0, index - 120), index);
  const m = /(?:const|let|var)\s+([\w$]+)\s*(?::[^=]+)?=\s*(?:new\s+)?$/.exec(
    before,
  );
  return m ? m[1] : "";
}

const squash = (value) => value.replace(/\s+/g, " ").trim().slice(0, 100);

/**
 * The source with every comment blanked (offsets and newlines kept), the
 * comments themselves, and the syntax tree. Comments come from the TypeScript
 * parser, so a `/*` or `//` inside a string, a template or JSX text is never
 * taken for one.
 */
function maskComments(source, relFile) {
  let ast;
  try {
    ast = parse(source, {
      comment: true,
      jsx: /\.[cm]?[jt]sx$/.test(relFile),
      range: true,
    });
  } catch (error) {
    throw new Error(`${relFile}: cannot parse (${error.message})`);
  }
  const { comments } = ast;
  let code = "";
  let cursor = 0;
  for (const comment of comments) {
    const [start, end] = comment.range;
    code += source.slice(cursor, start);
    code += source.slice(start, end).replace(/[^\n]/g, " ");
    cursor = end;
  }
  code += source.slice(cursor);
  return { code, comments, ast };
}

function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1)
    if (text[i] === "\n") starts.push(i + 1);
  return starts;
}

function lineAt(starts, index) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

/**
 * Every `guard-ok:` comment: the line it covers, the rule it names, and
 * whether it is well formed.
 */
function suppressionsIn(source, comments, starts) {
  const found = [];
  for (const comment of comments) {
    const m = SUPPRESSION.exec(comment.value);
    if (!m) continue;
    const [start, end] = comment.range;
    const line = lineAt(starts, start);
    const endLine = lineAt(starts, end);
    const lineEnd = source.indexOf("\n", end);
    const before = source.slice(starts[line - 1], start).trim();
    const after = source
      .slice(end, lineEnd === -1 ? source.length : lineEnd)
      .trim();
    // A JSX comment needs its braces, so `{/* guard-ok: … */}` alone on a line
    // is a line of its own too.
    const alone =
      (before === "" && after === "") || (before === "{" && after === "}");
    const words = m[1].trim().split(/\s+/).filter(Boolean);
    const [rule = "", ...reason] = words;
    let problem = null;
    if (!RULES.includes(rule))
      problem = `names no rule (one of ${RULES.join(", ")})`;
    else if (reason.length < 3)
      problem = "gives no reason (three words or more)";
    found.push({
      line,
      // Alone: the line below. Else the line it shares with code: its first
      // line when code is before it, its last when code only follows it.
      covers: alone ? endLine + 1 : before !== "" ? line : endLine,
      rule,
      problem,
      text: squash(comment.value),
      used: false,
    });
  }
  return found;
}

/**
 * Every finding in one source file, after `guard-ok:` suppressions, plus the
 * suppressions that are malformed or cover nothing. `relFile` is the path
 * relative to the admin root.
 */
export function scanSource(source, relFile) {
  const { code, comments, ast } = maskComments(source, relFile);
  const starts = lineStarts(source);
  const raw = [];
  const add = (index, rule, token) =>
    raw.push({ index, rule, token: squash(token) });
  const isTest = TEST_FILE.test(relFile);

  const clientNames = ["(?:[\\w$]+\\.)*QueryClient"];
  for (const m of code.matchAll(/\bQueryClient\s+as\s+([A-Za-z_$][\w$]*)/g)) {
    clientNames.push(escapeRegExp(m[1]));
  }
  const newClient = new RegExp(
    `\\bnew\\s+(${clientNames.join("|")})\\s*\\(`,
    "g",
  );
  for (const m of code.matchAll(newClient)) {
    const open = m.index + m[0].length - 1;
    add(m.index, "test-query-client", `new ${m[1]}${balancedFrom(code, open)}`);
  }

  if (!isTest) {
    for (const m of code.matchAll(/\.toFixed\s*\(/g)) {
      const receiver = receiverBefore(code, m.index);
      const args = balancedFrom(code, m.index + m[0].length - 1);
      const printsCut = CUT_FIRST.test(receiver) && /^\(\s*2\s*\)$/.test(args);
      if (printsCut || !hasMoneyName(receiver)) continue;
      add(m.index, "money-to-fixed", `${receiver}.toFixed${args}`);
    }

    for (const m of code.matchAll(/\bMath\.round\s*\(/g)) {
      const args = balancedFrom(code, m.index + m[0].length - 1);
      if (hasMoneyName(args))
        add(m.index, "money-math-round", `Math.round${args}`);
    }

    for (const m of code.matchAll(
      /\bIntl\.NumberFormat\s*\(|\.toLocaleString\s*\(/g,
    )) {
      const args = balancedFrom(code, m.index + m[0].length - 1);
      const options = optionsText(code, args);
      if (/\bstyle\s*:\s*["'`]percent["'`]/.test(options)) continue;
      const isMethod = m[0].startsWith(".");
      const receiver = isMethod ? receiverBefore(code, m.index) : "";
      const name = isMethod ? "" : assignedName(code, m.index);
      // What is formatted: the receiver, an inline `.format(...)` right after
      // the call, and every `NAME.format(...)` of the name it is kept under.
      const after = m.index + m[0].length - 1 + args.length;
      const formatCall = /^\s*\.format\s*\(/.exec(
        code.slice(after, after + 40),
      );
      const formatted = [
        receiver,
        formatCall ? balancedFrom(code, after + formatCall[0].length - 1) : "",
        ...keptFormatCalls(code, name),
      ].filter(Boolean);
      const money =
        /\bstyle\s*:\s*["'`]currency["'`]/.test(options) ||
        (/\b(?:minimum|maximum)FractionDigits\b/.test(options)
          ? hasMoneyName(`${name} ${formatted.join(" ")} ${options}`)
          : [name, ...formatted].some(isMoneyValue));
      if (money) {
        add(
          m.index,
          "money-fraction-digits",
          `${receiver}${m[0].trim()}${args.slice(1)}`,
        );
      }
    }

    for (const m of code.matchAll(
      /\.toLocale(Date|Time)?String\s*\(|\bIntl\.DateTimeFormat\s*\(/g,
    )) {
      const args = balancedFrom(code, m.index + m[0].length - 1);
      const options = optionsText(code, args);
      const receiver = m[0].startsWith(".")
        ? receiverBefore(code, m.index)
        : "";
      if (m[0].startsWith(".") && !m[1]) {
        const last =
          receiver
            .replace(/[?!]+$/, "")
            .split(".")
            .pop() ?? "";
        const looksLikeDate =
          DATE_OPTION.test(options) ||
          /^(?:new\s+)?Date\s*\(/.test(receiver) ||
          DATE_RECEIVER.test(last);
        if (!looksLikeDate) continue;
      }
      if (pinsBangkok(options)) continue;
      add(
        m.index,
        "viewer-zone-date",
        `${receiver}${m[0].trim()}${args.slice(1)}`,
      );
    }

    // The tree is walked only when a raw class shows up, which few files have.
    let copy = null;
    for (const m of code.matchAll(RAW_MOTION)) {
      copy ??= copySpans(ast);
      if (copy.some(([start, end]) => m.index >= start && m.index < end))
        continue;
      add(m.index, "raw-motion", m[1]);
    }
  }

  if (!isTest) {
    // The line a phrase sits on names it: a string or JSX text has no call.
    const lineOf = (index) => {
      const start = code.lastIndexOf("\n", index - 1) + 1;
      const end = code.indexOf("\n", index);
      return code.slice(start, end === -1 ? code.length : end);
    };
    for (const m of code.matchAll(GENERIC_COPY)) {
      add(m.index, "generic-error-copy", lineOf(m.index));
    }
    for (const m of code.matchAll(GENERIC_CONSTANT)) {
      add(m.index, "generic-error-copy", m[0]);
    }
    for (const m of code.matchAll(STATUS_FALLBACK)) {
      const open = code.indexOf("(", m.index);
      add(
        m.index,
        "generic-error-copy",
        `friendlyStatusMessage${balancedFrom(code, open)}`,
      );
    }
    for (const imported of code.matchAll(KIT_ERROR_LINE_IMPORT)) {
      const name = escapeRegExp(imported[1] ?? imported[2]);
      // `:` is a ternary's else branch: `{error == null ? null : <Line />}`.
      const mounted = new RegExp(
        String.raw`(?:&&|\|\||\?|:)\s*\(?\s*<${name}(?![\w$])`,
        "g",
      );
      for (const m of code.matchAll(mounted)) {
        add(m.index, "error-line-mounted", m[0]);
      }
    }
    for (const m of code.matchAll(AXIOS_ENGLISH)) {
      add(m.index, "raw-error-message", lineOf(m.index));
    }
    for (const pattern of RAW_MESSAGE) {
      for (const m of code.matchAll(pattern)) {
        add(m.index, "raw-error-message", m[0]);
      }
    }
  }

  const suppressions = suppressionsIn(source, comments, starts);
  const findings = [];
  for (const finding of raw.sort((a, b) => a.index - b.index)) {
    const line = lineAt(starts, finding.index);
    // One hatch, one finding: a second finding of the rule on the line needs
    // its own reason.
    const hatch = suppressions.find(
      (s) =>
        !s.used && !s.problem && s.covers === line && s.rule === finding.rule,
    );
    if (hatch) {
      hatch.used = true;
      continue;
    }
    findings.push({ ...finding, line, use: USE[finding.rule] });
  }
  return {
    findings,
    suppressed: suppressions.filter((s) => s.used).length,
    badSuppressions: suppressions
      .filter((s) => s.problem || !s.used)
      .map((s) => ({
        line: s.line,
        text: s.text,
        problem: s.problem ?? `covers no ${s.rule} finding on line ${s.covers}`,
      })),
  };
}
