/**
 * Catalog-level guard for the 2-decimal money rule on member notifications
 * (#3106, #5722 / #5732).
 *
 * Money amounts reach the copy catalog and email HTML as pre-formatted
 * `vars.amount` strings. The catalog must never re-round them. That means every
 * sender that builds `amount` from a number must cut first
 * (`cutMoney2(x).toFixed(2)` / `formatNotificationMoneyAmount`), or the next
 * event can ship four-decimal copy the way `referral.bonus_credited` once did.
 *
 * This module is pure: fixtures and production source are scanned as text. It
 * does not send mail and does not touch the ledger.
 */

import {
  NOTIFICATION_EVENT_CATALOG,
  NOTIFICATION_EVENT_KEYS,
  type NotificationEventKey,
} from './notification-event.catalog';

/** One unsafe `amount:` assignment found in source. */
export interface NotificationMoneyAmountOffender {
  readonly kind: 'uncut-amount';
  /** 1-based line of the `amount:` property when recoverable, else 0. */
  readonly line: number;
  /** Compact snippet for the failure message. */
  readonly snippet: string;
}

/**
 * Expressions that already cut (or the shared notification helper that cuts).
 * `toFixed(2)` alone rounds and is not enough.
 */
const CUT_AMOUNT_VALUE =
  /^(?:formatNotificationMoneyAmount|noticeAmount)\s*\(|^(?:[\w$]+\.)?cutMoney2\s*\(/;

/**
 * Strip // and /* comments so a quoted example in a comment cannot hide (or
 * invent) an offender. Strings keep their contents; a `//` inside a string is
 * left alone.
 */
function maskComments(source: string): string {
  let out = '';
  let i = 0;
  let state: 'code' | 'line' | 'block' | 'sq' | 'dq' | 'tmpl' = 'code';
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') {
        out += '  ';
        i += 2;
        state = 'line';
        continue;
      }
      if (ch === '/' && next === '*') {
        out += '  ';
        i += 2;
        state = 'block';
        continue;
      }
      if (ch === "'") {
        state = 'sq';
        out += ch;
        i += 1;
        continue;
      }
      if (ch === '"') {
        state = 'dq';
        out += ch;
        i += 1;
        continue;
      }
      if (ch === '`') {
        state = 'tmpl';
        out += ch;
        i += 1;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (ch === '\n') {
        state = 'code';
        out += ch;
      } else {
        out += ' ';
      }
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') {
        out += '  ';
        i += 2;
        state = 'code';
        continue;
      }
      out += ch === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    // string / template: copy through, honour escapes and closer
    out += ch;
    if (ch === '\\' && i + 1 < source.length) {
      out += source[i + 1];
      i += 2;
      continue;
    }
    if (
      (state === 'sq' && ch === "'") ||
      (state === 'dq' && ch === '"') ||
      (state === 'tmpl' && ch === '`')
    ) {
      state = 'code';
    }
    i += 1;
  }
  return out;
}

function lineOf(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i += 1) {
    if (source[i] === '\n') line += 1;
  }
  return line;
}

/**
 * Pull the value expression after `amount:` up to the next top-level comma or
 * closing brace. Good enough for the object-literal shapes notification
 * senders use; nested braces inside a call are tracked.
 */
function readAmountValue(
  source: string,
  valueStart: number,
): { value: string; end: number } {
  let i = valueStart;
  while (i < source.length && /\s/.test(source[i]!)) i += 1;
  const start = i;
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let state: 'code' | 'sq' | 'dq' | 'tmpl' = 'code';
  while (i < source.length) {
    const ch = source[i]!;
    if (state === 'code') {
      if (ch === "'") {
        state = 'sq';
        i += 1;
        continue;
      }
      if (ch === '"') {
        state = 'dq';
        i += 1;
        continue;
      }
      if (ch === '`') {
        state = 'tmpl';
        i += 1;
        continue;
      }
      if (ch === '(') depthParen += 1;
      else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
      else if (ch === '{') depthBrace += 1;
      else if (ch === '}') {
        if (depthBrace === 0 && depthParen === 0 && depthBracket === 0) break;
        depthBrace = Math.max(0, depthBrace - 1);
      } else if (ch === '[') depthBracket += 1;
      else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
      else if (
        (ch === ',' || ch === '\n') &&
        depthParen === 0 &&
        depthBrace === 0 &&
        depthBracket === 0
      ) {
        break;
      }
      i += 1;
      continue;
    }
    if (ch === '\\' && i + 1 < source.length) {
      i += 2;
      continue;
    }
    if (
      (state === 'sq' && ch === "'") ||
      (state === 'dq' && ch === '"') ||
      (state === 'tmpl' && ch === '`')
    ) {
      state = 'code';
    }
    i += 1;
  }
  return {
    value: source.slice(start, i).trim().replace(/,$/, '').trim(),
    end: i,
  };
}

function isSafeAmountValue(value: string): boolean {
  if (!value) return true;
  const compact = value.replace(/\s+/g, ' ').trim();
  // Already a cut/padded literal, or empty fallback.
  if (
    compact === "''" ||
    compact === '""' ||
    compact === '``' ||
    /^(['"`])\s*\1$/.test(compact)
  ) {
    return true;
  }
  const stringLiteral = compact.match(/^(['"`])([\s\S]*)\1$/);
  if (stringLiteral) {
    const inner = (stringLiteral[2] ?? '').trim();
    if (!inner) return true;
    if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(inner)) return true;
    return /^-?\d+(\.\d{1,2})?$/.test(inner);
  }
  // Shared helper or cutMoney2(...).toFixed(2), including inside a ternary.
  if (CUT_AMOUNT_VALUE.test(compact)) return true;
  if (
    /cutMoney2\s*\(/.test(compact) &&
    /\.toFixed\s*\(\s*2\s*\)/.test(compact)
  ) {
    return true;
  }
  // Unsafe top-level number→string shapes (nested String(id) inside another
  // call is fine; String(amount) as the whole value is not).
  if (/^String\s*\(/.test(compact)) return false;
  if (compact.startsWith('`')) return false;
  if (
    /\.toFixed\s*\(/.test(compact) &&
    !/cutMoney2\s*\(/.test(compact) &&
    !/formatNotificationMoneyAmount\s*\(/.test(compact) &&
    !/noticeAmount\s*\(/.test(compact)
  ) {
    return false;
  }
  // Bare identifier / property / helper that already returns a string: could be
  // pre-formatted. The render-side check catches an uncut value if one reaches
  // copy.
  return true;
}

/**
 * Scan one TypeScript source (fixture or production) for amount properties
 * that look like a number-to-string conversion without cutMoney2 or the shared
 * notification helper.
 */
/**
 * Ops-alert vars also carry an `amount`, but they are not the member
 * notification catalog. Skip an amount that sits closer to
 * `opsAlerts.dispatch` than to a member-notification sender.
 */
function isInsideOpsAlertDispatch(source: string, index: number): boolean {
  const before = source.slice(Math.max(0, index - 500), index);
  const opsIdx = before.lastIndexOf('opsAlerts.dispatch');
  if (opsIdx < 0) return false;
  const memberIdx = Math.max(
    before.lastIndexOf('notifications.dispatch'),
    before.lastIndexOf('withdrawalNotificationInput'),
  );
  return opsIdx > memberIdx;
}

export function scanNotificationMoneyAmountSource(
  source: string,
): NotificationMoneyAmountOffender[] {
  const masked = maskComments(source);
  const offenders: NotificationMoneyAmountOffender[] = [];
  const re = /\bamount\s*:/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(masked)) !== null) {
    if (isInsideOpsAlertDispatch(masked, match.index)) continue;
    const valueStart = match.index + match[0].length;
    const { value } = readAmountValue(masked, valueStart);
    if (isSafeAmountValue(value)) continue;
    const snippet = `amount: ${value}`.replace(/\s+/g, ' ').slice(0, 120);
    offenders.push({
      kind: 'uncut-amount',
      line: lineOf(source, match.index),
      snippet,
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
 * notify hooks in this folder.
 */
export function isMemberNotificationMoneySender(
  file: string,
  text: string,
): boolean {
  const normalized = file.replace(/\\/g, '/');
  if (normalized.includes('notification-money-2decimal.guard.ts')) {
    return false;
  }
  if (normalized.startsWith('ops-alert/')) return false;
  if (normalized.startsWith('notification/')) return true;
  return (
    text.includes('withdrawalNotificationInput') ||
    /\bnotifications\s*\.\s*dispatch\s*\(/.test(text)
  );
}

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

/**
 * Paths the lane must not edit. Offenders here are reported as known gaps
 * instead of failing the live scan red until a separate, authorized change.
 */
export const NOTIFICATION_MONEY_AMOUNT_KNOWN_GAP_PATHS = [
  'withdraw/',
  'point/referral',
  'point/referral-bonus',
] as const;

export function isNotificationMoneyAmountKnownGap(file: string): boolean {
  return NOTIFICATION_MONEY_AMOUNT_KNOWN_GAP_PATHS.some((prefix) =>
    file.replace(/\\/g, '/').includes(prefix),
  );
}
