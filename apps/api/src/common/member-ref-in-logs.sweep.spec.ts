import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { memberLogRef } from './member-log-ref';

/**
 * P-L3 (#5862): a log line names a member by `memberLogRef` (the last 6
 * characters of the id), never by the whole id. Logs leave the API (Railway,
 * the PostHog log export) and outlive the account they name.
 *
 * The sweep reads the files below for a logger or console call whose code
 * (string and template text blanked) or `${...}` expressions use a member id
 * outside a `memberLogRef(...)` call: `<x>._id` or `<x>.id` (a row id other
 * than a member's is listed in NOT_A_MEMBER); a name such as `userId`,
 * `memberId`, `closedId`, `keptId`, `mergedId` or `<anything>UserId` /
 * `<anything>MemberId`, each also with `Hex`, `Str` or `String` after it;
 * or a field `.member_id`, `.user_id`, `.userId`, `.memberId` or `.sub` (a
 * session's member). Review round 1 (R1-L5) widened it from `._id` and four
 * exact names, after `${String(user.id)}` passed it, and from `this.logger`
 * to any `<name>Logger`. `point/tasksService.ts` and
 * `withdraw/withdraw.service.ts` still log whole ids; they join this list
 * with the founder-locked change that masks them. `user/user.service.ts`
 * is not swept either: 59 calls there log whole ids, most of them the
 * erasure job's `deletionLogger` lines. The lines #5862 added to it use
 * `memberLogRef` and are pinned in `user/user-account-deletion.spec.ts`.
 *
 * One known exception, left as it is on purpose: `secondaryLoginLogLine`
 * (firebase-secondary-login.ts) prints the whole id on an allowed staging
 * Firebase sign-in. It is the line the founder reads before unsetting
 * `FIREBASE_SECONDARY_PROJECT_ID` (decision R41), and goes with that
 * variable; masking it is a separate call.
 */
const API_SRC = resolve(__dirname, '..');
const SWEPT_FILES = [
  'auth/auth.service.ts',
  'tasks/tasks.service.ts',
  // Review round 1: the files this PR touched that pass the sweep whole.
  'notification/notification.service.ts',
  'pdpa/pdpa-export.service.ts',
];

/** `this.logger`, any other `<name>Logger` (`this.deletionLogger`), or console. */
const LOG_CALL =
  /\b(?:this\.logger|logger|Logger|(?:this\.)?[A-Za-z_$][\w$]*Logger|console)\s*\.\s*(?:log|warn|error|debug|verbose|info|fatal)\s*\(/g;

/** Owners of an `_id` that is not a member's id. */
const NOT_A_MEMBER = new Set(['conversion']);

const OWNED_ID = /\b([A-Za-z_$][\w$]*)\s*\??\.\s*(?:_id|id)\b/g;
const MEMBER_ID_NAME =
  /\b(?:(?:user|member|closed|kept|merged)Id|[A-Za-z_$][\w$]*(?:User|Member)Id)(?:Hex|Str|String)?\b/;
const MEMBER_ID_FIELD = /\??\.\s*(?:member_id|user_id|userId|memberId|sub)\b/;

/**
 * One call, from its `(` to the matching `)`: the code with string and
 * template text blanked, and the `${...}` expressions of its templates.
 * Comments are skipped, so a quote inside one cannot open a string.
 */
function readCall(
  source: string,
  open: number,
): { code: string; expressions: string[] } {
  let code = '';
  const expressions: string[] = [];
  // '`' a template's text, '${' an expression inside one, '{' a brace in it.
  const stack: Array<'`' | '${' | '{'> = [];
  let expressionStart = -1;
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    const c = source[i];
    const top = stack[stack.length - 1];
    if (top === '`') {
      if (c === '\\') {
        i += 1;
      } else if (c === '`') {
        stack.pop();
        if (stack.length === 0) code += '`';
      } else if (c === '$' && source[i + 1] === '{') {
        stack.push('${');
        expressionStart = i + 2;
        i += 1;
      }
      continue;
    }
    const inExpression = top === '${' || top === '{';
    if (c === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i);
      i = end === -1 ? source.length : end;
      continue;
    }
    if (c === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 1;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < source.length && source[j] !== c) {
        if (source[j] === '\\') j += 1;
        j += 1;
      }
      if (!inExpression) code += `${c}${c}`;
      i = j;
      continue;
    }
    if (c === '`') {
      stack.push('`');
      if (!inExpression) code += '`';
      continue;
    }
    if (inExpression) {
      // Read whole from the source when it closes; not added to `code`.
      if (c === '{') stack.push('{');
      if (c === '}' && stack.pop() === '${') {
        expressions.push(source.slice(expressionStart, i));
      }
      continue;
    }
    code += c;
    if (c === '(') depth += 1;
    if (c === ')') {
      depth -= 1;
      if (depth === 0) return { code, expressions };
    }
  }
  throw new Error(`unclosed call at offset ${open}`);
}

/** Calls whose arguments may hold a member id: the mask, and the exception. */
const ALLOWED_CALL = /\b(?:memberLogRef|secondaryLoginLogLine)\s*\(/;

/** Removes every allowed call, arguments included. */
function withoutMemberRefs(text: string): string {
  let out = text;
  for (;;) {
    const start = out.search(ALLOWED_CALL);
    if (start === -1) return out;
    let depth = 0;
    let end = out.indexOf('(', start);
    for (; end < out.length; end += 1) {
      if (out[end] === '(') depth += 1;
      if (out[end] === ')') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    out = `${out.slice(0, start)}${out.slice(end + 1)}`;
  }
}

/** The member ids a piece of code still uses whole. */
function wholeMemberIds(text: string): string[] {
  const bare = withoutMemberRefs(text);
  const found: string[] = [];
  for (const match of bare.matchAll(OWNED_ID)) {
    if (!NOT_A_MEMBER.has(match[1])) found.push(match[0]);
  }
  const named = MEMBER_ID_NAME.exec(bare);
  if (named) found.push(named[0]);
  const field = MEMBER_ID_FIELD.exec(bare);
  if (field) found.push(field[0]);
  return found;
}

/**
 * What `pos` sits in, read along its own line from the line start: `quote`
 * inside a quoted string, `comment` after a `//` or inside a `/*` that opened
 * on the line and is still open, else `code`. Quotes are read per line, so a
 * quote on an earlier line never shifts a later one.
 */
function lineContextAt(
  source: string,
  pos: number,
): 'code' | 'quote' | 'comment' {
  const lineStart = source.lastIndexOf('\n', pos - 1) + 1;
  let quote: string | null = null;
  for (let i = lineStart; i < pos; i += 1) {
    const c = source[i];
    if (quote) {
      if (c === '\\') i += 1;
      else if (c === quote) quote = null;
    } else if (c === "'" || c === '"' || c === '`') {
      quote = c;
    } else if (c === '/' && source[i + 1] === '/') {
      return 'comment';
    } else if (c === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      if (close === -1 || close + 2 > pos) return 'comment';
      i = close + 1;
    }
  }
  return quote ? 'quote' : 'code';
}

/**
 * Whether `offset` sits in a comment: after a `//` on its line that is not
 * inside a quote, or inside an unclosed block comment. A commented-out call
 * logs nothing (`// console.log('payload', data.id);` in auth.service.ts).
 * A `/*` inside a quote or after `//` opens nothing (a `'src/**'` glob), the
 * same way a `//` inside a quote does not (#5862 review round 2, R2-L4).
 */
function inComment(source: string, offset: number): boolean {
  if (lineContextAt(source, offset) === 'comment') return true;
  for (
    let open = source.lastIndexOf('/*', offset - 1);
    open !== -1;
    open = open > 0 ? source.lastIndexOf('/*', open - 1) : -1
  ) {
    if (lineContextAt(source, open) !== 'code') continue;
    const close = source.indexOf('*/', open + 2);
    return close === -1 || close + 2 > offset;
  }
  return false;
}

function lineOf(source: string, offset: number): number {
  return source.slice(0, offset).split('\n').length;
}

function offenders(file: string, source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(LOG_CALL)) {
    if (inComment(source, match.index ?? 0)) continue;
    const open = (match.index ?? 0) + match[0].length - 1;
    const { code, expressions } = readCall(source, open);
    const ids = [code, ...expressions].flatMap(wholeMemberIds);
    if (ids.length > 0) {
      found.push(`${file}:${lineOf(source, open)} ${ids.join(', ')}`);
    }
  }
  return found;
}

describe('memberLogRef', () => {
  it('gives the last 6 characters of an ObjectId, a hex string or a number, and an empty string for nothing', () => {
    expect(memberLogRef('507f191e810c19729de860ea')).toBe('e860ea');
    expect(memberLogRef({ toString: () => '507f191e810c19729de860ea' })).toBe(
      'e860ea',
    );
    expect(memberLogRef(12345678)).toBe('345678');
    expect(memberLogRef(null)).toBe('');
    expect(memberLogRef(undefined)).toBe('');
  });
});

describe('member ids in log lines (P-L3, #5862)', () => {
  it.each(SWEPT_FILES)('%s logs no whole member id', (file) => {
    const source = readFileSync(resolve(API_SRC, file), 'utf8');
    // The sweep must find the file's log calls, or it proves nothing.
    expect(source.match(LOG_CALL)?.length ?? 0).toBeGreaterThan(0);
    expect(offenders(file, source)).toEqual([]);
  });

  it.each([
    ['this.logger.warn(`refused for user=${userExist._id.toString()}`);', 1],
    ['this.logger.warn(`moved from ${a._id} to ${String(holder._id)}`);', 1],
    ['this.logger.error(`refused for user=${closedId}: x`);', 1],
    ['this.logger.warn(`refused for user=${userId}: ${reason}`);', 1],
    ['this.logger.warn(\n  `skipped for user ${userIdHex}`,\n);', 1],
    ['this.logger.warn({ event: "held", member: result.member_id });', 1],
    ['console.warn("lookup", String(user._id));', 1],
    // Review round 1 (R1-L5): spellings the first sweep missed.
    ['this.logger.warn(`refused for user=${String(user.id)}`);', 1],
    ['this.logger.warn(`refused for user=${user?.id}`);', 1],
    ['this.logger.warn(`session of ${req.user.sub} refused`);', 1],
    ['this.logger.warn(`session of ${payload?.sub}`);', 1],
    ['this.logger.warn({ member: request.userId });', 1],
    ['this.logger.warn(`kept ${keptUserId}`);', 1],
    ['this.logger.warn(`kept ${keptId} and ${mergedId}`);', 1],
    ['this.logger.warn(`for ${userIdStr}`);', 1],
    ['this.logger.warn(`for ${targetMemberIdHex}`);', 1],
    ['this.deletionLogger.error(`purge failed for user ${userIdHex}`);', 1],
    [
      'this.deletionLogger.log(`purged for userRef=${memberLogRef(userIdHex)}`);',
      0,
    ],
    ['this.logger.warn(`ok for userRef=${memberLogRef(user.id)}`);', 0],
    ['this.logger.warn(`ok for userRef=${memberLogRef(req.user.sub)}`);', 0],
    ['this.logger.warn(`${idempotencyKey} ${user.id_line ? 1 : 0}`);', 0],
    ['this.logger.warn(`${text.substring(0, 4)} ${userIdentityRows}`);', 0],
    ["// console.log('payload', data.id);", 0],
    ['/* this.logger.warn(`${user.id}`); */', 0],
    ["const url = 'https://x'; this.logger.warn(`${user.id}`);", 1],
    ['foo(); // this.logger.warn(`${user.id}`);', 0],
    // Review round 2 (R2-L4): a `/*` inside a quote or after `//` opens no
    // block comment, so the log calls after it are still read.
    ["const glob = 'src/**'; this.logger.warn(`${user.id}`);", 1],
    ['const glob = "src/**";\nthis.logger.warn(`${user.id}`);', 1],
    ['// every file under src/**\nthis.logger.warn(`${user.id}`);', 1],
    ["/* it's src/** */ this.logger.warn(`${user.id}`);", 1],
    ["/* it's\n this.logger.warn(`${user.id}`); */", 0],
    ["/* don't */ const g = 'src/**'; this.logger.warn(`${user.id}`);", 1],
    ['/** doc */\nthis.logger.warn(`${user.id}`);', 1],
    ['this.logger.warn(`ok for userRef=${memberLogRef(userExist._id)}`);', 0],
    ['this.logger.warn({ member: memberLogRef(result.member_id) });', 0],
    ['this.logger.warn({ conversion: String(conversion._id) });', 0],
    ['this.logger.warn(secondaryLoginLogLine({ userId: userExist._id }));', 0],
    ['this.logger.warn(`text with user._id in it (#1)`);', 0],
    ["this.logger.warn('userId is missing (#2)');", 0],
  ])('reads %j as %d offending call(s)', (snippet, expected) => {
    expect(offenders('snippet.ts', snippet)).toHaveLength(expected);
  });
});
