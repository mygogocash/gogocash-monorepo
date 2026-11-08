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
 * outside a `memberLogRef(...)` call: `<x>._id` (a row id other than a
 * member's is listed in NOT_A_MEMBER), `userId`, `userIdHex`, `closedId`,
 * `memberId` or `.member_id` / `.user_id`. `point/tasksService.ts` and
 * `withdraw/withdraw.service.ts` still log whole ids; they join this list
 * with the founder-locked change that masks them.
 *
 * One known exception, left as it is on purpose: `secondaryLoginLogLine`
 * (firebase-secondary-login.ts) prints the whole id on an allowed staging
 * Firebase sign-in. It is the line the founder reads before unsetting
 * `FIREBASE_SECONDARY_PROJECT_ID` (decision R41), and goes with that
 * variable; masking it is a separate call.
 */
const API_SRC = resolve(__dirname, '..');
const SWEPT_FILES = ['auth/auth.service.ts', 'tasks/tasks.service.ts'];

const LOG_CALL =
  /\b(?:this\.logger|logger|Logger|console)\s*\.\s*(?:log|warn|error|debug|verbose|info|fatal)\s*\(/g;

/** Owners of an `_id` that is not a member's id. */
const NOT_A_MEMBER = new Set(['conversion']);

const OWNED_ID = /\b([A-Za-z_$][\w$]*)\s*\??\.\s*_id\b/g;
const MEMBER_ID_NAME = /\b(?:userId|userIdHex|closedId|memberId)\b/;
const MEMBER_ID_FIELD = /\??\.\s*(?:member_id|user_id)\b/;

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

function lineOf(source: string, offset: number): number {
  return source.slice(0, offset).split('\n').length;
}

function offenders(file: string, source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(LOG_CALL)) {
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
