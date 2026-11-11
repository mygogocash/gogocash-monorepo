/**
 * Test-only source guard for the 2-decimal money rule on member notifications
 * (#3106, #5722, #5837). Only `notification-money-2decimal.guard.spec.ts`
 * uses it; nothing at run time imports it.
 *
 * Money amounts reach the copy catalog and email HTML as pre-formatted
 * `vars.amount` strings, and the catalog prints them exactly as sent. So every
 * sender that builds `amount` from a number must cut first
 * (`formatNotificationMoneyAmount(x)` or `cutMoney2(x).toFixed(2)`), or the
 * next event can ship four-decimal copy the way `referral.bonus_credited` once
 * did.
 *
 * The scan reads TypeScript as text. It does not send mail or touch the
 * ledger.
 * - It reads each `amount:` property in code that follows `{` or `,`. One in a
 *   comment, a string, a template's text or a regex is not a property.
 * - The value runs to the next top-level `,`, `;` or closing bracket, across
 *   line breaks, so a value that prettier wraps is read whole (#5837 M-1).
 * - Each branch of a top-level `? :`, `??` or `||` is judged on its own.
 * - A branch is uncut when it is `String(...)`, a template literal or a `+`
 *   with a string on either side (`x + ''`) that holds anything but cut
 *   pieces, or when it calls `.toFixed(`, `.toString(`, `.toLocaleString(`,
 *   `.toPrecision(` or `NumberFormat` outside the exact cut shape. A `+` of
 *   two numbers is a sum, not text.
 *
 * Known limits. The spec also renders the senders that can be called on
 * their own (the withdrawal builder and the referral hooks) with uncut
 * numbers, which catches these for them:
 * - A value formatted into a variable first (`const a = x.toFixed(2);` then
 *   `{ amount: a }`), or passed as shorthand (`{ amount }`), is accepted.
 * - Any other call (`bankTransferPayoutAmount(row)`) is trusted to return a
 *   formatted string.
 * - A quoted key (`'amount': ...`) is not read; prettier removes such quotes.
 * - A file is scanned only when it names a money event and calls
 *   `notifications.dispatch(` or `withdrawalNotificationInput`, or sits under
 *   `notification/`. An `amount:` within 500 characters after
 *   `opsAlerts.dispatch` is skipped (#5837 L-5).
 */

import {
  NOTIFICATION_EVENT_CATALOG,
  NOTIFICATION_EVENT_KEYS,
  type NotificationEventKey,
} from 'src/notification/notification-event.catalog';

/** One unsafe `amount:` assignment found in source. */
export interface NotificationMoneyAmountOffender {
  readonly kind: 'uncut-amount';
  /** 1-based line of the `amount:` property. */
  readonly line: number;
  /** Compact snippet for the failure message. */
  readonly snippet: string;
}

/**
 * Whether a printed amount shows at most 2 decimals: the empty fallback, a
 * plain amount (`12.34`, `20.00`, or `20` with no decimals) or a grouped one
 * (`1,290.00`). `12.3456` and `12.345` are refused.
 *
 * Test-only. No runtime code calls it: the catalog prints whatever the sender
 * sent, so the cut is the sender's job.
 */
export function isCutNotificationMoneyAmount(amount: string): boolean {
  const trimmed = amount.trim();
  if (!trimmed) return true;
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(trimmed)) return true;
  return /^-?\d+(\.\d{1,2})?$/.test(trimmed);
}

/**
 * The same source twice, both the length of the original with every line break
 * kept, so an index means the same place in each.
 */
interface MaskedSource {
  /** Comments blanked; strings, templates and regexes kept. */
  readonly text: string;
  /**
   * Comments blanked, and the contents of strings, template text and regexes
   * blanked too. Their delimiters, and the code inside `${ }`, stay.
   */
  readonly code: string;
}

/** Characters after which a `/` starts a regex rather than a division. */
const BEFORE_REGEX = new Set([
  '(',
  ',',
  '=',
  ':',
  '[',
  '!',
  '&',
  '|',
  '?',
  '{',
  ';',
  '+',
  '-',
  '*',
  '%',
  '~',
  '^',
  // `=>`: `(x) => /re/.test(x)`. `<` stays out, for a closing `</tag>`.
  '>',
]);
const KEYWORDS_BEFORE_REGEX = new Set([
  'return',
  'typeof',
  'case',
  'void',
  'delete',
  'throw',
  'in',
  'of',
  'new',
  'yield',
  'await',
]);

/** The last non-blank character of `code` before `index`, and its word. */
function previousToken(
  code: string,
  index: number,
): { char: string | undefined; word: string } {
  let end = index - 1;
  while (end >= 0 && /\s/.test(code[end]!)) end -= 1;
  let start = end;
  while (start >= 0 && /[\w$]/.test(code[start]!)) start -= 1;
  return {
    char: end >= 0 ? code[end] : undefined,
    word: code.slice(start + 1, end + 1),
  };
}

/** Index just past a regex literal opened at `start`, or -1 if it is not one. */
function regexLiteralEnd(source: string, start: number): number {
  let inClass = false;
  for (let i = start + 1; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '\n') return -1;
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (inClass) {
      if (ch === ']') inClass = false;
      continue;
    }
    if (ch === '[') inClass = true;
    else if (ch === '/') return i + 1;
  }
  return -1;
}

function blank(ch: string): string {
  return ch === '\n' ? '\n' : ' ';
}

function maskSource(source: string): MaskedSource {
  let text = '';
  let code = '';
  let state: 'code' | 'line' | 'block' | 'sq' | 'dq' | 'tmpl' = 'code';
  // One counter per open `${`: the braces opened inside it, so its own `}`
  // is told apart from an object literal's.
  const interpolations: number[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') {
        state = 'line';
        text += '  ';
        code += '  ';
        i += 2;
        continue;
      }
      if (ch === '/' && next === '*') {
        state = 'block';
        text += '  ';
        code += '  ';
        i += 2;
        continue;
      }
      if (ch === '/') {
        const { char, word } = previousToken(code, code.length);
        const end =
          char === undefined ||
          BEFORE_REGEX.has(char) ||
          KEYWORDS_BEFORE_REGEX.has(word)
            ? regexLiteralEnd(source, i)
            : -1;
        if (end > 0) {
          const literal = source.slice(i, end);
          text += literal;
          code += `/${' '.repeat(literal.length - 2)}/`;
          i = end;
          continue;
        }
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        state = ch === "'" ? 'sq' : ch === '"' ? 'dq' : 'tmpl';
      } else if (interpolations.length > 0) {
        const top = interpolations.length - 1;
        if (ch === '{') {
          interpolations[top] = interpolations[top]! + 1;
        } else if (ch === '}') {
          if (interpolations[top] === 0) {
            interpolations.pop();
            state = 'tmpl';
          } else {
            interpolations[top] = interpolations[top]! - 1;
          }
        }
      }
      text += ch;
      code += ch;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (ch === '\n') state = 'code';
      text += blank(ch);
      code += blank(ch);
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') {
        state = 'code';
        text += '  ';
        code += '  ';
        i += 2;
        continue;
      }
      text += blank(ch);
      code += blank(ch);
      i += 1;
      continue;
    }
    // Inside a string or a template's text.
    if (ch === '\\' && next !== undefined) {
      text += ch + next;
      code += blank(ch) + blank(next);
      i += 2;
      continue;
    }
    const closes =
      (state === 'sq' && ch === "'") ||
      (state === 'dq' && ch === '"') ||
      (state === 'tmpl' && ch === '`');
    // A quote string cannot cross a line: end it there so one stray quote
    // cannot hide the rest of the file.
    if (closes || (state !== 'tmpl' && ch === '\n')) {
      state = 'code';
      text += ch;
      code += ch;
      i += 1;
      continue;
    }
    if (state === 'tmpl' && ch === '$' && next === '{') {
      interpolations.push(0);
      state = 'code';
      text += '${';
      code += '${';
      i += 2;
      continue;
    }
    text += ch;
    code += blank(ch);
    i += 1;
  }
  return { text, code };
}

/** A slice of the masked source: the same span of `text` and `code`. */
interface Expr {
  readonly text: string;
  readonly code: string;
}

function slice(expr: Expr, start: number, end?: number): Expr {
  return {
    text: expr.text.slice(start, end),
    code: expr.code.slice(start, end),
  };
}

function trimExpr(expr: Expr): Expr {
  const start = expr.code.length - expr.code.trimStart().length;
  const end = expr.code.trimEnd().length;
  return start >= end ? { text: '', code: '' } : slice(expr, start, end);
}

/** Index of the bracket that closes the one at `open`, or -1. */
function closingBracket(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Drop parentheses that wrap the whole expression. */
function unwrap(expr: Expr): Expr {
  let current = trimExpr(expr);
  while (
    current.code.startsWith('(') &&
    closingBracket(current.code, 0) === current.code.length - 1
  ) {
    current = trimExpr(slice(current, 1, current.code.length - 1));
  }
  return current;
}

/** Visit each character of `code` that sits outside every bracket. */
function forEachTopLevel(
  code: string,
  visit: (index: number) => boolean | void,
): void {
  let depth = 0;
  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (depth === 0 && visit(i) === true) return;
  }
}

/** `test ? consequent : alternate` at the top level, or null. */
function splitTernary(
  expr: Expr,
): { consequent: Expr; alternate: Expr } | null {
  const { code } = expr;
  let question = -1;
  let colon = -1;
  let nested = 0;
  forEachTopLevel(code, (i) => {
    const ch = code[i];
    if (question < 0) {
      // Not `?.` or `??`.
      if (
        ch === '?' &&
        code[i + 1] !== '.' &&
        code[i + 1] !== '?' &&
        code[i - 1] !== '?'
      ) {
        question = i;
      }
      return false;
    }
    if (
      ch === '?' &&
      code[i + 1] !== '.' &&
      code[i + 1] !== '?' &&
      code[i - 1] !== '?'
    ) {
      nested += 1;
    } else if (ch === ':') {
      if (nested === 0) {
        colon = i;
        return true;
      }
      nested -= 1;
    }
    return false;
  });
  if (question < 0 || colon < 0) return null;
  return {
    consequent: slice(expr, question + 1, colon),
    alternate: slice(expr, colon + 1),
  };
}

/** Split at every top-level index `isSeparator` accepts (`width` chars long). */
function splitAt(
  expr: Expr,
  width: number,
  isSeparator: (code: string, index: number) => boolean,
): Expr[] {
  const parts: Expr[] = [];
  let start = 0;
  forEachTopLevel(expr.code, (i) => {
    if (i >= start && isSeparator(expr.code, i)) {
      parts.push(slice(expr, start, i));
      start = i + width;
    }
  });
  parts.push(slice(expr, start));
  return parts;
}

/** `a ?? b` and `a || b`: each side can be the value. */
function splitFallbacks(expr: Expr): Expr[] {
  return splitAt(
    expr,
    2,
    (code, i) =>
      (code[i] === '?' && code[i + 1] === '?' && code[i + 2] !== '=') ||
      (code[i] === '|' && code[i + 1] === '|' && code[i + 2] !== '='),
  );
}

/** A binary `+`: not `++`, not `+=`, and with something on its left. */
function splitConcatenation(expr: Expr): Expr[] {
  return splitAt(expr, 1, (code, i) => {
    if (code[i] !== '+' || code[i + 1] === '+' || code[i + 1] === '=') {
      return false;
    }
    if (code[i - 1] === '+') return false;
    const left = code.slice(0, i).trimEnd();
    return left.length > 0 && /[\w$)\]'"`]$/.test(left);
  });
}

/** The text of a whole-expression string literal, or null. */
function stringLiteral(expr: Expr): string | null {
  const { code, text } = expr;
  const quote = code[0];
  if (quote !== "'" && quote !== '"' && quote !== '`') return null;
  if (code.length < 2 || code[code.length - 1] !== quote) return null;
  const inner = code.slice(1, -1);
  // Another delimiter or an interpolation inside means it is not one literal.
  if (inner.includes(quote) || (quote === '`' && inner.includes('${'))) {
    return null;
  }
  return text.slice(1, -1);
}

/** A whole-expression string or template literal. */
function isTextLiteral(raw: Expr): boolean {
  const { code } = unwrap(raw);
  return /^['"`]/.test(code) && code.endsWith(code[0]!);
}

/** The `${ }` expressions of a whole-expression template literal, or null. */
function templateInterpolations(expr: Expr): Expr[] | null {
  const { code } = expr;
  if (!code.startsWith('`') || !code.endsWith('`') || code.length < 2) {
    return null;
  }
  const parts: Expr[] = [];
  let i = 1;
  while (i < code.length - 1) {
    if (code[i] === '`') return null;
    if (code[i] === '$' && code[i + 1] === '{') {
      const close = closingBracket(code, i + 1);
      if (close < 0) return null;
      parts.push(slice(expr, i + 2, close));
      i = close + 1;
      continue;
    }
    i += 1;
  }
  return parts;
}

const SHARED_HELPER_CALL = /^formatNotificationMoneyAmount\s*\(/;
const CUT_MONEY2_CALL = /^(?:[\w$]+\.)?cutMoney2\s*\(/;
const PAD_TO_2 = /^\s*\.toFixed\s*\(\s*2\s*\)$/;

/** `formatNotificationMoneyAmount(...)` or `cutMoney2(...).toFixed(2)`, whole. */
function isExactCut(expr: Expr): boolean {
  const { code } = expr;
  const helper = SHARED_HELPER_CALL.exec(code);
  if (helper) {
    return closingBracket(code, helper[0].length - 1) === code.length - 1;
  }
  const cut = CUT_MONEY2_CALL.exec(code);
  if (!cut) return false;
  const close = closingBracket(code, cut[0].length - 1);
  return close > 0 && PAD_TO_2.test(code.slice(close + 1));
}

/** Number-to-text calls that round or print every digit. */
const UNCUT_FORMATTER =
  /\.\s*(?:toFixed|toString|toLocaleString|toPrecision)\s*\(|\bNumberFormat\b/;

/** A piece of a concatenation or template: a cut call or digit-free text. */
function isCutPiece(raw: Expr): boolean {
  const expr = unwrap(raw);
  const literal = stringLiteral(expr);
  if (literal !== null) {
    return !/\d/.test(literal) || isCutNotificationMoneyAmount(literal);
  }
  const interpolations = templateInterpolations(expr);
  if (interpolations) return interpolations.every(isCutPiece);
  return isExactCut(expr);
}

function isCutValue(raw: Expr): boolean {
  const expr = unwrap(raw);
  // Shorthand or an empty value: nothing to judge here (a known limit).
  if (!expr.code) return true;
  const ternary = splitTernary(expr);
  if (ternary) {
    return isCutValue(ternary.consequent) && isCutValue(ternary.alternate);
  }
  const fallbacks = splitFallbacks(expr);
  if (fallbacks.length > 1) return fallbacks.every(isCutValue);
  const literal = stringLiteral(expr);
  if (literal !== null) return isCutNotificationMoneyAmount(literal);
  if (isExactCut(expr)) return true;
  const pieces = splitConcatenation(expr);
  if (pieces.length > 1 && pieces.some((piece) => isTextLiteral(piece))) {
    return pieces.every(isCutPiece);
  }
  const interpolations = templateInterpolations(expr);
  if (interpolations) return interpolations.every(isCutPiece);
  if (/^String\s*\(/.test(expr.code)) return false;
  if (UNCUT_FORMATTER.test(expr.code)) return false;
  // An identifier, a property or another call: trusted (a known limit).
  return true;
}

/** The value after `amount:`, up to the next top-level `,`, `;` or closer. */
function readAmountValue(masked: MaskedSource, valueStart: number): Expr {
  const { code } = masked;
  let depth = 0;
  let i = valueStart;
  for (; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) break;
      depth -= 1;
    } else if (depth === 0 && (ch === ',' || ch === ';')) break;
  }
  return trimExpr({
    text: masked.text.slice(valueStart, i),
    code: code.slice(valueStart, i),
  });
}

function lineOf(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i += 1) {
    if (source[i] === '\n') line += 1;
  }
  return line;
}

/**
 * Ops-alert vars also carry an `amount`, but they are not the member
 * notification catalog. Skip an amount that sits closer to
 * `opsAlerts.dispatch` than to a member-notification sender.
 */
function isInsideOpsAlertDispatch(code: string, index: number): boolean {
  const before = code.slice(Math.max(0, index - 500), index);
  const opsIdx = before.lastIndexOf('opsAlerts.dispatch');
  if (opsIdx < 0) return false;
  const memberIdx = Math.max(
    before.lastIndexOf('notifications.dispatch'),
    before.lastIndexOf('withdrawalNotificationInput'),
  );
  return opsIdx > memberIdx;
}

/**
 * Scan one TypeScript source (fixture or production) for `amount` properties
 * that turn a number into text without `cutMoney2` or the shared helper.
 */
export function scanNotificationMoneyAmountSource(
  source: string,
): NotificationMoneyAmountOffender[] {
  const masked = maskSource(source);
  const offenders: NotificationMoneyAmountOffender[] = [];
  const re = /\bamount\s*:/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(masked.code)) !== null) {
    // A property follows `{` or `,`; `ok ? amount : other` is not one.
    const { char } = previousToken(masked.code, match.index);
    if (char !== '{' && char !== ',') continue;
    if (isInsideOpsAlertDispatch(masked.code, match.index)) continue;
    const value = readAmountValue(masked, match.index + match[0].length);
    if (isCutValue(value)) continue;
    offenders.push({
      kind: 'uncut-amount',
      line: lineOf(source, match.index),
      snippet: `amount: ${value.text}`.replace(/\s+/g, ' ').slice(0, 120),
    });
  }
  return offenders;
}

/**
 * Whether this production file is on the member-notification money path.
 *
 * Ops-alert senders also build an `amount` string, but they are not the
 * catalog/email layer this guard covers. Member notices go through
 * `notifications.dispatch`, `withdrawalNotificationInput`, or the reward
 * notify hooks under `notification/`.
 */
export function isMemberNotificationMoneySender(
  file: string,
  text: string,
): boolean {
  const normalized = file.replace(/\\/g, '/');
  if (normalized.startsWith('ops-alert/')) return false;
  if (normalized.startsWith('notification/')) return true;
  return (
    text.includes('withdrawalNotificationInput') ||
    /\bnotifications\s*\.\s*dispatch\s*\(/.test(text)
  );
}

/**
 * `amount:` properties the scan flags in a sender file that are not member
 * notification copy, matched by file and snippet (not line, so edits around
 * them do not break the spec). Each must still match a real offender, so the
 * list cannot go stale.
 *
 * `withdraw/withdraw.service.ts` sends its member notices only through
 * `withdrawalNotificationInput(...)`, which `withdraw/withdraw-notification.ts`
 * builds and the scan covers. Its two `.toString()` amounts are the bigint
 * wei values of the on-chain withdrawal signature (the effect hash and the
 * EIP-712 message), which must print every digit.
 */
export const NOTIFICATION_MONEY_AMOUNT_NOT_COPY: ReadonlyArray<{
  readonly file: string;
  readonly snippet: string;
}> = [
  {
    file: 'withdraw/withdraw.service.ts',
    snippet: 'amount: requestedAmount.toString()',
  },
  {
    file: 'withdraw/withdraw.service.ts',
    snippet: 'amount: amount.toString()',
  },
];

/**
 * Money-bearing catalog events: copy embeds `vars.amount` through the shared
 * `money()` helper. Derived from the catalog so this file never lists event
 * key string literals (those would look like senders to the #5723 wiring
 * scan). Points-only and security events stay out.
 *
 * `referral.bonus_credited` is category `rewards` but prints cash via amount;
 * every `money` category event does too.
 */
export const NOTIFICATION_MONEY_AMOUNT_EVENTS: readonly NotificationEventKey[] =
  NOTIFICATION_EVENT_KEYS.filter(
    (key) =>
      NOTIFICATION_EVENT_CATALOG[key].category === 'money' ||
      key.endsWith('.bonus_credited'),
  );
