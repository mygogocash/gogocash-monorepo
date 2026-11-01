/**
 * #4968: clear the stored copies of a category's terms, once, so those brands
 * follow the category.
 *
 * Why. Until #4968 the admin's Terms editor saved a copy of the category's
 * terms on the brand (`custom_terms`) when an admin picked a "Category
 * template" or kept "The brand's category". The app shows a brand's stored
 * text before any category terms, so a later edit on Terms by category (page
 * 38) never reached those brands. Founder decision (1 Nov 2026): follow the
 * category, and clear the unedited copies once, after a dry run and his go.
 *
 * What it clears. A brand not on custom terms whose stored text is, apart from
 * surrounding space and Windows line ends, the current terms of its category
 * in one language, alone or followed by that language's extra terms after a
 * blank line (`categoryTermsCopyMatch`). Its category is the one it picked,
 * else its own (brand-category label, else partner feed category, the first
 * active category of that name in display order: the rule the shop page now
 * follows, src/offer/category-terms.ts). Everything else is kept and listed:
 * - `own_text`: the text differs, so it is the brand's own terms. This
 *   includes a copy taken before the category's terms were last edited; the
 *   script cannot tell it from an edit, so it stays.
 * - `custom`, `no_category`, `category_not_active`, `no_category_terms`.
 * Disabled and hidden brands are included: they show the same text when they
 * return.
 *
 * Run in the api container over `railway ssh` (the dry run is the default and
 * writes nothing; it never prints a brand's text):
 *
 *   cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/clear-category-terms-copies.ts
 *   cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/clear-category-terms-copies.ts --apply --confirm-target=<hosts>/<database>
 *
 * Each write is one guarded `updateOne` that lands only while the brand still
 * has the same pick, the same text and (for a brand on its own category) the
 * same category label and partner category, so a brand edited since the read
 * is left alone and a re-run clears nothing new. Each write that landed
 * prints one APPLIED line with the cleared text as JSON.
 *
 * Undo: for an APPLIED line, `$set` `custom_terms` back to its
 * `restore_custom_terms` value on that `_id`.
 */
import 'dotenv/config';
import { MongoClient, type ObjectId } from 'mongodb';
import { compareCategoriesByDisplayOrder } from '../src/offer/category-display-order';
import {
  CUSTOM_TERMS_CATEGORY_ID,
  categoryTermsCopyMatch,
  ownTermsCategoryName,
  pickedTermsCategoryId,
  type CategoryTermsContent,
  type CategoryTermsCopyMatch,
} from '../src/offer/category-terms';
import { describeMongoTarget, redactSecrets } from './read-only-audit-cli';

/** Brands with stored text that are not on custom terms. */
export const TERMS_COPY_CANDIDATE_FILTER = {
  policy_category_id: { $ne: CUSTOM_TERMS_CATEGORY_ID },
  custom_terms: { $regex: '\\S' },
};

/** The category lists' active filter (`OfferService.activeCategoryFilter`). */
const ACTIVE_CATEGORY_FILTER = {
  $or: [
    { lifecycle_status: 'active' },
    { lifecycle_status: { $exists: false } },
  ],
};

export type TermsCopyRow = {
  _id: ObjectId | string;
  offer_id?: number | null;
  source?: string | null;
  offer_name?: string | null;
  offer_name_display?: string | null;
  policy_category_id?: string | null;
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
  | 'own_text';

export type TermsCopyDecision =
  | {
      kind: 'clear';
      row: TermsCopyRow;
      categoryId: string;
      categoryName: string;
      via: 'picked' | 'own_category';
      match: CategoryTermsCopyMatch;
    }
  | {
      kind: 'keep';
      row: TermsCopyRow;
      why: TermsCopyKeepReason;
      categoryId: string | null;
    };

export type TermsCopyCleanupCollections = {
  offers: {
    find(
      filter: Record<string, unknown>,
      options: { projection: Record<string, 1> },
    ): { toArray(): Promise<TermsCopyRow[]> };
    updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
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
  };
};

export type TermsCopyCleanupReport = {
  selected: number;
  clearPicked: number;
  clearOwnCategory: number;
  kept: Record<TermsCopyKeepReason, number>;
  changedSinceRead: number;
  applied: boolean;
};

const CONFIRM_TARGET_FLAG = '--confirm-target=';

export function parseTermsCopyCleanupArgs(argv: readonly string[]): {
  apply: boolean;
  confirmTarget: string | null;
} {
  const apply = argv.includes('--apply') && !argv.includes('--dry-run');
  const flag = argv.find((arg) => arg.startsWith(CONFIRM_TARGET_FLAG));
  return {
    apply,
    confirmTarget:
      apply && flag !== undefined
        ? flag.slice(CONFIRM_TARGET_FLAG.length)
        : null,
  };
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
    const match = categoryTermsCopyMatch(row.custom_terms, terms);
    if (!match) return { kind: 'keep', row, why: 'own_text', categoryId };
    return {
      kind: 'clear',
      row,
      categoryId,
      categoryName: String(found.category.name ?? '').trim(),
      via: found.via,
      match,
    };
  });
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
  const head =
    decision.kind === 'clear'
      ? `CLEAR ${String(row._id)} via=${decision.via} category=${decision.categoryId} ${JSON.stringify(decision.categoryName)} matched=${decision.match.locale}/${decision.match.form}`
      : `KEEP ${decision.why} ${String(row._id)} category=${orDash(decision.categoryId)}`;
  return [
    head,
    `offer_id=${orDash(row.offer_id)}`,
    `source=${orDash(row.source)}`,
    `text_length=${row.custom_terms.length}`,
    `name=${JSON.stringify(brandName(row))}`,
  ].join(' ');
}

export async function runTermsCopyCleanup(input: {
  collections: TermsCopyCleanupCollections;
  apply: boolean;
  log: (line: string) => void;
}): Promise<TermsCopyCleanupReport> {
  const { collections, apply, log } = input;
  const kept: Record<TermsCopyKeepReason, number> = {
    custom: 0,
    no_category: 0,
    category_not_active: 0,
    no_category_terms: 0,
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

  let clearPicked = 0;
  let clearOwnCategory = 0;
  let changedSinceRead = 0;
  for (const decision of decisions) {
    if (decision.kind !== 'clear') continue;
    if (apply) {
      // One write at a time, in order. The guard makes each write a no-op
      // when the brand changed since the read.
      const { filter, update } = termsCopyClearUpdate(decision);
      const result = await collections.offers.updateOne(filter, update);
      if (result.modifiedCount !== 1) {
        changedSinceRead += 1;
        log(
          `UNCHANGED ${String(decision.row._id)}: it changed since the read; left as it is`,
        );
        continue;
      }
      log(
        `APPLIED ${String(decision.row._id)} restore_custom_terms=${JSON.stringify(decision.row.custom_terms)}`,
      );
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
  };
}

async function main(): Promise<void> {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }
  const { apply, confirmTarget } = parseTermsCopyCleanupArgs(
    process.argv.slice(2),
  );
  const log = (line: string) =>
    console.log(`[clear-category-terms-copies] ${line}`);

  const described = describeMongoTarget(uri);
  log(
    `target: ${
      described
        ? `${described.hosts.join(',')}/${described.database ?? '(default database)'}`
        : 'unreadable MONGO_URI'
    }`,
  );
  if (apply) assertApplyTarget(uri, confirmTarget);
  log(`mode: ${apply ? 'apply' : 'dry run (writes nothing)'}`);

  const client = new MongoClient(uri);
  await client.connect();
  try {
    const db = client.db();
    if (described?.database && db.databaseName !== described.database) {
      throw new Error('Connected database does not match MONGO_URI.');
    }
    const report = await runTermsCopyCleanup({
      collections: {
        offers: db.collection('offers'),
        categories: db.collection('categories'),
        policies: db.collection('policies'),
      },
      apply,
      log,
    });
    if (!apply && report.clearPicked + report.clearOwnCategory > 0) {
      log('to apply: rerun with --apply --confirm-target=<the target above>');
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
      redactSecrets(message, process.env.MONGO_URI ?? ''),
    );
    process.exit(1);
  });
}
