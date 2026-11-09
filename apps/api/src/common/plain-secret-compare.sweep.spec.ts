import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

/**
 * Source-pin sweep: configured secrets must not be compared with plain
 * `===` / `!==` / `==` / `!=`.
 *
 * Auth and webhook gates that check a request value against a configured
 * secret (env `*SECRET*` / `*TOKEN*` / `*API_KEY*` / `*CRON_KEY*`, verify
 * tokens, signatures, or the matching request header) must use
 * `sharedSecretMatches` (or an existing digest `timingSafeEqual`). A plain
 * equality leaks whether the guess matched prefix-by-prefix.
 *
 * #5907 fixed the Messenger verify token and the tasks `FIREBASE_API_KEY`
 * gate. This sweep fails if those shapes — or a sibling — return.
 *
 * Spec files are out of scope. Reviewed non-auth compares (boot config
 * checks, public sentinels) go on the allowlist below with a reason.
 */

const API_SRC = resolve(__dirname, '..');
const SELF = basename(__filename);

/** House helper that already hashes both sides and uses timingSafeEqual. */
const SAFE_HELPER = /\bsharedSecretMatches\s*\(/;
/** Digest / HMAC compares that already use constant-time equality. */
const SAFE_TIMING = /\btimingSafeEqual\s*\(/;

/**
 * Env / option keys that hold a shared secret or verify token.
 * Deliberately excludes session JWT "token" locals and brand tokens.
 */
const SECRETISH_ENV_KEY =
  /(?:^|[^\w])(?:[A-Z0-9_]*(?:SECRET|API_KEY|CRON_KEY|VERIFY_TOKEN|WEBHOOK_SECRET|APP_SECRET|CHANNEL_SECRET|PRIVATE_KEY|PASSWORD)[A-Z0-9_]*|FIREBASE_API_KEY|FACEBOOK_MESSENGER_VERIFY_TOKEN|TELEGRAM_BOT_TOKEN|REVENUECAT_WEBHOOK_AUTHORIZATION|REVENUECAT_WEBHOOK_HMAC_SECRET)\b/;

const SECRETISH_PROP =
  /\.(?:facebookVerifyToken|verifyToken|webhookAuthorization|webhookHmacSecret|appSecret|channelSecret|cronSecret)\b/;

const HEADER_SECRET =
  /(?:header(?:s)?(?:\.get)?\s*\(\s*['"][^'"]*(?:secret|token|api[_-]?key|cron|signature|authorization)[^'"]*['"]\s*\)|headers\s*(?:\.\s*[A-Za-z_]*authorization|[^\n]*(?:secret|api[_-]?key|cron|verify)))/i;

const ASSIGN = /(?:const|let|var)\s+([A-Za-z_][\w]*)\s*=\s*(.+)$/;

const COMPARE_OP = /(===|!==|==|!=)/;

const STRING_OR_NUMBER_LITERAL =
  /^(?:'[^']*'|"[^"]*"|`[^`]*`|\d+(?:\.\d+)?|true|false|null|undefined)$/;

/**
 * `relative path` → why a remaining plain compare is not an auth timing leak.
 * Keep this short. Config-vs-config and literal-sentinel compares are skipped
 * by the finder itself (see unit cases below); only true false positives that
 * still look like auth compares belong here.
 */
const REVIEWED_ALLOWLIST: Readonly<Record<string, string>> = {};

export type PlainSecretCompareHit = {
  line: number;
  text: string;
  binding: string;
};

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

function isCommentOnly(line: string): boolean {
  const trimmed = line.trim();
  return (
    trimmed.length === 0 ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('*') ||
    trimmed.startsWith('/*')
  );
}

/** Peel `.trim()` / `?.trim()` / `?? ''` wrappers so `env.X?.trim()` counts. */
function unwrapSecretRead(rhs: string): string {
  let s = rhs.trim().replace(/;?\s*$/, '');
  for (;;) {
    const next = s
      .replace(/\??\.trim\(\)\s*$/, '')
      .replace(/\?\s*$/, '')
      .replace(/\s*\?\?\s*(?:''|""|``)\s*$/, '')
      .replace(/\s*\|\|\s*(?:''|""|``)\s*$/, '')
      .trim();
    if (next === s) return s;
    s = next;
  }
}

/**
 * True when the RHS is itself the configured secret (or a trim of it), not a
 * classifier / helper that merely *consumes* the secret.
 */
function looksLikeConfigSecretRhs(rhs: string): boolean {
  if (SAFE_HELPER.test(rhs) || SAFE_TIMING.test(rhs)) return false;
  const s = unwrapSecretRead(rhs);
  // classifyStripe(env.STRIPE_SECRET_KEY) — result is an enum, not the secret.
  if (
    /^[A-Za-z_][\w]*\s*\(/.test(s) &&
    !/^(?:required|value|configuredSharedSecret)\s*\(/.test(s)
  ) {
    return false;
  }
  if (/^process\.env\.[A-Z0-9_]+$/.test(s) && SECRETISH_ENV_KEY.test(s)) {
    return true;
  }
  if (/^env\.[A-Z0-9_]+$/.test(s) && SECRETISH_ENV_KEY.test(s)) return true;
  // this.env().facebookVerifyToken — the call is the env reader, not a classifier.
  if (/^this\.env\(\)\.[A-Za-z_]+$/.test(s) && SECRETISH_PROP.test(s)) {
    return true;
  }
  if (SECRETISH_PROP.test(s) && !/\(/.test(s.replace(SECRETISH_PROP, '_'))) {
    return true;
  }
  if (
    /^(?:required|value|configuredSharedSecret)\s*\(/.test(s) &&
    SECRETISH_ENV_KEY.test(s)
  ) {
    return true;
  }
  return false;
}

function looksLikeRequestSecretRhs(rhs: string): boolean {
  if (HEADER_SECRET.test(rhs)) return true;
  if (/\b(?:query|params|body|input)\.[A-Za-z_]*token\b/i.test(rhs))
    return true;
  if (/\bhub\.verify_token\b/i.test(rhs)) return true;
  return false;
}

const OPERAND =
  /^(?:'[^']*'|"[^"]*"|`[^`]*`|true|false|null|undefined|\d+(?:\.\d+)?|[A-Za-z_][\w]*(?:\?\.[\w]+|\.[\w]+)*)/;

function takeLeadingOperand(expr: string): string | null {
  const match = OPERAND.exec(expr.trim().replace(/^\(+/, ''));
  return match?.[0] ?? null;
}

function takeTrailingOperand(expr: string): string | null {
  let s = expr.trim().replace(/\)+$/, '');
  // Drop a leading `if (` / `return (` wrapper if present.
  s = s.replace(/^(?:if|return|while)\s*\(\s*/, '');
  const match = s.match(
    /('[^']*'|"[^"]*"|`[^`]*`|true|false|null|undefined|\d+(?:\.\d+)?|[A-Za-z_][\w]*(?:\?\.[\w]+|\.[\w])*)$/,
  );
  return match?.[1] ?? null;
}

function splitCompareOperands(
  line: string,
): Array<{ left: string; op: string; right: string }> | null {
  // Multi-clause `a !== b || c !== d` is split on || / && first.
  const clauses = line.split(/(\|\||&&)/);
  const out: Array<{ left: string; op: string; right: string }> = [];
  for (const clause of clauses) {
    if (clause === '||' || clause === '&&') continue;
    const match = COMPARE_OP.exec(clause);
    if (!match || match.index === undefined) continue;
    const op = match[1];
    const left = takeTrailingOperand(clause.slice(0, match.index));
    const right = takeLeadingOperand(clause.slice(match.index + op.length));
    if (!left || !right) continue;
    out.push({ left, op, right });
  }
  return out.length > 0 ? out : null;
}

function rootName(expr: string): string {
  return expr.replace(/\?$/, '').split('.')[0] ?? expr;
}

function isPresenceOrTypeCompare(left: string, right: string): boolean {
  const sides = [left, right];
  if (sides.some((s) => /^typeof\b/.test(s))) return true;
  if (sides.some((s) => s.endsWith('.length'))) return true;
  if (sides.some((s) => STRING_OR_NUMBER_LITERAL.test(s.trim()))) return true;
  return false;
}

/**
 * Find plain equality compares of a configured secret against a request /
 * other non-config value. Exported so the pre-#5907 mutants stay pinned.
 */
export function findPlainSecretCompares(
  source: string,
): PlainSecretCompareHit[] {
  const lines = source.split('\n');
  const configBindings = new Map<string, string>();
  const requestBindings = new Map<string, string>();
  const hits: PlainSecretCompareHit[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (isCommentOnly(line)) continue;
    if (SAFE_HELPER.test(line) || SAFE_TIMING.test(line)) continue;

    const trimmed = line.trim();
    const assign = ASSIGN.exec(trimmed);
    if (assign) {
      const [, name, rhs] = assign;
      // Multi-line `const x = required(\n  env,\n  'NAME_SECRET',\n);`
      if (
        /^(?:required|value|configuredSharedSecret)\s*\(\s*$/.test(
          rhs.trim(),
        ) ||
        (/^(?:required|value|configuredSharedSecret)\s*\(/.test(rhs) &&
          !rhs.includes(')'))
      ) {
        const lookAhead = lines.slice(i, i + 6).join('\n');
        if (SECRETISH_ENV_KEY.test(lookAhead)) {
          configBindings.set(name, lookAhead);
        }
      } else if (looksLikeConfigSecretRhs(rhs)) {
        configBindings.set(name, rhs);
      } else if (looksLikeRequestSecretRhs(rhs)) {
        requestBindings.set(name, rhs);
      }
    }

    // Direct `process.env.FOO_SECRET === provided` (no local binding).
    if (
      /process\.env\.[A-Z0-9_]+/.test(line) &&
      SECRETISH_ENV_KEY.test(line) &&
      COMPARE_OP.test(line)
    ) {
      const comps = splitCompareOperands(trimmed);
      if (comps) {
        for (const c of comps) {
          const leftEnv = /process\.env\.[A-Z0-9_]+/.test(c.left);
          const rightEnv = /process\.env\.[A-Z0-9_]+/.test(c.right);
          if (!leftEnv && !rightEnv) continue;
          if (isPresenceOrTypeCompare(c.left, c.right)) continue;
          // Config-vs-config env compare is not an auth gate.
          if (leftEnv && rightEnv) continue;
          hits.push({
            line: i + 1,
            text: trimmed,
            binding: leftEnv ? c.left : c.right,
          });
        }
      }
    }

    if (!COMPARE_OP.test(line)) continue;
    const comps = splitCompareOperands(trimmed);
    if (!comps) continue;

    for (const c of comps) {
      if (isPresenceOrTypeCompare(c.left, c.right)) continue;
      const leftRoot = rootName(c.left);
      const rightRoot = rootName(c.right);
      const leftConfig = configBindings.has(leftRoot);
      const rightConfig = configBindings.has(rightRoot);
      if (!leftConfig && !rightConfig) continue;
      // Two configured secrets compared to each other (boot inequality).
      if (leftConfig && rightConfig) continue;
      // Config compared to a request binding, free identifier, or property.
      hits.push({
        line: i + 1,
        text: trimmed,
        binding: leftConfig ? leftRoot : rightRoot,
      });
    }
  }

  return hits;
}

/** Pre-#5907 Messenger verify gate (plain `!==` on the configured token). */
export const PRE_5907_MESSENGER_VERIFY = `
  facebookVerifyChallenge(input: { mode?: string; token?: string }): string {
    const expected = this.env().facebookVerifyToken.trim();
    if (!expected) {
      throw new ServiceUnavailableException('Facebook Messenger is not configured.');
    }
    if (input.mode !== 'subscribe' || input.token !== expected) {
      throw new ForbiddenException('Facebook Messenger verify failed.');
    }
    return input.challenge;
  }
`;

/** Pre-#5907 tasks break-glass gate (plain `===` on FIREBASE_API_KEY). */
export const PRE_5907_FIREBASE_CRON_KEY = `
function isFirebaseCronSecret(id: string): boolean {
  const secret = process.env.FIREBASE_API_KEY;
  return Boolean(secret) && id === secret;
}
`;

describe('plain secret-compare finder (pre-#5907 mutants)', () => {
  it('Messenger verify token plain !== > then the compare is reported', () => {
    const hits = findPlainSecretCompares(PRE_5907_MESSENGER_VERIFY);
    expect(hits.map((h) => h.text)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/input\.token\s*!==\s*expected/),
      ]),
    );
    expect(hits.some((h) => h.binding === 'expected')).toBe(true);
  });

  it('tasks FIREBASE_API_KEY plain === > then the compare is reported', () => {
    const hits = findPlainSecretCompares(PRE_5907_FIREBASE_CRON_KEY);
    expect(hits.map((h) => h.text)).toEqual(
      expect.arrayContaining([expect.stringMatching(/id\s*===\s*secret/)]),
    );
    expect(hits.some((h) => h.binding === 'secret')).toBe(true);
  });

  it('sharedSecretMatches form > then the compare is not reported', () => {
    const safeMessenger = PRE_5907_MESSENGER_VERIFY.replace(
      'input.token !== expected',
      "typeof input.token !== 'string' || !sharedSecretMatches(input.token, expected)",
    );
    const safeTasks = PRE_5907_FIREBASE_CRON_KEY.replace(
      'Boolean(secret) && id === secret',
      "sharedSecretMatches(id, process.env.FIREBASE_API_KEY ?? '')",
    );
    expect(findPlainSecretCompares(safeMessenger)).toEqual([]);
    expect(findPlainSecretCompares(safeTasks)).toEqual([]);
  });

  it('boot config two-secret inequality > then it is not an auth hit', () => {
    const src = `
      const webhookAuthorization = required(env, 'REVENUECAT_WEBHOOK_AUTHORIZATION');
      const webhookHmacSecret = required(env, 'REVENUECAT_WEBHOOK_HMAC_SECRET');
      if (webhookAuthorization === webhookHmacSecret) {
        throw new Error('must differ');
      }
    `;
    expect(findPlainSecretCompares(src)).toEqual([]);
  });

  it('public PLACEHOLDER sentinel > then it is not an auth hit', () => {
    const src = `
      const token = env.TELEGRAM_BOT_TOKEN?.trim();
      const hasRealToken = Boolean(token && token !== 'PLACEHOLDER');
    `;
    expect(findPlainSecretCompares(src)).toEqual([]);
  });
});

describe('plain secret-compare sweep (API source)', () => {
  it('API source > given any production file > then never plain-compares a configured secret outside the allowlist', () => {
    const offenders: string[] = [];
    for (const filePath of listSourceFiles(API_SRC)) {
      const rel = relative(API_SRC, filePath).replaceAll('\\', '/');
      if (REVIEWED_ALLOWLIST[rel]) continue;
      const source = readFileSync(filePath, 'utf8');
      for (const hit of findPlainSecretCompares(source)) {
        offenders.push(`${rel}:${hit.line}: ${hit.text}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('allowlist > given an entry > then it still has a plain secret-shaped compare', () => {
    const stale = Object.keys(REVIEWED_ALLOWLIST).filter((rel) => {
      try {
        return (
          findPlainSecretCompares(readFileSync(join(API_SRC, rel), 'utf8'))
            .length === 0
        );
      } catch {
        return true;
      }
    });
    expect(stale).toEqual([]);
  });
});
