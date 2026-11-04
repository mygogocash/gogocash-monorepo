import { ConflictException } from '@nestjs/common';

import {
  parsePartnerTerms,
  partnerTermsHash,
  partnerTermsPlainText,
  type CashbackRule,
  type PromotionMethod,
} from './programme-rules.terms';

/**
 * #3130 slice D: when a partner programme may go live, from its dated rules
 * records. Pure, so the go-live gate, the admin panel, the read-only report
 * and the audit script cannot disagree.
 *
 * Owner decision (3 Oct 2026): an operator records each programme's allowed
 * and prohibited promotion methods from the partner's terms, dated and with a
 * source link, re-checked monthly; go-live is blocked when there is no rules
 * record. Owner decision (2 Oct 2026): a programme whose rules prohibit
 * cashback cannot go live. Neither decision names an override, so there is
 * none.
 */

/** 409 code: going live needs a rules record an operator entered. */
export const PROGRAMME_RULES_MISSING = 'PROGRAMME_RULES_MISSING';
/** 409 code: the programme's current rules prohibit cashback. */
export const PROGRAMME_RULES_PROHIBIT_CASHBACK =
  'PROGRAMME_RULES_PROHIBIT_CASHBACK';

/** "Re-checked monthly": a record older than this is due a re-check. */
export const PROGRAMME_RULES_RECHECK_AFTER_DAYS = 31;

const DAY_MS = 24 * 60 * 60 * 1000;

/** One partner programme: its network and the partner's own id for it. */
export type ProgrammeKey = { source: string; programme_id: string };

/**
 * The programme an offer row belongs to. A row with no `source` is a legacy
 * Involve row (the schema's default, and the sync's `$in: ['involve', null]`).
 * A row with no partner id is keyed by its own `_id`, so it can still carry a
 * rules record.
 */
export function programmeKeyOf(offer: {
  _id?: unknown;
  source?: unknown;
  offer_id?: unknown;
}): ProgrammeKey | null {
  const source =
    typeof offer.source === 'string' && offer.source.trim()
      ? offer.source.trim().toLowerCase()
      : 'involve';
  const rawId =
    typeof offer.offer_id === 'string' ? offer.offer_id.trim() : offer.offer_id;
  const numeric = typeof rawId === 'string' ? Number(rawId) : rawId;
  if (
    typeof numeric === 'number' &&
    Number.isSafeInteger(numeric) &&
    numeric > 0
  ) {
    return { source, programme_id: String(numeric) };
  }
  const rowId =
    offer._id &&
    typeof (offer._id as { toString?: unknown }).toString === 'function'
      ? String(offer._id)
      : '';
  return /^[0-9a-f]{24}$/i.test(rowId)
    ? { source, programme_id: `row:${rowId.toLowerCase()}` }
    : null;
}

/** The latest rules record an operator entered for a programme. */
export type OperatorRules = {
  sequence: number;
  cashback: Exclude<CashbackRule, 'unknown'>;
  allowed_methods: PromotionMethod[];
  prohibited_methods: PromotionMethod[];
  source_url: string;
  checked_on: Date;
  recorded_at: Date;
  recorded_by_label: string | null;
  note: string | null;
  /** Hash of the partner terms the operator read, when there were any. */
  against_terms_hash: string | null;
};

/** What the partner's own terms text reads as, and where it came from. */
export type PartnerTermsReading = {
  /** `sync`: a dated record the sync wrote. `stored_text`: the offer row's copy. */
  from: 'sync' | 'stored_text';
  terms_hash: string;
  cashback: CashbackRule;
  allowed_methods: PromotionMethod[];
  prohibited_methods: PromotionMethod[];
  parse_status: 'parsed' | 'unparsed';
  /** When the sync saw this text; null for the stored copy. */
  seen_at: Date | null;
  sequence: number | null;
};

export type ProgrammeRulesState = {
  operator: OperatorRules | null;
  partnerTerms: PartnerTermsReading | null;
};

/**
 * The partner terms text an offer row already holds: the partner copy the
 * sync seeds on insert (`partner_description`), else, for a legacy Involve
 * row from before that field, the description the old sync copied in (the
 * text #3118 scanned).
 */
export function storedPartnerTermsText(offer: {
  source?: unknown;
  partner_description?: unknown;
  description?: unknown;
}): string {
  if (
    typeof offer.partner_description === 'string' &&
    offer.partner_description.trim()
  ) {
    return offer.partner_description;
  }
  const source =
    typeof offer.source === 'string' && offer.source.trim()
      ? offer.source.trim().toLowerCase()
      : 'involve';
  return source === 'involve' &&
    typeof offer.description === 'string' &&
    offer.description.trim()
    ? offer.description
    : '';
}

/** The reading of an offer row's stored copy, or null when it has none. */
export function storedTermsReading(offer: {
  source?: unknown;
  partner_description?: unknown;
  description?: unknown;
}): PartnerTermsReading | null {
  const text = storedPartnerTermsText(offer);
  if (!partnerTermsPlainText(text)) return null;
  return {
    from: 'stored_text',
    terms_hash: partnerTermsHash(text),
    ...parsePartnerTerms(text),
    seen_at: null,
    sequence: null,
  };
}

export type ProgrammeRulesBlock = {
  code:
    typeof PROGRAMME_RULES_MISSING | typeof PROGRAMME_RULES_PROHIBIT_CASHBACK;
  message: string;
};

/** True when the partner's terms changed after the operator's record. */
function termsChangedSinceCheck(state: ProgrammeRulesState): boolean {
  return Boolean(
    state.operator &&
    state.partnerTerms &&
    state.partnerTerms.terms_hash !== state.operator.against_terms_hash,
  );
}

/**
 * Why this programme may not go live, or null when it may.
 *  1. No operator record: missing.
 *  2. The operator's record prohibits cashback.
 *  3. The partner's terms changed after that record and now read as
 *     prohibiting cashback: re-check before going live.
 */
export function programmeRulesGoLiveBlock(
  state: ProgrammeRulesState,
): ProgrammeRulesBlock | null {
  if (!state.operator) {
    return {
      code: PROGRAMME_RULES_MISSING,
      message:
        "Record this programme's rules (allowed and prohibited promotion methods, from the partner's terms) before it can go live.",
    };
  }
  if (state.operator.cashback === 'prohibited') {
    return {
      code: PROGRAMME_RULES_PROHIBIT_CASHBACK,
      message:
        "This programme's rules prohibit cashback, so it cannot go live.",
    };
  }
  if (
    termsChangedSinceCheck(state) &&
    state.partnerTerms?.cashback === 'prohibited'
  ) {
    return {
      code: PROGRAMME_RULES_PROHIBIT_CASHBACK,
      message:
        "The partner's terms changed after the rules were recorded and now read as prohibiting cashback. Check the partner's terms and record the rules again before this programme can go live.",
    };
  }
  return null;
}

/** The 409 the go-live entry points answer. */
export function programmeRulesConflict(
  block: ProgrammeRulesBlock,
): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: block.code,
    message: block.message,
  });
}

/**
 * #4108 N1 (founder decision, 27 Oct): the go-live gate an automatic return
 * answers. A programme that was customer-live just before its automatic hide
 * skips only the check it has not filled in yet: no operator record
 * (`PROGRAMME_RULES_MISSING`). Partner terms that prohibit cashback still block,
 * with or without an operator record, and so does every other refusal. A
 * programme that was not live before its hide keeps every check.
 * `toleratedMissing` is true when that skip was the reason it passed.
 */
export function programmeRulesAutoReturnGate(
  state: ProgrammeRulesState,
  wasLive: boolean,
  now: Date = new Date(),
): { block: ProgrammeRulesBlock | null; toleratedMissing: boolean } {
  const block = programmeRulesGoLiveBlock(state);
  if (!block) return { block: null, toleratedMissing: false };
  if (!wasLive || block.code !== PROGRAMME_RULES_MISSING) {
    return { block, toleratedMissing: false };
  }
  // No operator record: the partner's own terms still decide, read as the admin
  // report reads them (`prohibits_cashback`).
  if (programmeRulesStatus(state, now).prohibits_cashback) {
    return {
      block: {
        code: PROGRAMME_RULES_PROHIBIT_CASHBACK,
        message:
          "The partner's terms prohibit cashback, so this programme cannot go live.",
      },
      toleratedMissing: false,
    };
  }
  return { block: null, toleratedMissing: true };
}

/**
 * #3884 slice 2 (owner rule, 22 Oct 2026): the rules gate for going live by
 * itself. Same decisions as programmeRulesGoLiveBlock, except that with no
 * operator record a reading the sync recorded as allowed passes. The stored copy
 * of the partner text never passes alone, and prohibiting terms still refuse.
 */
export function programmeRulesAutoLiveGate(state: ProgrammeRulesState): {
  block: ProgrammeRulesBlock | null;
  viaPartnerTerms: boolean;
} {
  const block = programmeRulesGoLiveBlock(state);
  if (!block) return { block: null, viaPartnerTerms: false };
  if (block.code !== PROGRAMME_RULES_MISSING) {
    return { block, viaPartnerTerms: false };
  }
  const terms = state.partnerTerms;
  if (terms?.from === 'sync' && terms.cashback === 'allowed') {
    return { block: null, viaPartnerTerms: true };
  }
  if (terms?.cashback === 'prohibited') {
    return {
      block: {
        code: PROGRAMME_RULES_PROHIBIT_CASHBACK,
        message:
          "The partner's terms prohibit cashback, so this programme cannot go live.",
      },
      viaPartnerTerms: false,
    };
  }
  return { block, viaPartnerTerms: false };
}

export type ProgrammeRulesStatus = {
  has_rules: boolean;
  /** The operator's answer, or `unknown` when there is no record. */
  cashback: CashbackRule;
  /** What the partner's terms text reads as, or null when there is none. */
  partner_terms_cashback: CashbackRule | null;
  go_live_block: ProgrammeRulesBlock['code'] | null;
  terms_changed_since_check: boolean;
  recheck_due: boolean;
  /** Current rules or current partner terms prohibit cashback. */
  prohibits_cashback: boolean;
};

export function programmeRulesStatus(
  state: ProgrammeRulesState,
  now: Date = new Date(),
): ProgrammeRulesStatus {
  const block = programmeRulesGoLiveBlock(state);
  const termsChanged = termsChangedSinceCheck(state);
  const operatorProhibits = state.operator?.cashback === 'prohibited';
  // The partner text counts unless an operator has since read that very text.
  const termsProhibit =
    state.partnerTerms?.cashback === 'prohibited' &&
    (!state.operator || termsChanged);
  return {
    has_rules: Boolean(state.operator),
    cashback: state.operator?.cashback ?? 'unknown',
    partner_terms_cashback: state.partnerTerms?.cashback ?? null,
    go_live_block: block?.code ?? null,
    terms_changed_since_check: termsChanged,
    recheck_due: Boolean(
      state.operator &&
      now.getTime() - state.operator.checked_on.getTime() >
        PROGRAMME_RULES_RECHECK_AFTER_DAYS * DAY_MS,
    ),
    prohibits_cashback: operatorProhibits || termsProhibit,
  };
}
