import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  activityGeoMetadata,
  assertOfferReadable,
  assertOfferWritable,
  countrySetInClause,
  isEmptyCountryAssignment,
  tokensFromOffer,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';

import {
  PROGRAMME_RULES_MAX_ALERTS_PER_RUN,
  isProgrammeRulesAlertEnabled,
  programmeRulesAlertVars,
  programmeRulesOccurrenceId,
  type ProgrammeRulesChange,
} from './programme-rules-alert';
import {
  PROGRAMME_RULES_MISSING,
  PROGRAMME_RULES_RECHECK_AFTER_DAYS,
  programmeKeyOf,
  programmeRulesAutoLiveGate,
  programmeRulesAutoReturnGate,
  programmeRulesConflict,
  programmeRulesGoLiveBlock,
  programmeRulesStatus,
  storedPartnerTermsText,
  type ProgrammeKey,
  type ProgrammeRulesState,
} from './programme-rules.policy';
import {
  PROGRAMME_RULES_OFFER_FIELDS,
  latestBySequence,
  offerDisplayName,
  programmeIdsBySource,
  programmeRulesReportRow,
  programmeRulesState,
  sequenceOf,
  sortAndCountReportRows,
  type ProgrammeRulesOfferRow,
  type ProgrammeRulesReportCounts,
  type ProgrammeRulesReportRow,
  type ProgrammeRulesRow,
} from './programme-rules.report';
import {
  CASHBACK_METHODS,
  PROMOTION_METHODS,
  parsePartnerTerms,
  partnerTermsHash,
  partnerTermsPlainText,
  partnerTermsTextForRecord,
  type PromotionMethod,
} from './programme-rules.terms';
import {
  ProgrammeRulesRecord,
  type ProgrammeRulesKind,
} from './schemas/programme-rules-record.schema';

/** The partner text the sync received for one programme. */
export type PartnerTermsObservation = {
  programme_id: string;
  programme_name?: string | null;
  text: string;
};

export type RecordOperatorRulesInput = {
  allowed_methods: readonly PromotionMethod[];
  prohibited_methods: readonly PromotionMethod[];
  cashback: 'allowed' | 'prohibited';
  source_url: string;
  /** `YYYY-MM-DD`, the day the operator read the partner's terms. */
  checked_on: string;
  note?: string;
};

export type PartnerTermsSyncResult = {
  baseline: number;
  changed: number;
  unchanged: number;
  skipped: number;
  alerted: number;
  failed: boolean;
};

const HISTORY_LIMIT = 50;
const REPORT_MAX_OFFERS = 2000;
const IN_CHUNK = 500;
/** An operator who reads the partner text differently says why, in this many characters. */
const CONTRADICTION_NOTE_MIN = 10;
const EARLIEST_CHECK = Date.UTC(2020, 0, 1);
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

function isDuplicateKey(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 11000;
}

function bangkokToday(now: Date): string {
  return new Date(now.getTime() + BANGKOK_OFFSET_MS).toISOString().slice(0, 10);
}

function sameMethods(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  const left = [...new Set(a ?? [])].sort();
  const right = [...new Set(b ?? [])].sort();
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function chunks<T>(values: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) {
    out.push(values.slice(i, i + size));
  }
  return out;
}

/**
 * #3130 slice D: dated promotion-rules records per partner programme.
 *
 * - Operators record a programme's rules in admin (owner decision, 3 Oct 2026).
 * - The Involve sync appends a `partner_terms` record when the programme's
 *   terms text changes (first sight is a silent baseline).
 * - Going live needs an operator record that allows cashback, and is refused
 *   while the partner's changed terms read as prohibiting it.
 *
 * Records are append-only: nothing here updates or deletes one. Nothing here
 * changes an offer row, so no live programme is ever switched off by it.
 */
@Injectable()
export class ProgrammeRulesService {
  private readonly logger = new Logger(ProgrammeRulesService.name);

  constructor(
    @InjectModel(ProgrammeRulesRecord.name)
    private readonly records: Model<ProgrammeRulesRecord>,
    @InjectModel(Offer.name) private readonly offers: Model<Offer>,
    private readonly opsAlerts: OpsAlertService,
    private readonly adminActivity: AdminActivityService,
  ) {}

  // --- go-live gate ---

  /**
   * Refuses (409) a write that puts this programme live while it has no
   * operator rules record, or its rules prohibit cashback. Called by the
   * go-live entry points #3737 / #3810 gate, after their own checks. A read
   * failure propagates, so the gate fails closed.
   */
  async assertGoLiveAllowed(offerId: unknown): Promise<void> {
    const offer = await this.loadOffer(offerId);
    if (!offer) return; // The caller's own write answers 404.
    const { state } = await this.stateFor(offer);
    const block = programmeRulesGoLiveBlock(state);
    if (block) throw programmeRulesConflict(block);
  }

  /**
   * #4108 N1: the go-live gate for an automatic return. It reads the state the
   * admin report reads (`stateFor`) and applies `programmeRulesAutoReturnGate`.
   * Refuses with the same 409 as `assertGoLiveAllowed`; resolves `unreviewed:
   * true` when a was-live programme passed on the missing-record tolerance. A
   * read failure propagates, so the gate fails closed.
   */
  async assertAutoReturnGoLiveAllowed(
    offerId: unknown,
    wasLive: boolean,
  ): Promise<{ unreviewed: boolean }> {
    const offer = await this.loadOffer(offerId);
    if (!offer) return { unreviewed: false }; // The caller's own write answers 404.
    const { state } = await this.stateFor(offer);
    const gate = programmeRulesAutoReturnGate(state, wasLive);
    if (gate.block) throw programmeRulesConflict(gate.block);
    return { unreviewed: gate.toleratedMissing };
  }

  /**
   * #3884 slice 2: the go-live gate for a programme that goes live by itself.
   * Refuses with the same 409 as assertGoLiveAllowed. Unlike that gate, a
   * programme that does not exist is refused too. Resolves whether the pass
   * rested on the sync's partner terms alone. A read failure propagates.
   */
  async assertAutoLiveAllowed(
    offerId: unknown,
  ): Promise<{ viaPartnerTerms: boolean }> {
    const offer = await this.loadOffer(offerId);
    if (!offer) {
      throw programmeRulesConflict({
        code: PROGRAMME_RULES_MISSING,
        message: 'Programme not found.',
      });
    }
    const { state } = await this.stateFor(offer);
    const gate = programmeRulesAutoLiveGate(state);
    if (gate.block) throw programmeRulesConflict(gate.block);
    return { viaPartnerTerms: gate.viaPartnerTerms };
  }

  // --- admin: one programme ---

  async viewForOffer(
    offerId: string,
    access: AdminGeoAccess,
    now: Date = new Date(),
  ) {
    const offer = await this.loadOffer(offerId);
    if (!offer) throw new NotFoundException('Programme not found.');
    assertOfferReadable(
      tokensFromOffer(this.tokensInput(offer)),
      access.countrySet,
    );
    return this.view(offer, now);
  }

  /**
   * Appends an operator record. Never overwrites: a re-check appends a new
   * dated record even when nothing changed. Audited; alerts (when enabled)
   * only when the rules differ from the programme's previous record.
   */
  async recordOperatorRules(
    offerId: string,
    input: RecordOperatorRulesInput,
    access: AdminGeoAccess,
    actor: AdminActor,
    now: Date = new Date(),
  ) {
    const allowed = [...new Set(input.allowed_methods)];
    const prohibited = [...new Set(input.prohibited_methods)];
    if (allowed.some((method) => prohibited.includes(method))) {
      throw new BadRequestException(
        'A promotion method cannot be both allowed and prohibited.',
      );
    }
    if (
      input.cashback === 'allowed' &&
      prohibited.some((method) => CASHBACK_METHODS.includes(method))
    ) {
      throw new BadRequestException(
        'Cashback cannot be allowed while Cashback or Incentivised traffic / Loyalty is prohibited.',
      );
    }
    if (input.cashback === 'prohibited' && allowed.includes('cashback')) {
      throw new BadRequestException(
        'Cashback cannot be prohibited while it is listed as allowed.',
      );
    }
    const checkedOn = this.parseCheckedOn(input.checked_on, now);

    const offer = await this.loadOffer(offerId);
    if (!offer) throw new NotFoundException('Programme not found.');
    assertOfferWritable(tokensFromOffer(this.tokensInput(offer)), access);
    const { key, state, latestOperatorRow } = await this.stateFor(offer);
    if (!key) {
      throw new UnprocessableEntityException(
        'This programme has no partner id, so its rules cannot be recorded.',
      );
    }

    const reading = state.partnerTerms;
    const contradicts =
      input.cashback === 'allowed' && reading?.cashback === 'prohibited';
    const note = input.note?.trim() ?? '';
    if (contradicts && note.length < CONTRADICTION_NOTE_MIN) {
      throw new BadRequestException(
        "The partner's terms read as prohibiting cashback. To record Allowed, add a note with the evidence (for example the account manager's written answer).",
      );
    }

    const previous = state.operator;
    const changed = Boolean(
      previous &&
      (previous.cashback !== input.cashback ||
        !sameMethods(previous.allowed_methods, allowed) ||
        !sameMethods(previous.prohibited_methods, prohibited)),
    );
    const sequence = sequenceOf(latestOperatorRow) + 1;
    const name = offerDisplayName(offer) || null;
    const record = {
      source: key.source,
      programme_id: key.programme_id,
      kind: 'operator' as const,
      sequence,
      allowed_methods: allowed,
      prohibited_methods: prohibited,
      cashback: input.cashback,
      recorded_at: now,
      programme_name: name,
      offer_ref: new Types.ObjectId(String(offer._id)),
      source_url: input.source_url.trim(),
      checked_on: checkedOn,
      note: note || null,
      recorded_by_id: actor.id,
      recorded_by_label: actor.label,
      against_terms_hash: reading?.terms_hash ?? null,
      contradicts_partner_terms: contradicts,
    };
    if (!(await this.append(record))) {
      throw new ConflictException(
        'Someone saved rules for this programme at the same time. Reload the page and try again.',
      );
    }

    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'programme_rules.recorded',
      entity_type: 'offer',
      entity_id: String(offer._id),
      summary: `Recorded programme rules #${sequence}: cashback ${input.cashback}`,
      metadata: {
        ...activityGeoMetadata(
          tokensFromOffer(this.tokensInput(offer)),
          access,
        ),
        source: key.source,
        programme_id: key.programme_id,
        sequence,
        cashback: input.cashback,
        cashback_before: previous?.cashback ?? null,
        allowed_methods: allowed,
        prohibited_methods: prohibited,
        checked_on: input.checked_on,
        changed,
        contradicts_partner_terms: contradicts,
      },
    });

    if (changed) {
      await this.alert({
        reason: 'rules_record_changed',
        source: key.source,
        programme_id: key.programme_id,
        programme_name: name,
        sequence,
        cashback: input.cashback,
        allowed_methods: allowed,
        prohibited_methods: prohibited,
        recorded_at: now,
      });
    }

    return this.view(offer, now);
  }

  // --- partner sync ---

  /**
   * Called after a partner catalogue sync with the terms text it received.
   * Appends a `partner_terms` record for each programme whose text differs
   * from its last record (the first is a silent baseline) and, when enabled,
   * alerts once per changed programme. Never throws: recording terms must
   * never fail or slow the sync's own result.
   */
  async recordPartnerTerms(
    source: string,
    observations: readonly PartnerTermsObservation[],
    now: Date = new Date(),
  ): Promise<PartnerTermsSyncResult> {
    const result: PartnerTermsSyncResult = {
      baseline: 0,
      changed: 0,
      unchanged: 0,
      skipped: 0,
      alerted: 0,
      failed: false,
    };
    const changes: ProgrammeRulesChange[] = [];
    try {
      const byId = new Map<string, PartnerTermsObservation>();
      for (const observation of observations) {
        const id = String(observation.programme_id ?? '').trim();
        if (id) byId.set(id, observation);
      }
      const latest = await this.latestMany(
        source,
        [...byId.keys()],
        'partner_terms',
      );
      for (const [programmeId, observation] of byId) {
        const text =
          typeof observation.text === 'string' ? observation.text : '';
        const previous = latest.get(programmeId);
        if (!previous && !partnerTermsPlainText(text)) {
          result.skipped += 1;
          continue;
        }
        const hash = partnerTermsHash(text);
        if (previous && previous.terms_hash === hash) {
          result.unchanged += 1;
          continue;
        }
        const parsed = parsePartnerTerms(text);
        const sequence = sequenceOf(previous) + 1;
        const name =
          typeof observation.programme_name === 'string' &&
          observation.programme_name.trim()
            ? observation.programme_name.trim().slice(0, 300)
            : null;
        const appended = await this.append({
          source,
          programme_id: programmeId,
          kind: 'partner_terms' as const,
          sequence,
          allowed_methods: parsed.allowed_methods,
          prohibited_methods: parsed.prohibited_methods,
          cashback: parsed.cashback,
          recorded_at: now,
          programme_name: name,
          terms_hash: hash,
          terms_text: partnerTermsTextForRecord(text),
          parse_status: parsed.parse_status,
        });
        if (!appended) {
          // Another run recorded this change first.
          result.unchanged += 1;
          continue;
        }
        if (!previous) {
          result.baseline += 1;
          continue;
        }
        result.changed += 1;
        changes.push({
          reason: 'partner_terms_changed',
          source,
          programme_id: programmeId,
          programme_name: name,
          sequence,
          cashback: parsed.cashback,
          allowed_methods: parsed.allowed_methods,
          prohibited_methods: parsed.prohibited_methods,
          recorded_at: now,
        });
      }
    } catch (error) {
      result.failed = true;
      this.logger.error(
        `Recording ${source} programme terms failed: ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
    }

    for (const change of changes.slice(0, PROGRAMME_RULES_MAX_ALERTS_PER_RUN)) {
      if (await this.alert(change)) result.alerted += 1;
    }
    if (changes.length > PROGRAMME_RULES_MAX_ALERTS_PER_RUN) {
      this.logger.warn(
        `${changes.length - PROGRAMME_RULES_MAX_ALERTS_PER_RUN} more ${source} programme terms changes were recorded without an email; see Brands, Programme rules.`,
      );
    }
    if (result.baseline + result.changed > 0) {
      this.logger.log(
        `${source} programme terms: ${result.baseline} first seen, ${result.changed} changed, ${result.unchanged} unchanged.`,
      );
    }
    return result;
  }

  // --- admin: report of live programmes ---

  /**
   * Read-only: every programme live in the app now (the shared liveness
   * rule), with its rules state. Nothing is switched off; programmes whose
   * rules or terms prohibit cashback are listed first for a person to act on.
   */
  async report(
    access: AdminGeoAccess,
    now: Date = new Date(),
  ): Promise<{
    generated_at: string;
    truncated: boolean;
    counts: ProgrammeRulesReportCounts;
    rows: ProgrammeRulesReportRow[];
  }> {
    const empty = {
      generated_at: now.toISOString(),
      truncated: false,
      counts: {
        live: 0,
        prohibits_cashback: 0,
        no_rules: 0,
        terms_changed: 0,
        recheck_due: 0,
      },
      rows: [],
    };
    if (isEmptyCountryAssignment(access.countrySet)) return empty;
    const filter = {
      ...ACTIVE_OFFER_FILTER,
      ...(countrySetInClause(access.countrySet) ?? {}),
    };
    const offers = (await this.offers
      .find(filter)
      .select(PROGRAMME_RULES_OFFER_FIELDS)
      .sort({ _id: 1 })
      .limit(REPORT_MAX_OFFERS + 1)
      .lean()
      .exec()) as unknown as ProgrammeRulesOfferRow[];
    const truncated = offers.length > REPORT_MAX_OFFERS;
    const live = offers.slice(0, REPORT_MAX_OFFERS);

    const operator = new Map<string, ProgrammeRulesRow>();
    const terms = new Map<string, ProgrammeRulesRow>();
    for (const [source, ids] of programmeIdsBySource(live)) {
      const [ops, partner] = await Promise.all([
        this.latestMany(source, ids, 'operator'),
        this.latestMany(source, ids, 'partner_terms'),
      ]);
      for (const [id, row] of ops) operator.set(`${source}:${id}`, row);
      for (const [id, row] of partner) terms.set(`${source}:${id}`, row);
    }

    const rows = live.map((offer) => {
      const key = programmeKeyOf(offer);
      const id = key ? `${key.source}:${key.programme_id}` : '';
      return programmeRulesReportRow(
        offer,
        key,
        programmeRulesState(offer, operator.get(id), terms.get(id)),
        now,
      );
    });
    return {
      generated_at: now.toISOString(),
      truncated,
      ...sortAndCountReportRows(rows),
    };
  }

  // --- internals ---

  private tokensInput(offer: ProgrammeRulesOfferRow) {
    return {
      countries_iso: Array.isArray(offer.countries_iso)
        ? offer.countries_iso.filter(
            (code): code is string => typeof code === 'string',
          )
        : null,
      countries: typeof offer.countries === 'string' ? offer.countries : null,
    };
  }

  private async loadOffer(
    offerId: unknown,
  ): Promise<ProgrammeRulesOfferRow | null> {
    const id = String(offerId ?? '');
    if (!Types.ObjectId.isValid(id)) return null;
    return (await this.offers
      .findById(id)
      .select(PROGRAMME_RULES_OFFER_FIELDS)
      .lean()
      .exec()) as unknown as ProgrammeRulesOfferRow | null;
  }

  private async stateFor(offer: ProgrammeRulesOfferRow): Promise<{
    key: ProgrammeKey | null;
    state: ProgrammeRulesState;
    latestOperatorRow: ProgrammeRulesRow | null;
    latestTermsRow: ProgrammeRulesRow | null;
  }> {
    const key = programmeKeyOf(offer);
    const [latestOperatorRow, latestTermsRow] = key
      ? await Promise.all([
          this.latest(key, 'operator'),
          this.latest(key, 'partner_terms'),
        ])
      : [null, null];
    return {
      key,
      state: programmeRulesState(offer, latestOperatorRow, latestTermsRow),
      latestOperatorRow,
      latestTermsRow,
    };
  }

  private async latest(
    key: ProgrammeKey,
    kind: ProgrammeRulesKind,
  ): Promise<ProgrammeRulesRow | null> {
    return (await this.records
      .findOne({ source: key.source, programme_id: key.programme_id, kind })
      .sort({ sequence: -1, recorded_at: -1, _id: -1 })
      .lean()
      .exec()) as ProgrammeRulesRow | null;
  }

  private async latestMany(
    source: string,
    programmeIds: readonly string[],
    kind: ProgrammeRulesKind,
  ): Promise<Map<string, ProgrammeRulesRow>> {
    const rows: ProgrammeRulesRow[] = [];
    for (const chunk of chunks(programmeIds, IN_CHUNK)) {
      rows.push(
        ...((await this.records
          .find({
            source,
            kind,
            programme_id: mongoose.trusted({ $in: chunk }),
          })
          .sort({ programme_id: 1, sequence: -1 })
          .lean()
          .exec()) as ProgrammeRulesRow[]),
      );
    }
    return latestBySequence(rows);
  }

  /** True when appended; false when that sequence already exists. */
  private async append(record: Record<string, unknown>): Promise<boolean> {
    try {
      await this.records.create(record);
      return true;
    } catch (error) {
      if (isDuplicateKey(error)) return false;
      throw error;
    }
  }

  private async alert(change: ProgrammeRulesChange): Promise<boolean> {
    if (!isProgrammeRulesAlertEnabled()) return false;
    const result = await this.opsAlerts.dispatch({
      event: 'ops.affiliate.programme_rules_changed',
      occurrenceId: programmeRulesOccurrenceId(change),
      vars: programmeRulesAlertVars(change),
    });
    return result.status === 'sent';
  }

  private parseCheckedOn(raw: string, now: Date): Date {
    const value = typeof raw === 'string' ? raw.trim() : '';
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    const date = match
      ? new Date(
          Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
        )
      : null;
    if (
      !date ||
      date.toISOString().slice(0, 10) !== value ||
      date.getTime() < EARLIEST_CHECK ||
      value > bangkokToday(now)
    ) {
      throw new BadRequestException(
        'Enter the day you checked the partner terms (not in the future).',
      );
    }
    return date;
  }

  private async view(offer: ProgrammeRulesOfferRow, now: Date) {
    const { key, state, latestTermsRow } = await this.stateFor(offer);
    const block = programmeRulesGoLiveBlock(state);
    const history = key
      ? ((await this.records
          .find({ source: key.source, programme_id: key.programme_id })
          .sort({ recorded_at: -1, sequence: -1 })
          .limit(HISTORY_LIMIT)
          .lean()
          .exec()) as ProgrammeRulesRow[])
      : [];
    const termsText =
      latestTermsRow && typeof latestTermsRow.terms_text === 'string'
        ? latestTermsRow.terms_text
        : partnerTermsTextForRecord(storedPartnerTermsText(offer));
    return {
      offer: {
        id: String(offer._id),
        name: offerDisplayName(offer),
        source: key?.source ?? null,
        programme_id: key?.programme_id ?? null,
        cashback_allowed:
          typeof offer.cashback_allowed === 'boolean'
            ? offer.cashback_allowed
            : null,
      },
      status: programmeRulesStatus(state, now),
      block,
      current: state.operator
        ? {
            ...state.operator,
            checked_on: state.operator.checked_on.toISOString().slice(0, 10),
            recorded_at: state.operator.recorded_at.toISOString(),
          }
        : null,
      partner_terms: state.partnerTerms
        ? {
            ...state.partnerTerms,
            seen_at: state.partnerTerms.seen_at?.toISOString() ?? null,
            text: termsText,
          }
        : null,
      history: history.map((row) => ({
        kind: row.kind === 'operator' ? 'operator' : 'partner_terms',
        sequence: sequenceOf(row),
        cashback: row.cashback,
        allowed_methods: Array.isArray(row.allowed_methods)
          ? row.allowed_methods
          : [],
        prohibited_methods: Array.isArray(row.prohibited_methods)
          ? row.prohibited_methods
          : [],
        recorded_at:
          row.recorded_at instanceof Date
            ? row.recorded_at.toISOString()
            : null,
        checked_on:
          row.checked_on instanceof Date
            ? row.checked_on.toISOString().slice(0, 10)
            : null,
        source_url: typeof row.source_url === 'string' ? row.source_url : null,
        note: typeof row.note === 'string' ? row.note : null,
        recorded_by_label:
          typeof row.recorded_by_label === 'string'
            ? row.recorded_by_label
            : null,
        contradicts_partner_terms: row.contradicts_partner_terms === true,
      })),
      methods: PROMOTION_METHODS,
      recheck_after_days: PROGRAMME_RULES_RECHECK_AFTER_DAYS,
    };
  }
}
