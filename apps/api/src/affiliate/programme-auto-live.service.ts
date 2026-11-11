import { HttpException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AFFILIATE_MEMBER_TAG_UNAVAILABLE_CODE,
  goLiveLinkCanCarryMemberTag,
} from 'src/affiliate/member-tag';
import { projectBrandPresentation } from 'src/brand/brand-presentation';
import { Brand } from 'src/brand/schemas/brand.schema';
import { hasMemberRate, MEMBER_RATE_MISSING } from 'src/offer/member-rate-rule';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';
import { Offer } from 'src/offer/schemas/offer.schema';
import { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';

import { involveTermsAllowCashback } from './programme-intake-rules';

const PROGRAMME_AUTO_LIVE_ENV = 'PROGRAMME_AUTO_LIVE_ENABLED';
export type ProgrammeAutoLiveMode = 'off' | 'dry-run' | 'apply';

/**
 * Fail-closed. Only the literal `dry-run` reports without writing. Only the
 * literal `1` writes. Unset, `0`, `true` and any other value keep it off.
 */
export function programmeAutoLiveMode(
  raw: string | undefined = process.env[PROGRAMME_AUTO_LIVE_ENV],
): ProgrammeAutoLiveMode {
  if (raw === 'dry-run') return 'dry-run';
  if (raw === '1') return 'apply';
  return 'off';
}

const AUTO_LIVE_MAX_PER_RUN = 20;

const AUTO_LIVE_ACTOR = {
  type: 'system' as const,
  id: 'programme-auto-live:involve',
  label: 'Programme auto-live',
};

/** As the sync made it, never reviewed by a person. `null` matches a missing field. */
const WAITING_ROW = {
  source: 'involve',
  sync_mode: 'managed',
  status: 'pending_review',
  disabled: true,
  reviewed_at: null,
} as const;

/** Brand-integration writes that approve or un-approve without stamping reviewed_at. */
const PERSON_DECISION_ACTIONS = [
  'brand.integration.attached',
  'brand.integration.updated',
];
/** The entity type BrandService.integrationActivity files them under (brand.service.ts:572). */
const PERSON_DECISION_ENTITY_TYPE = 'affiliate_integration';
const CANDIDATE_FIELDS =
  '_id source offer_id brand_id cashback_allowed partner_availability tracking_link commission_store product_type';
const BRAND_LOGO_FIELDS =
  '_id disabled logo logo_asset logo_circle logo_circle_asset banner banner_asset';

export type ProgrammeAutoLiveReport = {
  mode: ProgrammeAutoLiveMode;
  candidates: number;
  /** Dry-run only: ids the step would take live. Empty in apply mode. */
  wouldGoLive: number[];
  /** Apply mode only: ids the compare-and-set write took live. Empty in dry-run. */
  wentLive: number[];
  /** Live (or would-go-live) ids that passed the rules gate on partner terms alone. */
  viaPartnerTerms: number[];
  /**
   * Live (or would-go-live) ids whose feed row did not carry both partner
   * statuses. After slice 2b the Involve provider stamps the sync filter onto
   * the auto-live copy, so a normal sync leaves this empty.
   */
  approvalUnchecked: number[];
  kept: { offerId: number; why: string }[];
};

type Candidate = {
  _id: Types.ObjectId;
  source?: unknown;
  offer_id?: unknown;
  brand_id?: Types.ObjectId | null;
  cashback_allowed?: unknown;
  partner_availability?: unknown;
  tracking_link?: unknown;
  commission_store?: unknown;
  product_type?: unknown;
};

type BrandLogoRow = { _id: Types.ObjectId; disabled?: boolean } & Record<
  string,
  unknown
>;

/**
 * #3884 slice 2: a waiting Involve programme goes live by itself once the
 * partner approved it, the partner's terms allow cashback, it is attached to a
 * brand that is on and shows a logo, and it passes every go-live gate.
 *
 * Owner rule (22 Oct 2026): "The API provides the cashback rule, so no action
 * from anyone." Text the sync cannot read stays with the admin's manual flow.
 * Founder rule (28 Oct 2026): a programme goes live only once it is attached to
 * a brand that has a logo, so members never see an unbranded shop card.
 *
 * Modes: off (default) reads nothing; `dry-run` logs only; `1` compare-and-sets
 * waiting rows to approved + on. A person's own approve path is unchanged. The
 * write never stamps `reviewed_at` and never files `brand.integration.*`, so a
 * later person decision still wins.
 */
@Injectable()
export class ProgrammeAutoLiveService {
  private readonly logger = new Logger(ProgrammeAutoLiveService.name);

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
    private readonly programmeRules: ProgrammeRulesService,
    private readonly adminActivity: AdminActivityService,
  ) {}

  /**
   * Runs after each Involve sync with the rows that sync fetched. Off reads
   * nothing and logs nothing. Never throws: a failure is logged and the sync's
   * own result stands.
   */
  async goLiveApprovedInvolve(
    feedRows: readonly unknown[],
  ): Promise<ProgrammeAutoLiveReport> {
    const report: ProgrammeAutoLiveReport = {
      mode: programmeAutoLiveMode(),
      candidates: 0,
      wouldGoLive: [],
      wentLive: [],
      viaPartnerTerms: [],
      approvalUnchecked: [],
      kept: [],
    };
    if (report.mode === 'off') return report;
    try {
      await this.run(feedRows, report);
      this.logSummary(report);
    } catch (error) {
      this.logger.error(`Programme auto-live failed: ${errorMessage(error)}`);
    }
    return report;
  }

  private async run(
    feedRows: readonly unknown[],
    report: ProgrammeAutoLiveReport,
  ): Promise<void> {
    const feed = feedById(feedRows);
    if (feed.size === 0) return;
    const rows = (await this.offerModel
      .find({
        ...WAITING_ROW,
        offer_id: mongoose.trusted({ $in: [...feed.keys()] }),
      } as never)
      .select(CANDIDATE_FIELDS)
      .sort({ _id: 1 })
      .lean()
      .exec()) as unknown as Candidate[];
    report.candidates = rows.length;
    if (rows.length === 0) return;
    const brands = await this.loadBrands(rows);
    for (const row of rows) {
      const offerId = Number(row.offer_id);
      const gate = await this.check(row, feed.get(offerId), brands);
      if (gate.why !== null) {
        report.kept.push({ offerId, why: gate.why });
        continue;
      }
      const taken =
        report.mode === 'apply'
          ? report.wentLive.length
          : report.wouldGoLive.length;
      if (taken >= AUTO_LIVE_MAX_PER_RUN) {
        report.kept.push({ offerId, why: 'run_cap' });
        continue;
      }
      if (report.mode === 'dry-run') {
        report.wouldGoLive.push(offerId);
        if (gate.viaPartnerTerms) report.viaPartnerTerms.push(offerId);
        if (!gate.statusCarried) report.approvalUnchecked.push(offerId);
        continue;
      }
      const applied = await this.applyLive(row, offerId, gate);
      if (applied !== null) {
        report.kept.push({ offerId, why: applied });
        continue;
      }
      report.wentLive.push(offerId);
      if (gate.viaPartnerTerms) report.viaPartnerTerms.push(offerId);
      if (!gate.statusCarried) report.approvalUnchecked.push(offerId);
    }
  }

  /**
   * Compare-and-set a still-waiting row to approved + on. Returns a keep
   * reason when the write did not land; null when it did. Never throws.
   */
  private async applyLive(
    row: Candidate,
    offerId: number,
    gate: { viaPartnerTerms: boolean; statusCarried: boolean },
  ): Promise<string | null> {
    let matched = false;
    try {
      const result = await this.offerModel.updateOne(
        { _id: row._id, ...WAITING_ROW } as never,
        { $set: { status: 'approved', disabled: false } },
      );
      matched = (result?.matchedCount ?? 0) > 0;
    } catch (error) {
      this.logger.warn(
        `Programme auto-live could not take ${offerId} live: ${errorMessage(error)}`,
      );
      return 'write_failed';
    }
    if (!matched) return 'changed_meanwhile';
    try {
      await this.adminActivity.append({
        actor_type: AUTO_LIVE_ACTOR.type,
        actor_id: AUTO_LIVE_ACTOR.id,
        actor_label: AUTO_LIVE_ACTOR.label,
        action: 'programme.auto_live.applied',
        entity_type: 'offer',
        entity_id: String(row._id),
        summary: 'Took waiting programme live after partner approval',
        metadata: {
          offer_id: offerId,
          via_partner_terms: gate.viaPartnerTerms,
          approval_unchecked: !gate.statusCarried,
        },
      });
    } catch (error) {
      // The row is already live; do not roll it back for an audit miss.
      this.logger.warn(
        `Programme auto-live wrote ${offerId} live but could not audit: ${errorMessage(error)}`,
      );
    }
    return null;
  }

  /** The first failing check's reason, or null when the row passes every check. */
  private async check(
    row: Candidate,
    feedRow: Record<string, unknown> | undefined,
    brands: ReadonlyMap<string, BrandLogoRow>,
  ): Promise<{
    why: string | null;
    viaPartnerTerms: boolean;
    statusCarried: boolean;
  }> {
    const keep = (why: string) => ({
      why,
      viaPartnerTerms: false,
      statusCarried: false,
    });
    if (
      !feedRow ||
      !statusIs(feedRow.application_status, 'approved') ||
      !statusIs(feedRow.offer_status, 'active')
    ) {
      return keep('partner_not_approved');
    }
    // Involve's list rows carry no status today (see loadOfferIndex), so statusIs passes them without a check.
    const statusCarried =
      typeof feedRow.application_status === 'string' &&
      typeof feedRow.offer_status === 'string';
    if (row.cashback_allowed !== true) return keep('cashback_not_yes');
    if (!involveTermsAllowCashback(feedRow.description)) {
      return keep('terms_not_clean');
    }
    if (row.partner_availability === 'unavailable') {
      return keep('partner_hidden');
    }
    if (!row.brand_id) return keep('no_brand');
    if (!safeTrackingUrlOrNull(row.tracking_link)) return keep('link_unsafe');
    if (!goLiveLinkCanCarryMemberTag(row)) {
      return keep(AFFILIATE_MEMBER_TAG_UNAVAILABLE_CODE);
    }
    if (!hasMemberRate(row)) return keep(MEMBER_RATE_MISSING);
    const brand = brands.get(String(row.brand_id));
    if (!brand || brand.disabled === true) return keep('brand_missing');
    if (!projectBrandPresentation(brand as unknown as Brand).logo) {
      return keep('brand_no_logo');
    }
    try {
      const history = await this.adminActivity.listEntityHistory({
        entity_type: PERSON_DECISION_ENTITY_TYPE,
        entity_id: String(row._id),
        actions: PERSON_DECISION_ACTIONS,
        limit: 1,
      });
      if (history.total > 0) return keep('person_decided');
    } catch {
      return keep('person_check_failed');
    }
    try {
      const { viaPartnerTerms } =
        await this.programmeRules.assertAutoLiveAllowed(row._id);
      return { why: null, viaPartnerTerms, statusCarried };
    } catch (error) {
      return keep(conflictCode(error) ?? 'PROGRAMME_RULES_UNREADABLE');
    }
  }

  /** One batched read of the candidates' brands, with no query when none has an id. */
  private async loadBrands(
    rows: readonly Candidate[],
  ): Promise<ReadonlyMap<string, BrandLogoRow>> {
    const brands = new Map<string, BrandLogoRow>();
    const ids = [
      ...new Set(
        rows
          .map((row) => (row.brand_id ? String(row.brand_id) : ''))
          .filter((id) => Types.ObjectId.isValid(id)),
      ),
    ];
    if (ids.length === 0) return brands;
    const found = (await this.brandModel
      .find({ _id: mongoose.trusted({ $in: ids }) } as never)
      .select(BRAND_LOGO_FIELDS)
      .lean()
      .exec()) as unknown as BrandLogoRow[];
    for (const brand of found) brands.set(String(brand._id), brand);
    return brands;
  }

  /** Two lines: the counts, then the offer ids. Counts and ids only, never member data. */
  private logSummary(report: ProgrammeAutoLiveReport): void {
    const reasons = new Map<string, number[]>();
    for (const { offerId, why } of report.kept) {
      reasons.set(why, [...(reasons.get(why) ?? []), offerId]);
    }
    const counts = [...reasons]
      .map(([why, ids]) => `${why}=${ids.length}`)
      .join(' ');
    const liveCount =
      report.mode === 'apply'
        ? report.wentLive.length
        : report.wouldGoLive.length;
    const liveKey = report.mode === 'apply' ? 'went_live' : 'would_go_live';
    this.logger.log(
      `Programme auto-live (involve, ${report.mode}): candidates=${report.candidates} ${liveKey}=${liveCount} via_partner_terms=${report.viaPartnerTerms.length} approval_unchecked=${report.approvalUnchecked.length} kept=${report.kept.length}${counts ? ` (${counts})` : ''}`,
    );
    if (
      report.wouldGoLive.length === 0 &&
      report.wentLive.length === 0 &&
      report.kept.length === 0
    ) {
      return;
    }
    const liveIds =
      report.mode === 'apply' ? report.wentLive : report.wouldGoLive;
    const keptIds = [...reasons]
      .map(([why, ids]) => ` ${why}=${idList(ids)}`)
      .join('');
    this.logger.log(
      `Programme auto-live (involve, ${report.mode}) offer ids: ${liveKey}=${idList(liveIds)} via_partner_terms=${idList(report.viaPartnerTerms)}${keptIds}`,
    );
  }
}

/** Feed rows keyed by the partner offer id: safe positive integers only; the first row for an id wins. */
function feedById(
  rows: readonly unknown[],
): Map<number, Record<string, unknown>> {
  const out = new Map<number, Record<string, unknown>>();
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    const offerId = Number(row.offer_id);
    if (!Number.isSafeInteger(offerId) || offerId <= 0 || out.has(offerId)) {
      continue;
    }
    out.set(offerId, row);
  }
  return out;
}

/** A status the row carries must say `expected`. A row that carries no status is not refused on it. */
function statusIs(value: unknown, expected: string): boolean {
  return typeof value !== 'string' || value.trim().toLowerCase() === expected;
}

/** The string `code` in an HttpException's object body, else null. */
function conflictCode(error: unknown): string | null {
  if (!(error instanceof HttpException)) return null;
  const body = error.getResponse();
  if (!body || typeof body !== 'object') return null;
  const code = (body as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `[a,b]`, at most 50 ids, then `,+N` for the rest. */
function idList(ids: readonly number[]): string {
  const more = ids.length > 50 ? `,+${ids.length - 50}` : '';
  return `[${ids.slice(0, 50).join(',')}${more}]`;
}
