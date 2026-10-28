import {
  parsePartnerTerms,
  partnerTermsPlainText,
} from 'src/programme-rules/programme-rules.terms';

import type { ManagedAffiliateSyncUpdate } from './affiliate-commercial-sync';

/**
 * #3884: which NEW partner programmes a catalogue sync brings into admin, and
 * the "Partner allows cashback" answer each is born with.
 *
 * Owner rules (22 Oct 2026): a programme is Live only when the partner
 * approved GoGoCash and allows cashback. Where the partner's API gives the
 * cashback rule, the sync records it; where it does not, the sync does not
 * bring the programme in and an admin adds it by hand. The manual admin flow
 * is the base and must always work on its own.
 *
 * On a NEW programme only (a stored programme is refreshed as before and its
 * status, switch and answer never change here):
 * - Involve: the sync asks only for Approved offers. The offer description is
 *   read with `parsePartnerTerms`: `allowed` is born answered Yes only when
 *   every line that names cashback is free of a negation, restriction or
 *   condition word (otherwise it is not brought in), `prohibited` is born
 *   answered No (never served), and `unknown` is not brought in (an admin can
 *   import it with POST /involve/import-offer).
 * - AccessTrade: only a campaign on the affiliated (approved) list is brought
 *   in, still unanswered, because its API gives no cashback rule. It is not
 *   stopped altogether yet: attaching an AccessTrade programme in admin needs
 *   a synced candidate, and the manual flow must keep working.
 * - Optimise and Impact: unchanged.
 *
 * Every new programme is still born `pending_review` and switched off, so
 * nothing goes live by itself. Off unless PROGRAMME_INTAKE_RULES_ENABLED is
 * exactly `1`, read on every sync run; off is the sync exactly as before.
 */

export function isProgrammeIntakeRulesEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.PROGRAMME_INTAKE_RULES_ENABLED === '1';
}

export type ProgrammeIntake =
  { insert: true; cashbackAllowed: boolean | null } | { insert: false };

const CASHBACK_MENTION = /cash\s?-?\s?back/;

/** Negation, restriction and condition words that stop a cashback line from reading as a clean Yes. */
const CASHBACK_BLOCKING_WORD =
  /(?<![a-z])(?:not|no|never|isn't|aren't|don't|doesn't|cannot|can't|won't|wont|will\s+not|prohibited|prohibit|forbidden|banned|ban|except|excluding|exclude|excluded|disallowed|restricted|reversal|reversed|reject|rejected|void|unless|avoid|only|without|prior|approval|subject|case-by-case|upon\s+request)(?![a-z])/;

/**
 * True only when the text names cashback and no line that names it carries a
 * negation, restriction or condition word. One such line refuses the Yes, even
 * when another line looks clean. Curly apostrophes read as straight ones.
 */
function cleanCashbackAllowed(description: unknown): boolean {
  const lines = partnerTermsPlainText(description)
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .split('\n');
  let named = false;
  for (const line of lines) {
    if (!CASHBACK_MENTION.test(line)) continue;
    named = true;
    if (CASHBACK_BLOCKING_WORD.test(line)) return false;
  }
  return named;
}

/** The intake of a NEW Involve programme, read from its offer description. */
export function involveProgrammeIntake(
  row: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): ProgrammeIntake {
  if (!isProgrammeIntakeRulesEnabled(env)) {
    return { insert: true, cashbackAllowed: null };
  }
  const rule = parsePartnerTerms(row.description).cashback;
  if (rule === 'allowed') {
    return cleanCashbackAllowed(row.description)
      ? { insert: true, cashbackAllowed: true }
      : { insert: false };
  }
  if (rule === 'prohibited') return { insert: true, cashbackAllowed: false };
  return { insert: false };
}

/** The intake of a NEW AccessTrade campaign, by the list it came from. */
export function accesstradeProgrammeIntake(
  affiliated: boolean,
  env: NodeJS.ProcessEnv = process.env,
): ProgrammeIntake {
  if (!isProgrammeIntakeRulesEnabled(env) || affiliated) {
    return { insert: true, cashbackAllowed: null };
  }
  return { insert: false };
}

/**
 * The sync update with the intake's answer. The answer rides `$setOnInsert`
 * only, so a stored programme's answer is never touched.
 */
export function withIntakeAnswer(
  update: ManagedAffiliateSyncUpdate,
  intake: ProgrammeIntake,
): ManagedAffiliateSyncUpdate {
  if (!intake.insert || intake.cashbackAllowed === null) return update;
  return {
    $set: update.$set,
    $setOnInsert: {
      ...update.$setOnInsert,
      cashback_allowed: intake.cashbackAllowed,
    },
  };
}
