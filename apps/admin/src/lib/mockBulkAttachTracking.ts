/**
 * Fixture bulk attach for Admin mock mode (#4231 / page 43). Answers
 * `POST /brand/bulk-attach-tracking/preview` and `/commit` so the Bulk attach
 * Impact links page can run its dry run and apply without a database.
 * Fixture-only; `/api/backend` never reaches this module.
 *
 * It mirrors `BrandService.classifyBulkImpactRows` in apps/api closely enough
 * to draw every board: exact brand_name match, Impact click-path check,
 * already-linked by link or campaign, commission-only rate updates, address
 * clashes, and live shop addresses held back until
 * `confirm_visible_slug_overwrite` is true. #5466: the fixture's Lush TH link
 * is a Manual program, answered as the server answers with
 * PROGRAM_MANUAL_FEE_ENABLED=1: a percent rate keeps its typed member rate
 * (`member_rate_kept`, no member rate).
 *
 * The shapes below copy the client's `BulkAttachTracking*` types in
 * `@/lib/api`. They cannot be imported (lib/api imports mockApiCore, which
 * imports this file), so mockBulkAttachTracking.test.ts pins them to the
 * client's types at compile time: a shape change on either side fails
 * typecheck.
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, same shape as #4426 / Phase 1:
 *   bulk-attach:empty   no brand matches, so the page draws Nothing to apply
 *   bulk-attach:error   a 500
 *   bulk-attach:refused a 403 with the server's words
 * "*" applies to every keyed mock that reads it.
 *
 * Who: Super Admin only for both, matching `@Roles('superadmin')` on
 * BrandController's preview and commit.
 */

/** `BulkAttachTrackingRow` in `@/lib/api`: one row of the file. */
export type MockBulkAttachFileRow = {
  brand_name: string;
  campaign_id?: number;
  tracking_link?: string;
  match_confidence?: string;
  slug?: string;
  commission_type?: "percent" | "flat";
  default_rate?: number;
  currency?: string;
  max_rate?: number;
};

type BulkAttachTrackingRow = MockBulkAttachFileRow;

/** `BulkAttachTrackingPreviewRow` in `@/lib/api`. */
type BulkAttachTrackingPreviewRow = {
  row_index: number;
  brand_name: string;
  campaign_id: number;
  tracking_link: string;
  match_confidence?: string;
  status:
    | "matched"
    | "unmatched"
    | "already-has-link"
    | "commission-update"
    | "invalid_link"
    | "invalid_commission"
    | "slug_blocked_visible"
    | "slug_conflict";
  brand_id?: string;
  existing_integration_id?: string;
  reason?: string;
  current_shop_slug?: string;
  proposed_shop_slug?: string;
  shop_visible?: boolean;
  will_attach_tracking?: boolean;
  will_update_slug?: boolean;
  will_update_commission?: boolean;
  commission_type?: "percent" | "flat";
  proposed_commission_store?: number;
  proposed_commissions?: Array<{ Commission: string }>;
  proposed_max_rate?: number;
  commission_note?: "flat – manual";
  fee_percent?: number;
  /** #4969, #5466: a Manual program keeps its typed member rate. */
  member_rate_kept?: true;
};

/** `BulkAttachTrackingPreviewResponse` in `@/lib/api`: the dry run's answer. */
export type MockBulkAttachPreview = {
  matched: BulkAttachTrackingPreviewRow[];
  unmatched: BulkAttachTrackingPreviewRow[];
  already_has_link: BulkAttachTrackingPreviewRow[];
  commission_update: BulkAttachTrackingPreviewRow[];
  invalid: BulkAttachTrackingPreviewRow[];
  slug_blocked_visible: BulkAttachTrackingPreviewRow[];
  slug_conflict: BulkAttachTrackingPreviewRow[];
  summary: {
    total: number;
    matched: number;
    unmatched: number;
    already_has_link: number;
    commission_update: number;
    invalid: number;
    slug_blocked_visible: number;
    slug_conflict: number;
    slug_updates: number;
  };
};

type BulkAttachTrackingPreviewResponse = MockBulkAttachPreview;

/** `BulkAttachTrackingCommitResponse` in `@/lib/api`: the apply's answer. */
export type MockBulkAttachCommit = {
  preview: MockBulkAttachPreview;
  attached: Array<{
    brand_id: string;
    brand_name: string;
    integration_id: string;
    campaign_id: number;
    tracking_link: string;
  }>;
  slug_updated: Array<{
    brand_id: string;
    brand_name: string;
    previous_shop_slug?: string;
    shop_slug: string;
  }>;
  commission_updated: Array<{
    brand_id: string;
    brand_name: string;
    integration_id: string;
    commission_type: "percent" | "flat";
    commission_store?: number;
    commissions: Array<{ Commission: string }>;
    note?: "flat – manual";
    /** #4969, #5466: a Manual program kept its typed member rate. */
    member_rate_kept?: true;
  }>;
  skipped: BulkAttachTrackingPreviewRow[];
  errors: Array<{
    row_index: number;
    brand_id?: string;
    brand_name: string;
    reason: string;
  }>;
};

type BulkAttachTrackingCommitResponse = MockBulkAttachCommit;

type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};

type MockApiResult = { status: number; body: unknown };

type Drawn = "empty" | "error" | "refused";

const KEY = "bulk-attach";

/** RolesGuard's words (apps/api/src/admin/roles.guard.ts). */
const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";

/** The account id in every GoGoCash Impact click path. */
const IMPACT_CLICK_PATH = /^\/c\/6999675\/(\d+)\/(\d+)(?:\/|$)/;

/** The platform fee the fixture's rates are shown against. */
const FIXTURE_FEE_PERCENT = 20;

function isDrawn(state: string): state is Drawn {
  return state === "empty" || state === "error" || state === "refused";
}

function stateFor(key: string): Drawn | null {
  const drawn = new Map<string, Drawn>();
  for (const pair of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name = "", state = ""] = pair.split(":").map((part) => part.trim());
    if (name && isDrawn(state)) drawn.set(name, state);
  }
  return drawn.get(key) ?? drawn.get("*") ?? null;
}

const ok = (body: unknown): MockApiResult => ({ status: 200, body });
const fail = (status: number, body: unknown): MockApiResult => ({
  status,
  body,
});

type MockBrand = {
  id: string;
  brand_name: string;
  shop_slug?: string;
  shop_visible: boolean;
  /** Impact links on this brand: campaign id and tracking link. */
  impact: {
    integration_id: string;
    campaign_id: number;
    tracking_link: string;
    /** #5466: the program's GoGoCash fee mode; absent is Auto. */
    fee_mode?: "manual";
  }[];
};

const impactLink = (campaign: number) =>
  `https://brand.sjv.io/c/6999675/1001/${campaign}`;

function seedBrands(): MockBrand[] {
  return [
    { id: "mb-nike", brand_name: "Nike TH", shop_visible: false, impact: [] },
    {
      id: "mb-adidas",
      brand_name: "Adidas TH",
      shop_slug: "adidas",
      shop_visible: true,
      impact: [
        {
          integration_id: "mi-adidas",
          campaign_id: 7001,
          tracking_link: impactLink(7001),
        },
      ],
    },
    {
      id: "mb-sephora",
      brand_name: "Sephora TH",
      shop_slug: "sephora",
      shop_visible: true,
      impact: [
        {
          integration_id: "mi-sephora",
          campaign_id: 7002,
          tracking_link: impactLink(7002),
        },
      ],
    },
    { id: "mb-uniqlo", brand_name: "Uniqlo", shop_visible: false, impact: [] },
    {
      id: "mb-uniqlo-jp",
      brand_name: "Uniqlo Japan",
      shop_slug: "uniqlo",
      shop_visible: true,
      impact: [],
    },
    {
      id: "mb-samsonite",
      brand_name: "Samsonite",
      shop_slug: "samsonite",
      shop_visible: true,
      impact: [],
    },
    {
      id: "mb-rayban",
      brand_name: "Ray-Ban",
      shop_slug: "rayban",
      shop_visible: true,
      impact: [],
    },
    { id: "mb-puma", brand_name: "Puma TH", shop_visible: false, impact: [] },
    // #5466: a Manual program, so a percent rate keeps its typed member rate.
    {
      id: "mb-lush",
      brand_name: "Lush TH",
      shop_slug: "lush",
      shop_visible: true,
      impact: [
        {
          integration_id: "mi-lush",
          campaign_id: 7003,
          tracking_link: impactLink(7003),
          fee_mode: "manual",
        },
      ],
    },
  ];
}

let brands: MockBrand[] = seedBrands();
let nextIntegration = 1;

/** Restores the seeded brands between tests. */
export function __resetMockBulkAttachForTest(): void {
  brands = seedBrands();
  nextIntegration = 1;
}

type Intent =
  | { ok: true; intent: null }
  | {
      ok: true;
      intent: { type: "percent" | "flat"; rate: number; currency?: string };
    }
  | { ok: false; reason: string };

/** `parseBulkCommissionIntent` in apps/api, without max_rate. */
function commissionIntent(row: BulkAttachTrackingRow): Intent {
  const rate = row.default_rate;
  if (rate === undefined || !Number.isFinite(rate) || rate === 0) {
    return { ok: true, intent: null };
  }
  const type = (row.commission_type ?? "").trim().toLowerCase();
  if (!type) {
    return {
      ok: false,
      reason: "commission_type_required_when_default_rate_set",
    };
  }
  if (type !== "percent" && type !== "flat") {
    return { ok: false, reason: "commission_type_must_be_percent_or_flat" };
  }
  if (rate < 0)
    return { ok: false, reason: "default_rate_must_be_non_negative" };
  if (type === "percent" && rate > 100) {
    return { ok: false, reason: "percent_default_rate_must_be_0_to_100" };
  }
  const currency = row.currency?.trim().toUpperCase() || undefined;
  // #5176: a flat amount is stored as "THB 1290.00", so it needs a currency.
  if (type === "flat" && !/^[A-Z]{3}$/.test(currency ?? "")) {
    return { ok: false, reason: "flat_currency_must_be_3_letter_code" };
  }
  return { ok: true, intent: { type, rate, currency } };
}

/**
 * A fixture rate in whole hundredths, cut as the server's `cutMoney2` cuts:
 * exact for the fixture's two-decimal rates.
 */
const hundredths = (rate: number) => Math.trunc(Math.round(rate * 1000) / 10);

/**
 * `applyBulkPlatformFee`: the member rate is the partner rate less the fee,
 * cut to 2 decimals. Worked in whole hundredths so no float is rounded.
 */
const memberRate = (rate: number) =>
  Math.trunc((hundredths(rate) * (100 - FIXTURE_FEE_PERCENT)) / 100) / 100;

function commissionFields(
  intent: { type: "percent" | "flat"; rate: number; currency?: string } | null,
): Partial<BulkAttachTrackingPreviewRow> {
  if (!intent) return { will_update_commission: false };
  if (intent.type === "percent") {
    return {
      will_update_commission: true,
      commission_type: "percent",
      proposed_commissions: [{ Commission: `${intent.rate}%` }],
      proposed_commission_store: memberRate(intent.rate),
      fee_percent: FIXTURE_FEE_PERCENT,
    };
  }
  // The flat amount as text, cut to 2 decimals ("THB 1290.00").
  const [whole, fraction = ""] = String(intent.rate).split(".");
  return {
    will_update_commission: true,
    commission_type: "flat",
    proposed_commissions: [
      {
        Commission: `${intent.currency} ${whole}.${`${fraction}00`.slice(0, 2)}`,
      },
    ],
    fee_percent: FIXTURE_FEE_PERCENT,
    commission_note: "flat – manual",
  };
}

/**
 * #5466: the server with PROGRAM_MANUAL_FEE_ENABLED=1 keeps a Manual
 * program's typed member rate: a percent rate row writes the partner rate
 * only and says `member_rate_kept` (`classifyBulkImpactRows`). A flat row has
 * no member rate to keep, and an Auto program is unchanged.
 */
function keptOnManual(
  commission: Partial<BulkAttachTrackingPreviewRow>,
  link: MockBrand["impact"][number] | undefined,
): Partial<BulkAttachTrackingPreviewRow> {
  if (
    link?.fee_mode !== "manual" ||
    commission.proposed_commission_store === undefined
  ) {
    return commission;
  }
  const { proposed_commission_store: _typedRateKept, ...partnerOnly } =
    commission;
  return { ...partnerOnly, member_rate_kept: true };
}

function clickProgramId(link: string): number | null | "untrusted" {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return "untrusted";
  }
  if (url.protocol !== "https:") return "untrusted";
  const match = url.pathname.match(IMPACT_CLICK_PATH);
  if (!match) return null;
  return Number.parseInt(match[2]!, 10);
}

const normalizeSlug = (raw: string) =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

function classify(
  rows: BulkAttachTrackingRow[],
  allowVisibleSlug: boolean,
  store: readonly MockBrand[],
): BulkAttachTrackingPreviewResponse {
  const lists = {
    matched: [] as BulkAttachTrackingPreviewRow[],
    unmatched: [] as BulkAttachTrackingPreviewRow[],
    already_has_link: [] as BulkAttachTrackingPreviewRow[],
    commission_update: [] as BulkAttachTrackingPreviewRow[],
    invalid: [] as BulkAttachTrackingPreviewRow[],
    slug_blocked_visible: [] as BulkAttachTrackingPreviewRow[],
    slug_conflict: [] as BulkAttachTrackingPreviewRow[],
  };
  const slugsInBatch = new Map<string, number>();

  rows.forEach((row, rowIndex) => {
    const brandName = row.brand_name.trim();
    const trackingLink = (row.tracking_link ?? "").trim();
    const campaignId = row.campaign_id ?? 0;
    const slugRaw = (row.slug ?? "").trim();
    const slug = slugRaw ? normalizeSlug(slugRaw) : "";
    const base: BulkAttachTrackingPreviewRow = {
      row_index: rowIndex,
      brand_name: brandName,
      campaign_id: campaignId,
      tracking_link: trackingLink,
      ...(row.match_confidence
        ? { match_confidence: row.match_confidence }
        : {}),
      status: "unmatched",
      will_attach_tracking: false,
      will_update_slug: false,
      will_update_commission: false,
    };

    const parsed = commissionIntent(row);
    if (!parsed.ok) {
      lists.invalid.push({
        ...base,
        status: "invalid_commission",
        reason: parsed.reason,
      });
      return;
    }
    const intent = parsed.intent;
    const commission = commissionFields(intent);
    if (!trackingLink && !slugRaw && !intent) {
      lists.invalid.push({
        ...base,
        status: "invalid_link",
        reason: "row_needs_tracking_link_or_slug",
      });
      return;
    }
    if (trackingLink) {
      const program = clickProgramId(trackingLink);
      if (program === "untrusted") {
        lists.invalid.push({
          ...base,
          status: "invalid_link",
          reason: "untrusted_or_malformed_impact_url",
        });
        return;
      }
      if (program === null || program !== campaignId) {
        lists.invalid.push({
          ...base,
          status: "invalid_link",
          reason: "campaign_id_mismatch_or_unparseable_path",
        });
        return;
      }
    }
    if (slugRaw && !slug) {
      lists.invalid.push({
        ...base,
        status: "invalid_link",
        reason: "empty_or_invalid_slug",
      });
      return;
    }

    const brand = store.find((candidate) => candidate.brand_name === brandName);
    if (!brand) {
      lists.unmatched.push(base);
      return;
    }
    const current = brand.shop_slug || undefined;
    const found = { brand_id: brand.id, current_shop_slug: current };

    let willAttach = false;
    let existingLink: MockBrand["impact"][number] | undefined;
    if (trackingLink) {
      existingLink = brand.impact.find(
        (link) =>
          link.tracking_link === trackingLink ||
          link.campaign_id === campaignId,
      );
      if (!existingLink) willAttach = true;
    } else if (intent && campaignId > 0) {
      existingLink = brand.impact.find(
        (link) => link.campaign_id === campaignId,
      );
    }
    const existing = existingLink?.integration_id;
    const alreadyLinked = existing !== undefined;
    const rate = keptOnManual(commission, existingLink);

    let willUpdateSlug = false;
    if (slug && slug !== current) {
      const prior = slugsInBatch.get(slug);
      const usedElsewhere = store.some(
        (other) => other.id !== brand.id && other.shop_slug === slug,
      );
      if ((prior !== undefined && prior !== rowIndex) || usedElsewhere) {
        lists.slug_conflict.push({
          ...base,
          ...found,
          status: "slug_conflict",
          proposed_shop_slug: slug,
          shop_visible: brand.shop_visible,
          reason: usedElsewhere
            ? "shop_slug_already_used"
            : "duplicate_slug_in_csv_batch",
        });
        return;
      }
      if (brand.shop_visible && !allowVisibleSlug) {
        lists.slug_blocked_visible.push({
          ...base,
          ...found,
          status: "slug_blocked_visible",
          proposed_shop_slug: slug,
          shop_visible: true,
          will_attach_tracking: willAttach,
          reason: "visible_shop_requires_confirm_visible_slug_overwrite",
        });
        if (willAttach) {
          lists.matched.push({
            ...base,
            ...found,
            status: "matched",
            proposed_shop_slug: slug,
            shop_visible: true,
            will_attach_tracking: true,
            reason: "slug_blocked_visible_tracking_still_attachable",
            ...rate,
          });
        } else if (alreadyLinked) {
          const list = intent
            ? lists.commission_update
            : lists.already_has_link;
          list.push({
            ...base,
            ...found,
            status: intent ? "commission-update" : "already-has-link",
            existing_integration_id: existing,
            proposed_shop_slug: slug,
            shop_visible: true,
            ...(intent ? rate : {}),
          });
        }
        return;
      }
      willUpdateSlug = true;
      slugsInBatch.set(slug, rowIndex);
    }

    if (!willAttach && !willUpdateSlug) {
      if (alreadyLinked) {
        const list = intent ? lists.commission_update : lists.already_has_link;
        list.push({
          ...base,
          ...found,
          status: intent ? "commission-update" : "already-has-link",
          existing_integration_id: existing,
          shop_visible: brand.shop_visible,
          ...(intent ? rate : {}),
        });
      } else if (!trackingLink && slug && slug === current) {
        lists.already_has_link.push({
          ...base,
          ...found,
          status: "already-has-link",
          proposed_shop_slug: slug,
          shop_visible: brand.shop_visible,
          reason: "slug_unchanged",
        });
      } else {
        lists.unmatched.push(
          intent && !trackingLink
            ? { ...base, reason: "no_existing_impact_for_commission_update" }
            : base,
        );
      }
      return;
    }

    lists.matched.push({
      ...base,
      ...found,
      status: "matched",
      ...(slug ? { proposed_shop_slug: slug } : {}),
      shop_visible: brand.shop_visible,
      will_attach_tracking: willAttach,
      will_update_slug: willUpdateSlug,
      ...(existing ? { existing_integration_id: existing } : {}),
      ...rate,
    });
  });

  return {
    ...lists,
    summary: {
      total: rows.length,
      matched: lists.matched.length,
      unmatched: lists.unmatched.length,
      already_has_link: lists.already_has_link.length,
      commission_update: lists.commission_update.length,
      invalid: lists.invalid.length,
      slug_blocked_visible: lists.slug_blocked_visible.length,
      slug_conflict: lists.slug_conflict.length,
      slug_updates: [...lists.matched, ...lists.commission_update].filter(
        (row) => row.will_update_slug,
      ).length,
    },
  };
}

/** `commitBulkImpactAttach`: writes matched and rate rows, then reports. */
function commit(
  rows: BulkAttachTrackingRow[],
  allowVisibleSlug: boolean,
): BulkAttachTrackingCommitResponse {
  const preview = classify(rows, allowVisibleSlug, brands);
  const answer: BulkAttachTrackingCommitResponse = {
    preview,
    attached: [],
    slug_updated: [],
    commission_updated: [],
    skipped: [],
    errors: [],
  };
  const written = new Set<number>();
  for (const row of [...preview.matched, ...preview.commission_update]) {
    const brand = brands.find((candidate) => candidate.id === row.brand_id);
    if (!brand) continue;
    let integrationId = row.existing_integration_id;
    if (row.will_attach_tracking && row.tracking_link) {
      integrationId = `mi-${nextIntegration++}`;
      brand.impact.push({
        integration_id: integrationId,
        campaign_id: row.campaign_id,
        tracking_link: row.tracking_link,
      });
      answer.attached.push({
        brand_id: brand.id,
        brand_name: row.brand_name,
        integration_id: integrationId,
        campaign_id: row.campaign_id,
        tracking_link: row.tracking_link,
      });
      written.add(row.row_index);
    }
    if (
      row.will_update_commission &&
      integrationId &&
      row.commission_type &&
      row.proposed_commissions
    ) {
      answer.commission_updated.push({
        brand_id: brand.id,
        brand_name: row.brand_name,
        integration_id: integrationId,
        commission_type: row.commission_type,
        ...(row.proposed_commission_store !== undefined
          ? { commission_store: row.proposed_commission_store }
          : {}),
        commissions: row.proposed_commissions,
        ...(row.commission_note ? { note: row.commission_note } : {}),
        ...(row.member_rate_kept ? { member_rate_kept: true as const } : {}),
      });
      written.add(row.row_index);
    }
    if (row.will_update_slug && row.proposed_shop_slug) {
      answer.slug_updated.push({
        brand_id: brand.id,
        brand_name: row.brand_name,
        ...(brand.shop_slug ? { previous_shop_slug: brand.shop_slug } : {}),
        shop_slug: row.proposed_shop_slug,
      });
      brand.shop_slug = row.proposed_shop_slug;
      written.add(row.row_index);
    }
  }
  answer.skipped = [
    ...preview.unmatched,
    ...preview.already_has_link,
    ...preview.invalid,
    ...preview.slug_blocked_visible.filter(
      (row) => !row.will_attach_tracking && !row.will_update_commission,
    ),
    ...preview.slug_conflict,
  ].filter((row) => !written.has(row.row_index));
  return answer;
}

function readBody(
  body: unknown,
): { rows: BulkAttachTrackingRow[]; allowVisibleSlug: boolean } | null {
  if (!body || typeof body !== "object") return null;
  const { rows, confirm_visible_slug_overwrite: confirm } = body as {
    rows?: unknown;
    confirm_visible_slug_overwrite?: unknown;
  };
  if (!Array.isArray(rows)) return null;
  const valid = rows.every(
    (row) =>
      row !== null &&
      typeof row === "object" &&
      typeof (row as { brand_name?: unknown }).brand_name === "string",
  );
  if (!valid) return null;
  return {
    rows: rows as BulkAttachTrackingRow[],
    allowVisibleSlug: confirm === true,
  };
}

/**
 * Answers `POST /brand/bulk-attach-tracking/preview` and `/commit`. Returns
 * null for every other request so mockApiCore can keep walking.
 */
export function tryMockBulkAttachTrackingRequest(
  input: MockApiInput,
): MockApiResult | null {
  if (input.method.toUpperCase() !== "POST") return null;
  const [root, route, step] = input.path;
  if (
    input.path.length !== 3 ||
    root !== "brand" ||
    route !== "bulk-attach-tracking" ||
    (step !== "preview" && step !== "commit")
  ) {
    return null;
  }

  const state = stateFor(KEY);
  if (state === "error") {
    return fail(500, { statusCode: 500, message: "Internal server error" });
  }
  if (state === "refused" || (input.role ?? "viewer") !== "super_admin") {
    return fail(403, {
      statusCode: 403,
      message: FORBIDDEN_MESSAGE,
      error: "Forbidden",
    });
  }

  const body = readBody(input.body);
  if (!body) {
    return fail(400, {
      statusCode: 400,
      message: ["rows must be an array of rows with a brand_name"],
      error: "Bad Request",
    });
  }
  if (step === "preview") {
    return ok(
      classify(
        body.rows,
        body.allowVisibleSlug,
        state === "empty" ? [] : brands,
      ),
    );
  }
  if (state === "empty") {
    return ok({
      preview: classify(body.rows, body.allowVisibleSlug, []),
      attached: [],
      slug_updated: [],
      commission_updated: [],
      skipped: [],
      errors: [],
    } satisfies BulkAttachTrackingCommitResponse);
  }
  return ok(commit(body.rows, body.allowVisibleSlug));
}
