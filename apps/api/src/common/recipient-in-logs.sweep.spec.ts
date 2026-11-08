import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

/**
 * No log line names an email recipient (#5722 slice 1.3). The closed-beta
 * invite failure log printed the tester's address, and a failed OTP write
 * printed the member's; logs leave the API (Railway, Sentry) and outlive the
 * account they name.
 *
 * This sweep reads every API source file for a logger or console call that
 * prints a value named like an address: `${email}`, `${data.email}`,
 * `${opts.to}`, `${recipient}`, or the same passed as its own argument. A
 * value that goes through a function first (`${maskEmail(email)}`,
 * `${emailFailureKind(error)}`) is not flagged, and neither is a count
 * (`${recipients.length}`). Spec files are out of scope. The runtime checks
 * are in `email.service.spec.ts` ("no recipient in any log line").
 */
const API_SRC = resolve(__dirname, '..');
const SELF = basename(__filename);

const LOG_CALL =
  /\b(?:this\.logger|logger|Logger|console)\s*\.\s*(?:log|warn|error|debug|verbose|info|fatal)\s*\(/g;

/** `a`, `a.b`, `a?.b.c`: a plain value, not a call or an expression. */
const PLAIN_VALUE = /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*$/;

/**
 * A plain value that names an address: its last segment ends in `email` or
 * `recipient` (`newEmail`, `opts.recipients`; a `recipientCount` or an
 * `emailId` does not), or it is `to` or one object's `to` (`opts.to`; a
 * status move such as `plan.status.to` is not).
 */
function namesAnAddress(value: string): boolean {
  const segments = value.replace(/\?/g, '').split('.');
  const last = segments[segments.length - 1] ?? '';
  return (
    /(?:email|recipient)s?$/i.test(last) ||
    (last === 'to' && segments.length <= 2)
  );
}

/**
 * One call, from its `(` to the matching `)`: the code with string and
 * template text blanked out, and the `${…}` expressions of its templates.
 * Comments are skipped so an apostrophe in one cannot open a string.
 */
function readCall(
  source: string,
  open: number,
): { code: string; expressions: string[] } {
  let code = '';
  const expressions: string[] = [];
  const stack: Array<'`' | '{' | '${'> = [];
  let expressionStart = -1;
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    const c = source[i];
    const top = stack[stack.length - 1];
    if (top === '`') {
      if (c === '\\') i += 1;
      else if (c === '`') stack.pop();
      else if (c === '$' && source[i + 1] === '{') {
        stack.push('${');
        expressionStart = i + 2;
        i += 1;
      }
      continue;
    }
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
      i += 1;
      while (i < source.length && source[i] !== c) {
        if (source[i] === '\\') i += 1;
        i += 1;
      }
      code += 'S';
      continue;
    }
    if (c === '`') {
      stack.push('`');
      code += 'T';
      continue;
    }
    if (c === '{') {
      stack.push('{');
    } else if (c === '}') {
      if (stack.pop() === '${' && stack.length > 0) {
        expressions.push(source.slice(expressionStart, i).trim());
        continue;
      }
    }
    // Code inside a template's `${…}` is read as an expression, not as code.
    if (!stack.includes('`')) code += c;
    if (c === '(') depth += 1;
    if (c === ')') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  return { code, expressions };
}

/** The address-like values one log call prints, empty when it prints none. */
function addressesLogged(callSource: string): string[] {
  const found: string[] = [];
  const { code, expressions } = readCall(callSource, callSource.indexOf('('));
  for (const expression of expressions) {
    if (PLAIN_VALUE.test(expression) && namesAnAddress(expression)) {
      found.push(expression);
    }
  }
  const BARE_ARGUMENT =
    /[(,]\s*([A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*)\s*(?=[,)])/g;
  for (const match of code.matchAll(BARE_ARGUMENT)) {
    if (namesAnAddress(match[1])) found.push(match[1]);
  }
  return found;
}

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      out.push(...listSourceFiles(fullPath));
      continue;
    }
    if (!entry.endsWith('.ts')) continue;
    if (/\.(spec|test)\.ts$/.test(entry) || entry === SELF) continue;
    out.push(fullPath);
  }
  return out;
}

describe('recipient-in-logs sweep pattern', () => {
  it.each([
    [
      'the beta invite failure',
      '`closed-beta invite failed for ${email}: ${message}`',
    ],
    ['a field read', '`Failed to upsert OTP for ${data.email}:`, error'],
    ['an optional read', '`sent to ${user?.email}`'],
    ['the to field', '`send to ${opts.to} failed`'],
    ['a bare argument', "'invite failed', recipient"],
    ['a bare field argument', "'invite failed', args.email, error.name"],
  ])('given %s > then the address is seen', (_label, args) => {
    expect(addressesLogged(`this.logger.error(${args})`)).not.toEqual([]);
  });

  it.each([
    ['a failure kind', '`invite failed (${emailFailureKind(error)})`'],
    ['a masked address', '`code sent to ${maskEmail(email)}`'],
    ['a count', '`sent to ${recipients.length} addresses`'],
    ['a count by name', '`queued ${recipientCount} recipients`'],
    ['a status move', '`moved ${plan.status.to}`'],
    ['prose that says email', "'could not email the member (no address)'"],
    [
      'an env name in prose',
      '`OPS_ALERT_EMAIL is not a usable address; skipping ${input.event}.`',
    ],
    ['an expression', "`kept=${change.to || 'blank'}`"],
    [
      'a comment with an apostrophe',
      "\n  // don't print the email here\n  `failed for ${input.event}`\n",
    ],
  ])('given %s > then nothing is flagged', (_label, args) => {
    expect(addressesLogged(`this.logger.error(${args})`)).toEqual([]);
  });

  it('given console.error > then it is read like the Nest logger', () => {
    expect(
      addressesLogged('console.error(`Failed for ${data.email}:`, error)'),
    ).toEqual(['data.email']);
  });
});

describe('recipient-in-logs sweep (API source)', () => {
  it('API source > given any production file > then no log call prints an address', () => {
    const offenders: string[] = [];
    for (const filePath of listSourceFiles(API_SRC)) {
      const source = readFileSync(filePath, 'utf8');
      for (const match of source.matchAll(LOG_CALL)) {
        const start = match.index ?? 0;
        const found = addressesLogged(source.slice(start, start + 4_000));
        if (found.length === 0) continue;
        const line = source.slice(0, start).split('\n').length;
        offenders.push(
          `${relative(API_SRC, filePath)}:${line}: ${found.join(', ')}`,
        );
      }
    }

    expect(offenders).toEqual([]);
  });
});
