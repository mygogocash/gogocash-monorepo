import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import {
  REGISTRATION_SOURCE_MANIFEST,
  type RegistrationSource,
} from './registration-source.manifest';

/**
 * #2249 — derived referral-forwarding guard.
 *
 * One bug class ("the invite is silently not passed along") was fixed three
 * times in three places because nothing in the repo knew the places existed
 * as a set. A hand-written list of today's call sites still passes when a
 * fourth source is added. This spec is keyed by `RegistrationSource`, so a
 * new union member fails to compile until someone decides whether it
 * forwards the referral or is exempt, with a reason.
 */

const API_SRC = join(__dirname, '..');
const AUTH_DTO = join(API_SRC, 'auth/dto/auth.dto.ts');
const AUTH_SERVICE = join(API_SRC, 'auth/auth.service.ts');

type ReferralGuardPolicy =
  | {
      kind: 'forwards';
      /**
       * How `registerVerified({ source })` is spelled for this member.
       * `firebase` covers the shared `registrationSource` / `firebase:${}` call.
       */
      registerSource: 'firebase' | RegistrationSource;
      inboundDtos: readonly string[];
      /** Shared helper whose callers must pass `referral_id` through. */
      helper?: string;
    }
  | {
      kind: 'no_register_verified';
      reason: string;
    }
  | {
      kind: 'exempt';
      reason: string;
    };

/**
 * Exhaustive. Adding a `RegistrationSource` member without an entry is a
 * type error — that is the whole point of this file.
 */
const REGISTRATION_REFERRAL_POLICY = {
  firebase_phone: {
    kind: 'forwards',
    registerSource: 'firebase',
    inboundDtos: ['SignInFirebaseDto'],
  },
  firebase_email: {
    kind: 'forwards',
    registerSource: 'firebase',
    inboundDtos: ['SignInFirebaseDto'],
  },
  firebase_google: {
    kind: 'forwards',
    registerSource: 'firebase',
    inboundDtos: ['SignInFirebaseDto'],
  },
  firebase_facebook: {
    kind: 'forwards',
    registerSource: 'firebase',
    inboundDtos: ['SignInFirebaseDto'],
  },
  firebase_apple: {
    kind: 'forwards',
    registerSource: 'firebase',
    inboundDtos: ['SignInFirebaseDto'],
  },
  firebase_x: {
    kind: 'forwards',
    registerSource: 'firebase',
    inboundDtos: ['SignInFirebaseDto'],
  },
  firebase_microsoft: {
    kind: 'forwards',
    registerSource: 'firebase',
    inboundDtos: ['SignInFirebaseDto'],
  },
  firebase_unknown: {
    kind: 'exempt',
    reason: 'Unlisted Firebase providers fail closed; no account is created.',
  },
  email_otp: {
    kind: 'exempt',
    reason:
      'No deployed verified email-OTP route creates a customer account. The latent registerVerified call must grow referral_id the day this source is enabled.',
  },
  line: {
    kind: 'forwards',
    registerSource: 'line',
    inboundDtos: ['LineAuthDto'],
  },
  telegram: {
    kind: 'forwards',
    registerSource: 'telegram',
    inboundDtos: ['TelegramAuthDto', 'TelegramMiniAppDto'],
    helper: 'finalizeTelegramLogin',
  },
  telegram_bot: {
    kind: 'no_register_verified',
    reason:
      'TelegramBotService.registerUser refuses account creation. Mini App signup uses source telegram, not telegram_bot.',
  },
  minipay_siwe: {
    kind: 'forwards',
    registerSource: 'minipay_siwe',
    inboundDtos: ['MiniPaySiweDto'],
  },
  crossmint: {
    kind: 'exempt',
    reason: 'The retired Crossmint sign-in path stays disabled.',
  },
  direct_user_create: {
    kind: 'exempt',
    reason: 'Unverified direct user creation is not an authentication source.',
  },
} as const satisfies Record<RegistrationSource, ReferralGuardPolicy>;

function listProductionTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist') continue;
      out.push(...listProductionTs(full));
      continue;
    }
    if (
      entry.endsWith('.ts') &&
      !entry.endsWith('.d.ts') &&
      !entry.endsWith('.spec.ts')
    ) {
      out.push(full);
    }
  }
  return out;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match) =>
    match.replace(/[^\n]/g, ' '),
  );
}

function extractBalancedObject(source: string, openBrace: number): string {
  if (source[openBrace] !== '{') {
    throw new Error(`expected '{' at ${openBrace}`);
  }
  let depth = 0;
  let quote: '"' | "'" | '`' | null = null;
  let escape = false;
  for (let i = openBrace; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === '\\') {
        escape = true;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') depth += 1;
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(openBrace, i + 1);
    }
  }
  throw new Error(`unbalanced object starting at ${openBrace}`);
}

function extractCallObjects(source: string, callee: string): string[] {
  const objects: string[] = [];
  const needle = `${callee}(`;
  let from = 0;
  while (from < source.length) {
    const start = source.indexOf(needle, from);
    if (start < 0) break;
    from = start + needle.length;
    const before = source.slice(Math.max(0, start - 48), start);
    if (/\bfunction\s+$/.test(before)) continue;
    const openParen = start + needle.length - 1;
    const openBrace = source.indexOf('{', openParen);
    const closeParen = source.indexOf(')', openParen);
    if (openBrace < 0 || (closeParen >= 0 && closeParen < openBrace)) {
      continue;
    }
    const between = source.slice(openParen + 1, openBrace).trim();
    if (between !== '') continue;
    objects.push(extractBalancedObject(source, openBrace));
  }
  return objects;
}

function classBody(source: string, className: string): string {
  const start = source.search(new RegExp(`export class ${className}\\b`));
  if (start < 0) {
    throw new Error(`missing export class ${className}`);
  }
  const next = source.indexOf('\nexport class ', start + 1);
  return next < 0 ? source.slice(start) : source.slice(start, next);
}

function registerSourceOf(objectLiteral: string): string | null {
  const match = objectLiteral.match(
    /source\s*:\s*(?:'([^']+)'|`([^`]+)`|([A-Za-z_][\w.]*))/,
  );
  if (!match) return null;
  if (match[1]) return match[1];
  if (match[2]?.startsWith('firebase:')) return 'firebase';
  if (match[3] === 'registrationSource') return 'firebase';
  return match[3] ?? null;
}

function hasReferralId(objectLiteral: string): boolean {
  return /\breferral_id\b/.test(objectLiteral);
}

describe('registration source referral forwarding (#2249)', () => {
  const productionFiles = listProductionTs(API_SRC).map((file) => ({
    rel: relative(API_SRC, file).replace(/\\/g, '/'),
    source: stripComments(readFileSync(file, 'utf8')),
  }));
  const registerCalls = productionFiles.flatMap(({ rel, source }) =>
    extractCallObjects(source, 'registerVerified').map((objectLiteral) => ({
      rel,
      objectLiteral,
      registerSource: registerSourceOf(objectLiteral),
    })),
  );
  const dtoSource = readFileSync(AUTH_DTO, 'utf8');
  const authServiceSource = stripComments(readFileSync(AUTH_SERVICE, 'utf8'));

  it('names a policy for every RegistrationSource and never silently skips a disabled one', () => {
    const sources = REGISTRATION_SOURCE_MANIFEST.map((entry) => entry.source);
    expect(Object.keys(REGISTRATION_REFERRAL_POLICY).sort()).toEqual(
      [...sources].sort(),
    );

    for (const entry of REGISTRATION_SOURCE_MANIFEST) {
      const policy = REGISTRATION_REFERRAL_POLICY[entry.source];
      if (entry.enabled) {
        expect(
          policy.kind === 'forwards' || policy.kind === 'no_register_verified',
        ).toBe(true);
      } else if (policy.kind !== 'exempt') {
        throw new Error(
          `${entry.source} is disabled but policy.kind is ${policy.kind}`,
        );
      } else {
        expect(policy.reason.trim().length).toBeGreaterThan(10);
      }
    }
  });

  it('every enabled forwards source has a registerVerified call that includes referral_id', () => {
    const missing: string[] = [];
    const noReferral: string[] = [];

    for (const entry of REGISTRATION_SOURCE_MANIFEST) {
      const policy = REGISTRATION_REFERRAL_POLICY[entry.source];
      if (policy.kind !== 'forwards') continue;

      const matches = registerCalls.filter(
        (call) => call.registerSource === policy.registerSource,
      );
      if (matches.length === 0) {
        missing.push(entry.source);
        continue;
      }
      for (const call of matches) {
        if (!hasReferralId(call.objectLiteral)) {
          noReferral.push(`${entry.source} @ ${call.rel}`);
        }
      }
    }

    expect({ missing, noReferral }).toEqual({ missing: [], noReferral: [] });
  });

  it('no_register_verified sources have zero registerVerified calls, with a reason', () => {
    const leaked: string[] = [];
    for (const entry of REGISTRATION_SOURCE_MANIFEST) {
      const policy = REGISTRATION_REFERRAL_POLICY[entry.source];
      if (policy.kind !== 'no_register_verified') continue;
      expect(policy.reason.trim().length).toBeGreaterThan(10);
      const matches = registerCalls.filter(
        (call) =>
          call.registerSource === entry.source ||
          call.objectLiteral.includes(`'${entry.source}'`),
      );
      if (matches.length > 0) {
        leaked.push(entry.source);
      }
    }
    expect(leaked).toEqual([]);
  });

  it('inbound create-account DTOs declare referral_id as a string, not an ObjectId-only field', () => {
    const missing: string[] = [];
    const mongoOnly: string[] = [];

    for (const entry of REGISTRATION_SOURCE_MANIFEST) {
      const policy = REGISTRATION_REFERRAL_POLICY[entry.source];
      if (policy.kind !== 'forwards') continue;
      for (const className of policy.inboundDtos) {
        const body = classBody(dtoSource, className);
        if (!/\breferral_id\b/.test(body)) {
          missing.push(`${entry.source}:${className}`);
          continue;
        }
        // Members share six-character Crockford codes. @IsMongoId on the
        // wire field silently 400s the pretty ?ref= link.
        if (/@IsMongoId\(\)[\s\S]{0,160}\breferral_id\b/.test(body)) {
          mongoOnly.push(`${entry.source}:${className}`);
        }
      }
    }

    expect({ missing, mongoOnly }).toEqual({ missing: [], mongoOnly: [] });
  });

  it('shared registration helpers pass referral_id through from every caller', () => {
    const dropped: string[] = [];
    for (const entry of REGISTRATION_SOURCE_MANIFEST) {
      const policy = REGISTRATION_REFERRAL_POLICY[entry.source];
      if (policy.kind !== 'forwards') continue;
      if (!('helper' in policy) || !policy.helper) continue;
      const helper = policy.helper;
      const callers = extractCallObjects(authServiceSource, helper);
      expect(callers.length).toBeGreaterThan(0);
      for (const objectLiteral of callers) {
        if (!hasReferralId(objectLiteral)) {
          dropped.push(`${entry.source}:${helper}`);
        }
      }
    }
    expect(dropped).toEqual([]);
  });

  it('Telegram sibling referral_id is stripped before HMAC and passed from the Mini App controller', () => {
    expect(authServiceSource).toMatch(/referral_id\s*:\s*_referralId/);
    const controller = stripComments(
      readFileSync(join(API_SRC, 'auth/auth.controller.ts'), 'utf8'),
    );
    expect(controller).toMatch(
      /signInTelegramMiniApp\([\s\S]*body\.referral_id/,
    );
  });
});
