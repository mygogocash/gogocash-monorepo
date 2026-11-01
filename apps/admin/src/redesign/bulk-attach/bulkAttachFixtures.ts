/**
 * Test fixtures for page 43 (#4231), in the server's shapes
 * (`BulkAttachTrackingPreviewResponse`, `BulkAttachTrackingCommitResponse`).
 */
import type {
  BulkAttachTrackingCommitResponse,
  BulkAttachTrackingPreviewResponse,
  BulkAttachTrackingPreviewRow,
  BulkAttachTrackingRow,
} from "@/lib/api";

const link = (campaign: number) =>
  `https://brand.sjv.io/c/6999675/1001/${campaign}`;

/** The file the dry run below answers: seven rows, one of each outcome. */
export const FIXTURE_FILE_ROWS: BulkAttachTrackingRow[] = [
  { brand_name: "Nike TH", campaign_id: 5001, tracking_link: link(5001) },
  {
    brand_name: "Adidas TH",
    campaign_id: 7001,
    commission_type: "percent",
    default_rate: 7,
  },
  { brand_name: "Sephora TH", campaign_id: 7002, tracking_link: link(7002) },
  { brand_name: "Uniqlo", slug: "uniqlo" },
  { brand_name: "Zalora", campaign_id: 5005, tracking_link: link(5005) },
  {
    brand_name: "Puma TH",
    campaign_id: 5006,
    tracking_link: link(5006),
    commission_type: "percent",
    default_rate: 5,
  },
  { brand_name: "Bad Link", campaign_id: 1, tracking_link: "http://x.test/1" },
];

/** The same file as a CSV, for the page's file picker. */
export const FIXTURE_CSV = [
  "brand_name,campaign_id,tracking_link,slug,commission_type,default_rate",
  `Nike TH,5001,${link(5001)},,,`,
  "Adidas TH,7001,,,percent,7",
  `Sephora TH,7002,${link(7002)},,,`,
  "Uniqlo,,,uniqlo,,",
  `Zalora,5005,${link(5005)},,,`,
  `Puma TH,5006,${link(5006)},,percent,5`,
  "Bad Link,1,http://x.test/1,,,",
].join("\n");

function row(
  index: number,
  status: BulkAttachTrackingPreviewRow["status"],
  extra: Partial<BulkAttachTrackingPreviewRow> = {},
): BulkAttachTrackingPreviewRow {
  const file = FIXTURE_FILE_ROWS[index]!;
  return {
    row_index: index,
    brand_name: file.brand_name,
    campaign_id: file.campaign_id ?? 0,
    tracking_link: file.tracking_link ?? "",
    status,
    will_attach_tracking: false,
    will_update_slug: false,
    will_update_commission: false,
    ...extra,
  };
}

const percent = (rate: number) => ({
  will_update_commission: true,
  commission_type: "percent" as const,
  proposed_commissions: [{ Commission: `${rate}%` }],
  fee_percent: 20,
});

function preview(
  lists: Partial<Omit<BulkAttachTrackingPreviewResponse, "summary">>,
): BulkAttachTrackingPreviewResponse {
  const full = {
    matched: lists.matched ?? [],
    unmatched: lists.unmatched ?? [],
    already_has_link: lists.already_has_link ?? [],
    commission_update: lists.commission_update ?? [],
    invalid: lists.invalid ?? [],
    slug_blocked_visible: lists.slug_blocked_visible ?? [],
    slug_conflict: lists.slug_conflict ?? [],
  };
  return {
    ...full,
    summary: {
      total: FIXTURE_FILE_ROWS.length,
      matched: full.matched.length,
      unmatched: full.unmatched.length,
      already_has_link: full.already_has_link.length,
      commission_update: full.commission_update.length,
      invalid: full.invalid.length,
      slug_blocked_visible: full.slug_blocked_visible.length,
      slug_conflict: full.slug_conflict.length,
      slug_updates: [...full.matched, ...full.commission_update].filter(
        (r) => r.will_update_slug,
      ).length,
    },
  };
}

/** 1A: two links, two rates, four skipped (already, clash, not found, error). */
export const FIXTURE_PREVIEW: BulkAttachTrackingPreviewResponse = preview({
  matched: [
    row(0, "matched", { brand_id: "b-nike", will_attach_tracking: true }),
    row(5, "matched", {
      brand_id: "b-puma",
      will_attach_tracking: true,
      ...percent(5),
    }),
  ],
  commission_update: [
    row(1, "commission-update", {
      brand_id: "b-adidas",
      existing_integration_id: "i-adidas",
      ...percent(7),
    }),
  ],
  already_has_link: [
    row(2, "already-has-link", {
      brand_id: "b-sephora",
      existing_integration_id: "i-sephora",
    }),
  ],
  slug_conflict: [
    row(3, "slug_conflict", {
      brand_id: "b-uniqlo",
      proposed_shop_slug: "uniqlo",
      reason: "shop_slug_already_used",
    }),
  ],
  unmatched: [row(4, "unmatched")],
  invalid: [
    row(6, "invalid_link", { reason: "untrusted_or_malformed_impact_url" }),
  ],
});

/** 1E: every row already linked or with no brand found. */
export const FIXTURE_NOTHING_PREVIEW: BulkAttachTrackingPreviewResponse =
  preview({
    already_has_link: [
      row(2, "already-has-link", {
        brand_id: "b-sephora",
        existing_integration_id: "i-sephora",
      }),
    ],
    unmatched: [row(4, "unmatched")],
  });

/**
 * 1B: Samsonite links and asks about its live address; Ray-Ban is the live
 * address only, so it waits on the tick.
 */
export const FIXTURE_LIVE_ADDRESS_PREVIEW: BulkAttachTrackingPreviewResponse =
  preview({
    matched: [
      {
        ...row(0, "matched", {
          brand_id: "b-samsonite",
          will_attach_tracking: true,
          current_shop_slug: "samsonite",
          proposed_shop_slug: "samsonite-th",
          shop_visible: true,
          reason: "slug_blocked_visible_tracking_still_attachable",
        }),
        brand_name: "Samsonite",
      },
    ],
    slug_blocked_visible: [
      {
        ...row(0, "slug_blocked_visible", {
          brand_id: "b-samsonite",
          will_attach_tracking: true,
          current_shop_slug: "samsonite",
          proposed_shop_slug: "samsonite-th",
          shop_visible: true,
          reason: "visible_shop_requires_confirm_visible_slug_overwrite",
        }),
        brand_name: "Samsonite",
      },
      {
        ...row(1, "slug_blocked_visible", {
          brand_id: "b-rayban",
          current_shop_slug: "rayban",
          proposed_shop_slug: "ray-ban",
          shop_visible: true,
          reason: "visible_shop_requires_confirm_visible_slug_overwrite",
        }),
        brand_name: "Ray-Ban",
      },
    ],
  });

/** 1E: every row has an error in the file, so no brand was looked up. */
export const FIXTURE_ALL_INVALID_PREVIEW: BulkAttachTrackingPreviewResponse =
  preview({
    invalid: [
      row(0, "invalid_link", {
        reason: "campaign_id_mismatch_or_unparseable_path",
      }),
      row(6, "invalid_link", { reason: "untrusted_or_malformed_impact_url" }),
    ],
  });

/** 1E: no row has a brand with the exact name. */
export const FIXTURE_ALL_UNMATCHED_PREVIEW: BulkAttachTrackingPreviewResponse =
  preview({ unmatched: [row(0, "unmatched"), row(4, "unmatched")] });

/** A live shop address the file would change (Uniqlo: uniqlo-th → uniqlo). */
const LIVE_UNIQLO = row(3, "slug_blocked_visible", {
  brand_id: "b-uniqlo",
  current_shop_slug: "uniqlo-th",
  proposed_shop_slug: "uniqlo",
  shop_visible: true,
  reason: "visible_shop_requires_confirm_visible_slug_overwrite",
});

/** 1B: the file only changes a live shop address; nothing else is saved. */
export const FIXTURE_LIVE_ONLY_PREVIEW: BulkAttachTrackingPreviewResponse =
  preview({ slug_blocked_visible: [LIVE_UNIQLO] });

/** 1B: a rate update (no link) beside a live shop address. */
export const FIXTURE_RATE_AND_LIVE_PREVIEW: BulkAttachTrackingPreviewResponse =
  preview({
    commission_update: [
      row(1, "commission-update", {
        brand_id: "b-adidas",
        existing_integration_id: "i-adidas",
        ...percent(7),
      }),
    ],
    slug_blocked_visible: [LIVE_UNIQLO],
  });

/**
 * An already-linked brand whose live address the file would change: the
 * server lists the row under already_has_link and slug_blocked_visible.
 */
export const FIXTURE_LINKED_LIVE_PREVIEW: BulkAttachTrackingPreviewResponse =
  preview({
    already_has_link: [
      row(2, "already-has-link", {
        brand_id: "b-sephora",
        existing_integration_id: "i-sephora",
        current_shop_slug: "sephora",
        proposed_shop_slug: "sephora-th",
        shop_visible: true,
      }),
    ],
    slug_blocked_visible: [
      row(2, "slug_blocked_visible", {
        brand_id: "b-sephora",
        current_shop_slug: "sephora",
        proposed_shop_slug: "sephora-th",
        shop_visible: true,
        reason: "visible_shop_requires_confirm_visible_slug_overwrite",
      }),
    ],
  });

/** Two skips with their own words: an address twice in the file, and a rate for a brand with no Impact link. */
export const FIXTURE_SKIP_REASONS_PREVIEW: BulkAttachTrackingPreviewResponse =
  preview({
    slug_conflict: [
      row(3, "slug_conflict", {
        brand_id: "b-uniqlo",
        proposed_shop_slug: "uniqlo",
        reason: "duplicate_slug_in_csv_batch",
      }),
    ],
    unmatched: [
      row(1, "unmatched", {
        reason: "no_existing_impact_for_commission_update",
      }),
    ],
  });

/** 1C: Nike and Puma linked, Adidas's rate updated, Puma's rate failed. */
export const FIXTURE_APPLIED: BulkAttachTrackingCommitResponse = {
  preview: FIXTURE_PREVIEW,
  attached: [
    {
      brand_id: "b-nike",
      brand_name: "Nike TH",
      integration_id: "i-nike",
      campaign_id: 5001,
      tracking_link: link(5001),
    },
    {
      brand_id: "b-puma",
      brand_name: "Puma TH",
      integration_id: "i-puma",
      campaign_id: 5006,
      tracking_link: link(5006),
    },
  ],
  slug_updated: [],
  commission_updated: [
    {
      brand_id: "b-adidas",
      brand_name: "Adidas TH",
      integration_id: "i-adidas",
      commission_type: "percent",
      commissions: [{ Commission: "7%" }],
    },
  ],
  skipped: [
    FIXTURE_PREVIEW.already_has_link[0]!,
    FIXTURE_PREVIEW.slug_conflict[0]!,
    FIXTURE_PREVIEW.unmatched[0]!,
    FIXTURE_PREVIEW.invalid[0]!,
  ],
  errors: [
    {
      row_index: 5,
      brand_id: "b-puma",
      brand_name: "Puma TH",
      reason: "Impact integration not found.",
    },
  ],
};
