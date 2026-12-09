/**
 * #4968: clear the stored copies of a category's terms, once, so those brands
 * follow the category, without changing the words any member reads.
 *
 * Why. Until #4968 the admin's Terms editor saved a copy of the category's
 * terms on the brand (`custom_terms`) when an admin picked a "Category
 * template" or kept "The brand's category". The app shows a brand's stored
 * text before any category terms, so a later edit on Terms by category (page
 * 38) never reached those brands. Founder decision (1 Nov 2026): follow the
 * category, and clear the unedited copies once, after a dry run and his go.
 *
 * What it clears. A brand not on custom terms whose stored text is, apart from
 * surrounding space and Windows line ends, exactly the category terms the
 * member app shows once the text is gone (`memberShownCategoryTerms`: the
 * English text when the category has one, else the first language with text,
 * never the extra terms). So a cleared brand shows members the same words in
 * the same order, as the app's list of lines. Its category is the one it
 * picked, else its own (brand-category label, else partner feed category, the
 * first active category of that name in display order: the rule the shop page
 * follows, src/offer/category-terms.ts). Everything else is kept and listed:
 * - `renders_differently`: a copy the admin made (`matched=<language>/<form>`)
 *   that the app would show differently once cleared: in another language
 *   (`app_shows=<language>`), or without its extra terms. Clearing it would
 *   change what members read, so it stays.
 * - `own_text`: the text differs, so it is the brand's own terms. This
 *   includes a copy taken before the category's terms were last edited; the
 *   script cannot tell it from an edit, so it stays.
 * - `custom`, `no_category`, `category_not_active`, `no_category_terms`.
 * Disabled and hidden brands are included: they show the same text when they
 * return.
 *
 * Run in the api container over `railway ssh`. The dry run is the default and
 * writes nothing; it never prints a brand's text, and it ends with the plan
 * digest the apply must name:
 *
 *   cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/clear-category-terms-copies.ts
 *   cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/clear-category-terms-copies.ts --apply --confirm-target=<hosts>/<database> --expect-plan=<digest>
 *
 * The apply writes nothing unless the plan it reads is exactly the one the dry
 * run printed: the same brands, texts, picks and category terms. Each clear is
 * one MongoDB transaction: it re-reads the category's terms, saves a backup
 * row (`offer_terms_copy_backups_4968`) and an `admin_activity_events` row
 * (Brand change history: "Changed terms on ..."), then makes one guarded
 * `updateOne` that lands only while the brand still has the same pick, the
 * same text and (for a brand on its own category) the same category label and
 * partner category. A brand or category changed since the read is left as it
 * is, with nothing saved for it, and a re-run clears nothing new.
 * Transactions need a replica set (production has one); without one the first
 * write fails and nothing is written.
 *
 * Undo, per run: the apply prints its run id. The restore puts each backed-up
 * text back, in its own transaction with its own activity row, only while the
 * brand still has no text and the same pick; a brand edited since is listed
 * and left alone. Dry run first:
 *
 *   cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/clear-category-terms-copies.ts --restore=<run id>
 *   cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/clear-category-terms-copies.ts --restore=<run id> --apply --confirm-target=<hosts>/<database>
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { MongoClient, type ClientSession, type ObjectId } from 'mongodb';
import type { Pool, PoolClient } from 'pg';
import {
  brandIdOf,
  offerProgrammeActivityMetadata,
  programmeDisplayName,
  summarizeOfferProgrammeChanges,
} from '../src/admin/activity/offer-programme-activity';
import { compareCategoriesByDisplayOrder } from '../src/offer/category-display-order';
import {
  CUSTOM_TERMS_CATEGORY_ID,
  categoryTermsCopyMatch,
  memberShownCategoryTerms,
  ownTermsCategoryName,
  pickedTermsCategoryId,
  sameTermsAsShown,
  type CategoryTermsContent,
  type CategoryTermsCopyMatch,
} from '../src/offer/category-terms';
import { countriesToIso2Tokens, toIso2Server } from '../src/utils/country';
import {
  isPostgresScriptStore,
  openScriptPgPool,
  pgAsDate,
  pgAsNumber,
  pgNewHexId,
  pgScriptTable,
  redactPostgresSecrets,
} from './pg-script-pool';
import { describeMongoTarget, redactSecrets } from './read-only-audit-cli';

/** Brands with stored text that are not on custom terms. */
export const TERMS_COPY_CANDIDATE_FILTER = {
  policy_category_id: { $ne: CUSTOM_TERMS_CATEGORY_ID },
  custom_terms: { $regex: '\\S' },
};

/** One row per cleared brand: the undo record of a run (`--restore`). */
export const TERMS_COPY_BACKUP_COLLECTION = 'offer_terms_copy_backups_4968';

/** The category lists' active filter (`OfferService.activeCategoryFilter`). */
const ACTIVE_CATEGORY_FILTER = {
  $or: [
    { lifecycle_status: 'active' },
    { lifecycle_status: { $exists: false } },
  ],
};

/** The actor every activity row of this script names. */
const TERMS_COPY_ACTOR = {
  id: 'script:clear-category-terms-copies',
  label: 'Terms copy cleanup (#4968)',
} as const;

export type TermsCopyRow = {
  _id: ObjectId | string;
  offer_id?: number | null;
  source?: string | null;
  offer_name?: string | null;
  offer_name_display?: string | null;
  brand_id?: unknown;
  countries?: string | null;
  countries_iso?: string[] | null;
  policy_category_id?: string | ObjectId | null;
  custom_terms: string;
  categories?: string | null;
  offer_display_tags?: { brand_category_label?: string | null } | null;
};

export type TermsCategoryRow = {
  _id: ObjectId | string;
  name?: string | null;
  sort_order?: number | null;
  createdAt?: Date | null;
};

export type TermsPolicyRow = {
  category_id: ObjectId | string;
  terms?: CategoryTermsContent;
};

export type TermsCopyKeepReason =
  | 'custom'
  | 'no_category'
  | 'category_not_active'
  | 'no_category_terms'
  | 'renders_differently'
  | 'own_text';

export type TermsCopyDecision =
  | {
      kind: 'clear';
      row: TermsCopyRow;
      categoryId: string;
      /** The category `_id` as stored, to re-read its terms before the write. */
      categoryKey: ObjectId | string;
      categoryName: string;
      via: 'picked' | 'own_category';
      match: CategoryTermsCopyMatch;
      /** What members read once the text is gone: the copy's own words. */
      shownText: string;
    }
  | {
      kind: 'keep';
      row: TermsCopyRow;
      why: TermsCopyKeepReason;
      categoryId: string | null;
      /**
       * `renders_differently` only: the copy it is, and the language the app
       * shows instead (`null`: the app shows no category text).
       */
      match?: CategoryTermsCopyMatch;
      appShows?: string | null;
    };

/** The undo record of one clear, saved in the same transaction as the write. */
export type TermsCopyBackupRow = {
  _id?: ObjectId | string;
  run_id: string;
  offer_object_id: ObjectId | string;
  offer_id: number | null;
  offer_name: string | null;
  offer_name_display: string | null;
  brand_id: unknown;
  countries: string | null;
  countries_iso: string[] | null;
  policy_category_id: string | ObjectId | null;
  custom_terms: string;
  category_id: string;
  via: 'picked' | 'own_category';
  cleared_at: Date;
  restored_at?: Date;
  restore_run_id?: string;
};

type SessionOption = { session?: ClientSession };

export type TermsCopyCleanupCollections = {
  offers: {
    find(
      filter: Record<string, unknown>,
      options: { projection: Record<string, 1> },
    ): { toArray(): Promise<TermsCopyRow[]> };
    updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      options?: SessionOption,
    ): Promise<{ modifiedCount: number }>;
  };
  categories: {
    find(
      filter: Record<string, unknown>,
      options: { projection: Record<string, 1> },
    ): { toArray(): Promise<TermsCategoryRow[]> };
  };
  policies: {
    find(
      filter: Record<string, unknown>,
      options: { projection: Record<string, 1> },
    ): { toArray(): Promise<TermsPolicyRow[]> };
    findOne(
      filter: Record<string, unknown>,
      options: { projection: Record<string, 1> } & SessionOption,
    ): Promise<TermsPolicyRow | null>;
  };
  backups: {
    find(filter: Record<string, unknown>): {
      toArray(): Promise<TermsCopyBackupRow[]>;
    };
    insertOne(
      doc: TermsCopyBackupRow,
      options?: SessionOption,
    ): Promise<unknown>;
    updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      options?: SessionOption,
    ): Promise<{ modifiedCount: number }>;
  };
  activity: {
    insertOne(
      doc: Record<string, unknown>,
      options?: SessionOption,
    ): Promise<unknown>;
  };
};

/** Runs `work` in one MongoDB transaction: all of its writes land, or none. */
export type TermsCopyTransaction = (
  work: (session: ClientSession | undefined) => Promise<void>,
) => Promise<void>;

export type TermsCopyCleanupReport = {
  selected: number;
  clearPicked: number;
  clearOwnCategory: number;
  kept: Record<TermsCopyKeepReason, number>;
  changedSinceRead: number;
  applied: boolean;
  planDigest: string;
};

export type TermsCopyRestoreReport = {
  selected: number;
  restored: number;
  changedSinceClear: number;
  applied: boolean;
};

/** Aborts a transaction when the brand or its category changed since the read. */
class TermsCopyChangedSinceRead extends Error {}

const CONFIRM_TARGET_FLAG = '--confirm-target=';
const EXPECT_PLAN_FLAG = '--expect-plan=';
const RESTORE_FLAG = '--restore=';

function flagValue(argv: readonly string[], prefix: string): string | null {
  const flag = argv.find((arg) => arg.startsWith(prefix));
  const value = flag === undefined ? '' : flag.slice(prefix.length).trim();
  return value === '' ? null : value;
}

export function parseTermsCopyCleanupArgs(argv: readonly string[]): {
  apply: boolean;
  confirmTarget: string | null;
  expectPlan: string | null;
  restoreRunId: string | null;
} {
  const apply = argv.includes('--apply') && !argv.includes('--dry-run');
  return {
    apply,
    confirmTarget: apply ? flagValue(argv, CONFIRM_TARGET_FLAG) : null,
    expectPlan: flagValue(argv, EXPECT_PLAN_FLAG),
    restoreRunId: flagValue(argv, RESTORE_FLAG),
  };
}

/** A run id that is safe to paste into a shell: `tc-` and the UTC start time. */
export function termsCopyRunId(now: Date): string {
  return `tc-${now.toISOString().replace(/[-:.]/g, '')}`;
}

function sameName(a: unknown, b: string): boolean {
  return (
    typeof a === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase()
  );
}

/** The category whose terms the brand follows, or why it has none. */
function termsCategoryOf(
  row: TermsCopyRow,
  categories: readonly TermsCategoryRow[],
):
  | { category: TermsCategoryRow; via: 'picked' | 'own_category' }
  | {
      why: 'custom' | 'no_category' | 'category_not_active';
      id: string | null;
    } {
  const picked = pickedTermsCategoryId(row);
  if (picked === CUSTOM_TERMS_CATEGORY_ID) return { why: 'custom', id: null };
  if (picked) {
    const category = categories.find((c) => String(c._id) === picked);
    return category
      ? { category, via: 'picked' }
      : { why: 'category_not_active', id: picked };
  }
  const name = ownTermsCategoryName(row);
  const [first] = name
    ? categories
        .filter((c) => sameName(c.name, name))
        .sort(compareCategoriesByDisplayOrder)
    : [];
  return first
    ? { category: first, via: 'own_category' }
    : { why: 'no_category', id: null };
}

export function planTermsCopyCleanup(
  rows: readonly TermsCopyRow[],
  categories: readonly TermsCategoryRow[],
  policies: readonly TermsPolicyRow[],
): TermsCopyDecision[] {
  const termsByCategory = new Map(
    policies.map((policy) => [String(policy.category_id), policy.terms]),
  );
  return rows.map((row): TermsCopyDecision => {
    const found = termsCategoryOf(row, categories);
    if ('why' in found) {
      return { kind: 'keep', row, why: found.why, categoryId: found.id };
    }
    const categoryId = String(found.category._id);
    const terms = termsByCategory.get(categoryId);
    const hasTerms = Object.values(terms?.translations ?? {}).some(
      (text) => typeof text === 'string' && text.trim() !== '',
    );
    if (!hasTerms) {
      return { kind: 'keep', row, why: 'no_category_terms', categoryId };
    }
    // #4968 H1: clear only text members would read word for word afterwards.
    const shown = memberShownCategoryTerms(terms);
    if (shown !== null && sameTermsAsShown(row.custom_terms, shown)) {
      return {
        kind: 'clear',
        row,
        categoryId,
        categoryKey: found.category._id,
        categoryName: String(found.category.name ?? '').trim(),
        via: found.via,
        match: { locale: shown.locale, form: 'base' },
        shownText: shown.text,
      };
    }
    const match = categoryTermsCopyMatch(row.custom_terms, terms);
    if (match) {
      return {
        kind: 'keep',
        row,
        why: 'renders_differently',
        categoryId,
        match,
        appShows: shown?.locale ?? null,
      };
    }
    return { kind: 'keep', row, why: 'own_text', categoryId };
  });
}

/**
 * The plan's fingerprint: each brand it would clear, with its pick, its text,
 * its category and the text members would then read, in `_id` order. The dry
 * run prints it and the apply must name it (`--expect-plan`), so the apply
 * writes only the plan that was reviewed. The texts are hashed, never printed.
 */
export function termsCopyPlanDigest(
  decisions: readonly TermsCopyDecision[],
): string {
  const clears = decisions
    .filter(
      (decision): decision is Extract<TermsCopyDecision, { kind: 'clear' }> =>
        decision.kind === 'clear',
    )
    .map((decision) => [
      String(decision.row._id),
      decision.row.policy_category_id == null
        ? null
        : String(decision.row.policy_category_id),
      decision.row.custom_terms,
      decision.categoryId,
      decision.shownText,
    ])
    .sort((a, b) =>
      String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0,
    );
  return createHash('sha256').update(JSON.stringify(clears)).digest('hex');
}

export function termsCopyClearUpdate(
  decision: Extract<TermsCopyDecision, { kind: 'clear' }>,
): { filter: Record<string, unknown>; update: Record<string, unknown> } {
  const { row } = decision;
  return {
    filter: {
      _id: row._id,
      policy_category_id: row.policy_category_id ?? null,
      custom_terms: row.custom_terms,
      ...(decision.via === 'own_category'
        ? {
            categories: row.categories ?? null,
            'offer_display_tags.brand_category_label':
              row.offer_display_tags?.brand_category_label ?? null,
          }
        : {}),
    },
    update: { $set: { custom_terms: '' } },
  };
}

/** The brand fields an activity row names. */
export type TermsCopyAuditSubject = {
  _id: ObjectId | string;
  offer_name?: string | null;
  offer_name_display?: string | null;
  brand_id?: unknown;
  countries?: string | null;
  countries_iso?: string[] | null;
};

/**
 * `metadata.market` as the admin's own save writes it (`activityGeoMetadata`
 * over `tokensFromOffer`, src/admin/scope/admin-geo-scope.ts), so country
 * teams see the row in the brand's history.
 */
function activityMarket(
  subject: TermsCopyAuditSubject,
): Record<string, unknown> {
  const tokens = subject.countries_iso?.length
    ? subject.countries_iso
    : countriesToIso2Tokens(subject.countries ?? null);
  const codes = [
    ...new Set(
      tokens
        .map((token) => toIso2Server(token))
        .filter(
          (code) =>
            Boolean(code) && code !== 'INTERNATIONAL' && code !== 'GLOBAL',
        ),
    ),
  ];
  if (codes.length === 1) return { market: codes[0] };
  return codes.length > 1 ? { market: codes } : {};
}

/**
 * The `admin_activity_events` row of one clear or restore: the row an admin's
 * terms save writes (`offer.updated`, Brand change history), with this script
 * as the actor and the run in the metadata.
 */
export function termsCopyActivityRow(input: {
  subject: TermsCopyAuditSubject;
  from: string;
  to: string;
  runId: string;
  categoryId: string;
  now: Date;
}): Record<string, unknown> {
  const { subject } = input;
  const changes = [{ field: 'custom_terms', from: input.from, to: input.to }];
  return {
    occurred_at: input.now,
    actor_type: 'system',
    actor_id: TERMS_COPY_ACTOR.id,
    actor_label: TERMS_COPY_ACTOR.label,
    action: 'offer.updated',
    entity_type: 'offer',
    entity_id: String(subject._id),
    summary: summarizeOfferProgrammeChanges({
      program: programmeDisplayName(subject),
      changes,
    }),
    metadata: {
      ...activityMarket(subject),
      scope_kind: 'hq',
      ...offerProgrammeActivityMetadata({
        brandId: brandIdOf(subject),
        changes,
        extra: {
          run_id: input.runId,
          script: 'clear-category-terms-copies',
          category_id: input.categoryId,
        },
      }),
    },
  };
}

function termsCopyBackupRow(
  decision: Extract<TermsCopyDecision, { kind: 'clear' }>,
  runId: string,
  now: Date,
): TermsCopyBackupRow {
  const { row } = decision;
  return {
    run_id: runId,
    offer_object_id: row._id,
    offer_id: row.offer_id ?? null,
    offer_name: row.offer_name ?? null,
    offer_name_display: row.offer_name_display ?? null,
    brand_id: row.brand_id ?? null,
    countries: row.countries ?? null,
    countries_iso: row.countries_iso ?? null,
    policy_category_id: row.policy_category_id ?? null,
    custom_terms: row.custom_terms,
    category_id: decision.categoryId,
    via: decision.via,
    cleared_at: now,
  };
}

export function assertApplyTarget(
  uri: string,
  confirmTarget: string | null,
): string {
  const target = describeMongoTarget(uri);
  if (!target) {
    throw new Error('MONGO_URI could not be read safely; refusing to apply.');
  }
  if (!target.database) {
    throw new Error(
      'Apply requires MONGO_URI to name its database explicitly.',
    );
  }
  const label = `${target.hosts.join(',')}/${target.database}`;
  if (confirmTarget !== label) {
    throw new Error(`Apply requires --confirm-target=${label}.`);
  }
  return label;
}

function orDash(value: unknown): string {
  return value === null || value === undefined || value === ''
    ? '-'
    : String(value);
}

function brandName(row: TermsCopyRow): string {
  for (const candidate of [row.offer_name_display, row.offer_name]) {
    const trimmed = candidate?.trim();
    if (trimmed) return trimmed;
  }
  return String(row.offer_id ?? row._id);
}

function describeDecision(decision: TermsCopyDecision): string {
  const { row } = decision;
  let head: string;
  if (decision.kind === 'clear') {
    head = `CLEAR ${String(row._id)} via=${decision.via} category=${decision.categoryId} ${JSON.stringify(decision.categoryName)} matched=${decision.match.locale}/${decision.match.form} members_see=same_text`;
  } else if (decision.match) {
    head = `KEEP ${decision.why} ${String(row._id)} category=${orDash(decision.categoryId)} matched=${decision.match.locale}/${decision.match.form} app_shows=${orDash(decision.appShows)}`;
  } else {
    head = `KEEP ${decision.why} ${String(row._id)} category=${orDash(decision.categoryId)}`;
  }
  return [
    head,
    `offer_id=${orDash(row.offer_id)}`,
    `source=${orDash(row.source)}`,
    `text_length=${row.custom_terms.length}`,
    `name=${JSON.stringify(brandName(row))}`,
  ].join(' ');
}

/**
 * One clear in one transaction: the category's terms are re-read, then the
 * backup row and the activity row are saved, then the guarded write. False,
 * with nothing saved, when the brand or the category's terms changed since
 * the read.
 */
async function applyTermsCopyClear(
  decision: Extract<TermsCopyDecision, { kind: 'clear' }>,
  input: {
    collections: TermsCopyCleanupCollections;
    runId: string;
    now: Date;
    runInTransaction: TermsCopyTransaction;
  },
): Promise<boolean> {
  const { collections, runId, now } = input;
  try {
    await input.runInTransaction(async (session) => {
      const policy = await collections.policies.findOne(
        { category_id: decision.categoryKey },
        { projection: { terms: 1 }, session },
      );
      if (
        memberShownCategoryTerms(policy?.terms)?.text !== decision.shownText
      ) {
        throw new TermsCopyChangedSinceRead();
      }
      await collections.backups.insertOne(
        termsCopyBackupRow(decision, runId, now),
        { session },
      );
      await collections.activity.insertOne(
        termsCopyActivityRow({
          subject: decision.row,
          from: decision.row.custom_terms,
          to: '',
          runId,
          categoryId: decision.categoryId,
          now,
        }),
        { session },
      );
      const { filter, update } = termsCopyClearUpdate(decision);
      const result = await collections.offers.updateOne(filter, update, {
        session,
      });
      if (result.modifiedCount !== 1) throw new TermsCopyChangedSinceRead();
    });
    return true;
  } catch (error) {
    if (error instanceof TermsCopyChangedSinceRead) return false;
    throw error;
  }
}

export async function runTermsCopyCleanup(input: {
  collections: TermsCopyCleanupCollections;
  apply: boolean;
  expectPlan: string | null;
  runId: string;
  now: Date;
  runInTransaction: TermsCopyTransaction;
  log: (line: string) => void;
}): Promise<TermsCopyCleanupReport> {
  const { collections, apply, log } = input;
  const kept: Record<TermsCopyKeepReason, number> = {
    custom: 0,
    no_category: 0,
    category_not_active: 0,
    no_category_terms: 0,
    renders_differently: 0,
    own_text: 0,
  };
  const rows = await collections.offers
    .find(TERMS_COPY_CANDIDATE_FILTER, {
      projection: {
        _id: 1,
        offer_id: 1,
        source: 1,
        offer_name: 1,
        offer_name_display: 1,
        brand_id: 1,
        countries: 1,
        countries_iso: 1,
        policy_category_id: 1,
        custom_terms: 1,
        categories: 1,
        'offer_display_tags.brand_category_label': 1,
      },
    })
    .toArray();
  log(`brands with stored terms, not on custom terms: ${rows.length}`);
  if (rows.length === 0) {
    return {
      selected: 0,
      clearPicked: 0,
      clearOwnCategory: 0,
      kept,
      changedSinceRead: 0,
      applied: apply,
      planDigest: termsCopyPlanDigest([]),
    };
  }

  const categories = await collections.categories
    .find(ACTIVE_CATEGORY_FILTER, {
      projection: { _id: 1, name: 1, sort_order: 1, createdAt: 1 },
    })
    .toArray();
  const policies = await collections.policies
    .find(
      { category_id: { $in: categories.map((category) => category._id) } },
      { projection: { category_id: 1, terms: 1 } },
    )
    .toArray();

  const decisions = planTermsCopyCleanup(rows, categories, policies);
  for (const decision of decisions) {
    log(describeDecision(decision));
    if (decision.kind === 'keep') kept[decision.why] += 1;
  }
  const planDigest = termsCopyPlanDigest(decisions);
  log(`plan: ${planDigest}`);
  if (apply && input.expectPlan !== planDigest) {
    throw new Error(
      `The plan is not the one the dry run printed (--expect-plan=${input.expectPlan ?? 'none'}, plan now ${planDigest}). Nothing was written; run the dry run again and review it.`,
    );
  }

  let clearPicked = 0;
  let clearOwnCategory = 0;
  let changedSinceRead = 0;
  for (const decision of decisions) {
    if (decision.kind !== 'clear') continue;
    if (apply) {
      // One transaction per brand, in order.
      if (!(await applyTermsCopyClear(decision, input))) {
        changedSinceRead += 1;
        log(
          `UNCHANGED ${String(decision.row._id)}: it or its category changed since the read; left as it is, nothing saved`,
        );
        continue;
      }
      log(`APPLIED ${String(decision.row._id)} run=${input.runId}`);
    }
    if (decision.via === 'picked') clearPicked += 1;
    else clearOwnCategory += 1;
  }

  const totalKept = Object.values(kept).reduce((sum, count) => sum + count, 0);
  const keptDetail = (Object.keys(kept) as TermsCopyKeepReason[])
    .map((why) => `${why} ${kept[why]}`)
    .join(', ');
  log(
    apply
      ? `applied: cleared ${clearPicked + clearOwnCategory} (picked ${clearPicked}, own category ${clearOwnCategory}); unchanged since read ${changedSinceRead}; keep ${totalKept} (${keptDetail})`
      : `dry run: would clear ${clearPicked + clearOwnCategory} (picked ${clearPicked}, own category ${clearOwnCategory}); keep ${totalKept} (${keptDetail})`,
  );
  return {
    selected: rows.length,
    clearPicked,
    clearOwnCategory,
    kept,
    changedSinceRead,
    applied: apply,
    planDigest,
  };
}

/**
 * Undo of one cleanup run: each backed-up text goes back in its own
 * transaction, with its activity row and the backup marked restored, only
 * while the brand still has no text and the same pick.
 */
export async function runTermsCopyRestore(input: {
  collections: TermsCopyCleanupCollections;
  restoreRunId: string;
  apply: boolean;
  runId: string;
  now: Date;
  runInTransaction: TermsCopyTransaction;
  log: (line: string) => void;
}): Promise<TermsCopyRestoreReport> {
  const { collections, apply, log, now } = input;
  const backups = await collections.backups
    .find({ run_id: input.restoreRunId, restored_at: { $exists: false } })
    .toArray();
  log(
    `cleared by ${input.restoreRunId} and not yet restored: ${backups.length}`,
  );
  let restored = 0;
  let changedSinceClear = 0;
  for (const backup of backups) {
    const id = String(backup.offer_object_id);
    if (!apply) {
      log(
        `RESTORE ${id} offer_id=${orDash(backup.offer_id)} text_length=${backup.custom_terms.length}`,
      );
      continue;
    }
    try {
      await input.runInTransaction(async (session) => {
        await collections.activity.insertOne(
          termsCopyActivityRow({
            subject: {
              _id: backup.offer_object_id,
              offer_name: backup.offer_name,
              offer_name_display: backup.offer_name_display,
              brand_id: backup.brand_id,
              countries: backup.countries,
              countries_iso: backup.countries_iso,
            },
            from: '',
            to: backup.custom_terms,
            runId: input.runId,
            categoryId: backup.category_id,
            now,
          }),
          { session },
        );
        await collections.backups.updateOne(
          { _id: backup._id, restored_at: { $exists: false } },
          { $set: { restored_at: now, restore_run_id: input.runId } },
          { session },
        );
        const result = await collections.offers.updateOne(
          {
            _id: backup.offer_object_id,
            policy_category_id: backup.policy_category_id ?? null,
            custom_terms: '',
          },
          { $set: { custom_terms: backup.custom_terms } },
          { session },
        );
        if (result.modifiedCount !== 1) throw new TermsCopyChangedSinceRead();
      });
      restored += 1;
      log(`RESTORED ${id} run=${input.runId}`);
    } catch (error) {
      if (!(error instanceof TermsCopyChangedSinceRead)) throw error;
      changedSinceClear += 1;
      log(`SKIPPED ${id}: changed since the clear; left as it is`);
    }
  }
  log(
    apply
      ? `restore applied: restored ${restored}; changed since the clear ${changedSinceClear}`
      : `restore dry run: would restore ${backups.length}`,
  );
  return {
    selected: backups.length,
    restored,
    changedSinceClear,
    applied: apply,
  };
}

export function createPostgresTermsCopyCleanupEnv(
  pool: Pool,
  schema?: string,
): {
  collections: TermsCopyCleanupCollections;
  runInTransaction: TermsCopyTransaction;
} {
  const offersTable = pgScriptTable('offers', schema);
  const categoriesTable = pgScriptTable('categories', schema);
  const policiesTable = pgScriptTable('policies', schema);
  const activityTable = pgScriptTable('admin_activity_events', schema);
  const backupsTable = pgScriptTable(TERMS_COPY_BACKUP_COLLECTION, schema);
  const backupRegclass = schema
    ? `${schema}.${TERMS_COPY_BACKUP_COLLECTION}`
    : TERMS_COPY_BACKUP_COLLECTION;

  const queryWithSession = (session?: ClientSession) =>
    (session as unknown as { pgClient?: PoolClient } | undefined)?.pgClient ??
    pool;

  async function assertBackupTableExists(client: Pool | PoolClient) {
    const { rows } = await client.query<{ reg: string | null }>(
      `SELECT to_regclass($1)::text AS reg`,
      [backupRegclass],
    );
    if (!rows[0]?.reg) {
      throw new Error(
        `Postgres backup table "${TERMS_COPY_BACKUP_COLLECTION}" does not exist in schema "${schema ?? 'public'}"; refusing backup read/write.`,
      );
    }
  }

  const collections: TermsCopyCleanupCollections = {
    offers: {
      find() {
        return {
          async toArray() {
            const { rows } = await pool.query<Record<string, unknown>>(
              `SELECT id, offer_id, source, offer_name, offer_name_display, brand_id,
                      countries, countries_iso, policy_category_id, custom_terms,
                      categories, offer_display_tags
               FROM ${offersTable}
               WHERE policy_category_id IS DISTINCT FROM $1
                 AND custom_terms ~ '\\S'`,
              [CUSTOM_TERMS_CATEGORY_ID],
            );
            return rows.map((row) => ({
              _id: String(row.id),
              offer_id: pgAsNumber(row.offer_id),
              source: (row.source as string | null) ?? null,
              offer_name: (row.offer_name as string | null) ?? null,
              offer_name_display:
                (row.offer_name_display as string | null) ?? null,
              brand_id: row.brand_id ?? null,
              countries: (row.countries as string | null) ?? null,
              countries_iso: Array.isArray(row.countries_iso)
                ? (row.countries_iso as string[])
                : null,
              policy_category_id:
                (row.policy_category_id as string | null) ?? null,
              custom_terms: String(row.custom_terms ?? ''),
              categories: (row.categories as string | null) ?? null,
              offer_display_tags:
                (row.offer_display_tags as {
                  brand_category_label?: string | null;
                } | null) ?? null,
            }));
          },
        };
      },
      async updateOne(filter, update, options) {
        const client = queryWithSession(options?.session);
        const set = (update.$set as Record<string, unknown> | undefined) ?? {};
        const id = String(filter._id ?? '');
        const clauses: string[] = ['id = $1'];
        const params: unknown[] = [id];

        const pushNullableMatch = (colSql: string, val: unknown) => {
          if (val === null || val === undefined) {
            clauses.push(`${colSql} IS NULL`);
          } else {
            params.push(val);
            clauses.push(`${colSql} = $${params.length}`);
          }
        };

        if ('policy_category_id' in filter) {
          pushNullableMatch('policy_category_id', filter.policy_category_id);
        }
        if ('custom_terms' in filter) {
          pushNullableMatch('custom_terms', filter.custom_terms);
        }
        if ('categories' in filter) {
          pushNullableMatch('categories', filter.categories);
        }
        if ('offer_display_tags.brand_category_label' in filter) {
          pushNullableMatch(
            `offer_display_tags->>'brand_category_label'`,
            filter['offer_display_tags.brand_category_label'],
          );
        }

        const nextTerms = String(set.custom_terms ?? '');
        params.push(nextTerms);
        const setIdx = params.length;
        const result = await client.query(
          `UPDATE ${offersTable}
           SET custom_terms = $${setIdx},
               stored_null_keys = CASE
                 WHEN stored_null_keys IS NULL THEN NULL
                 ELSE NULLIF(array_remove(stored_null_keys, 'custom_terms'), ARRAY[]::text[])
               END,
               updated_at = NOW()
           WHERE ${clauses.join(' AND ')}`,
          params,
        );
        return { modifiedCount: result.rowCount ?? 0 };
      },
    },
    categories: {
      find() {
        return {
          async toArray() {
            const { rows } = await pool.query<Record<string, unknown>>(
              `SELECT id, name, sort_order, created_at
               FROM ${categoriesTable}
               WHERE lifecycle_status = 'active' OR lifecycle_status IS NULL`,
            );
            return rows.map((row) => ({
              _id: String(row.id),
              name: (row.name as string | null) ?? null,
              sort_order: pgAsNumber(row.sort_order),
              createdAt: pgAsDate(row.created_at),
            }));
          },
        };
      },
    },
    policies: {
      find(filter) {
        return {
          async toArray() {
            const ids = (
              (filter.category_id as { $in?: unknown[] } | undefined)?.$in ?? []
            ).map(String);
            if (ids.length === 0) return [];
            const { rows } = await pool.query<{
              category_id: string;
              terms: CategoryTermsContent;
            }>(
              `SELECT category_id, terms
               FROM ${policiesTable}
               WHERE category_id = ANY($1::text[])`,
              [ids],
            );
            return rows.map((row) => ({
              category_id: row.category_id,
              terms: row.terms,
            }));
          },
        };
      },
      async findOne(filter, options) {
        const client = queryWithSession(options?.session);
        const categoryId = String(filter.category_id ?? '');
        const { rows } = await client.query<{
          category_id: string;
          terms: CategoryTermsContent;
        }>(
          `SELECT category_id, terms
           FROM ${policiesTable}
           WHERE category_id = $1
           LIMIT 1`,
          [categoryId],
        );
        const row = rows[0];
        return row ? { category_id: row.category_id, terms: row.terms } : null;
      },
    },
    backups: {
      find(filter) {
        return {
          async toArray() {
            await assertBackupTableExists(pool);
            const runId = String(filter.run_id ?? '');
            const { rows } = await pool.query<TermsCopyBackupRow>(
              `SELECT * FROM ${backupsTable}
               WHERE run_id = $1 AND restored_at IS NULL`,
              [runId],
            );
            return rows;
          },
        };
      },
      async insertOne(doc, options) {
        const client = queryWithSession(options?.session);
        await assertBackupTableExists(client);
        await client.query(
          `INSERT INTO ${backupsTable} (
             run_id, offer_object_id, offer_id, offer_name, offer_name_display,
             brand_id, countries, countries_iso, policy_category_id, custom_terms,
             category_id, via, cleared_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13)`,
          [
            doc.run_id,
            String(doc.offer_object_id),
            doc.offer_id,
            doc.offer_name,
            doc.offer_name_display,
            doc.brand_id ?? null,
            doc.countries,
            doc.countries_iso ? JSON.stringify(doc.countries_iso) : null,
            doc.policy_category_id ? String(doc.policy_category_id) : null,
            doc.custom_terms,
            doc.category_id,
            doc.via,
            doc.cleared_at,
          ],
        );
      },
      async updateOne(filter, update, options) {
        const client = queryWithSession(options?.session);
        await assertBackupTableExists(client);
        const set = (update.$set as Record<string, unknown> | undefined) ?? {};
        const result = await client.query(
          `UPDATE ${backupsTable}
           SET restored_at = $2, restore_run_id = $3
           WHERE _id = $1 AND restored_at IS NULL`,
          [filter._id, set.restored_at, set.restore_run_id],
        );
        return { modifiedCount: result.rowCount ?? 0 };
      },
    },
    activity: {
      async insertOne(doc, options) {
        const client = queryWithSession(options?.session);
        await client.query(
          `INSERT INTO ${activityTable} (
             id, occurred_at, actor_type, actor_id, actor_label,
             action, entity_type, entity_id, summary, metadata
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
          [
            pgNewHexId(),
            doc.occurred_at,
            doc.actor_type,
            doc.actor_id,
            doc.actor_label ?? null,
            doc.action,
            doc.entity_type,
            doc.entity_id,
            doc.summary,
            doc.metadata ? JSON.stringify(doc.metadata) : null,
          ],
        );
      },
    },
  };

  const runInTransaction: TermsCopyTransaction = async (work) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await work({ pgClient: client } as unknown as ClientSession);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };

  return { collections, runInTransaction };
}

async function main(): Promise<void> {
  const args = parseTermsCopyCleanupArgs(process.argv.slice(2));
  const log = (line: string) =>
    console.log(`[clear-category-terms-copies] ${line}`);

  if (isPostgresScriptStore(process.env)) {
    const opened = openScriptPgPool(process.env);
    try {
      log(`target: ${opened.target.label}`);
      if (args.apply && args.confirmTarget !== opened.target.label) {
        throw new Error(
          `Apply requires --confirm-target=${opened.target.label}.`,
        );
      }
      log(
        `mode: ${args.restoreRunId ? `restore ${args.restoreRunId}, ` : ''}${
          args.apply ? 'apply' : 'dry run (writes nothing)'
        }`,
      );
      const { collections, runInTransaction } =
        createPostgresTermsCopyCleanupEnv(opened.pool);
      const now = new Date();
      const runId = termsCopyRunId(now);
      if (args.restoreRunId) {
        await runTermsCopyRestore({
          collections,
          restoreRunId: args.restoreRunId,
          apply: args.apply,
          runId,
          now,
          runInTransaction,
          log,
        });
        return;
      }
      const report = await runTermsCopyCleanup({
        collections,
        apply: args.apply,
        expectPlan: args.expectPlan,
        runId,
        now,
        runInTransaction,
        log,
      });
      const cleared = report.clearPicked + report.clearOwnCategory;
      if (!args.apply && cleared > 0) {
        log(
          `to apply: rerun with --apply --confirm-target=${opened.target.label} --expect-plan=${report.planDigest}`,
        );
      }
      if (args.apply && cleared > 0) {
        log(
          `run id ${runId}. To undo: rerun with --restore=${runId} (dry run), then add --apply --confirm-target=${opened.target.label}`,
        );
      }
      return;
    } finally {
      await opened.pool.end().catch(() => undefined);
    }
  }

  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }

  const described = describeMongoTarget(uri);
  log(
    `target: ${
      described
        ? `${described.hosts.join(',')}/${described.database ?? '(default database)'}`
        : 'unreadable MONGO_URI'
    }`,
  );
  if (args.apply) assertApplyTarget(uri, args.confirmTarget);
  log(
    `mode: ${args.restoreRunId ? `restore ${args.restoreRunId}, ` : ''}${
      args.apply ? 'apply' : 'dry run (writes nothing)'
    }`,
  );

  const client = new MongoClient(uri);
  await client.connect();
  try {
    const db = client.db();
    if (described?.database && db.databaseName !== described.database) {
      throw new Error('Connected database does not match MONGO_URI.');
    }
    const collections: TermsCopyCleanupCollections = {
      offers: db.collection('offers'),
      categories: db.collection('categories'),
      policies: db.collection('policies'),
      backups: db.collection(TERMS_COPY_BACKUP_COLLECTION),
      activity: db.collection('admin_activity_events'),
    };
    const runInTransaction: TermsCopyTransaction = async (work) => {
      const session = client.startSession();
      try {
        await session.withTransaction(() => work(session));
      } finally {
        await session.endSession();
      }
    };
    const now = new Date();
    const runId = termsCopyRunId(now);
    if (args.restoreRunId) {
      await runTermsCopyRestore({
        collections,
        restoreRunId: args.restoreRunId,
        apply: args.apply,
        runId,
        now,
        runInTransaction,
        log,
      });
      return;
    }
    const report = await runTermsCopyCleanup({
      collections,
      apply: args.apply,
      expectPlan: args.expectPlan,
      runId,
      now,
      runInTransaction,
      log,
    });
    const cleared = report.clearPicked + report.clearOwnCategory;
    if (!args.apply && cleared > 0) {
      log(
        `to apply: rerun with --apply --confirm-target=<the target above> --expect-plan=${report.planDigest}`,
      );
    }
    if (args.apply && cleared > 0) {
      log(
        `run id ${runId}. To undo: rerun with --restore=${runId} (dry run), then add --apply --confirm-target=<the target above>`,
      );
    }
  } finally {
    await client.close();
  }
}

// Only run when executed directly, so the spec can import the helpers.
if (require.main === module) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      '[clear-category-terms-copies] failed:',
      redactPostgresSecrets(
        redactSecrets(message, process.env.MONGO_URI ?? ''),
        process.env.POSTGRES_URL,
      ),
    );
    process.exit(1);
  });
}
