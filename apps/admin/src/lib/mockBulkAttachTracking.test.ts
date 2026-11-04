/**
 * Mock `POST /brand/bulk-attach-tracking/{preview,commit}` for page 43 (#4231),
 * through the mockApiCore hook, with the empty, error and refused states.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  BulkAttachTrackingCommitResponse,
  BulkAttachTrackingPreviewResponse,
  BulkAttachTrackingRow,
} from "@/lib/api";
import { handleMockApiRequest, type MockApiResult } from "@/lib/mockApiCore";
import {
  __resetMockBulkAttachForTest,
  type MockBulkAttachCommit,
  type MockBulkAttachFileRow,
  type MockBulkAttachPreview,
} from "@/lib/mockBulkAttachTracking";
import { __resetRolesForTest } from "@/lib/rbac/roleStore";

/**
 * Compile-time parity: the mock keeps its own copy of the client's shapes
 * (it cannot import lib/api without a cycle). Each side must be assignable to
 * the other, so a shape change on either side fails `npm run typecheck`.
 */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const PARITY: [
  Same<MockBulkAttachFileRow, BulkAttachTrackingRow>,
  Same<MockBulkAttachPreview, BulkAttachTrackingPreviewResponse>,
  Same<MockBulkAttachCommit, BulkAttachTrackingCommitResponse>,
] = [true, true, true];

const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";

const link = (campaign: number) =>
  `https://brand.sjv.io/c/6999675/1001/${campaign}`;

const ROWS: BulkAttachTrackingRow[] = [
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
  { brand_name: "Samsonite", slug: "samsonite-th" },
  {
    brand_name: "Ray-Ban",
    campaign_id: 5007,
    tracking_link: link(5007),
    slug: "ray-ban",
  },
  { brand_name: "Bad Link", campaign_id: 1, tracking_link: "http://x.test/1" },
  {
    brand_name: "Nike TH",
    campaign_id: 5001,
    tracking_link: link(9999),
  },
  // A rate for a brand with no Impact link to put it on.
  {
    brand_name: "Puma TH",
    commission_type: "percent",
    default_rate: 5,
  },
];

beforeEach(() => {
  __resetRolesForTest();
  __resetMockBulkAttachForTest();
  vi.unstubAllEnvs();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const call = (
  step: "preview" | "commit",
  body: unknown,
  role = "super_admin",
): Promise<MockApiResult> =>
  handleMockApiRequest({
    method: "POST",
    path: ["brand", "bulk-attach-tracking", step],
    searchParams: new URLSearchParams(),
    body,
    role,
  });

const indexes = (list: { row_index: number }[]) =>
  list.map((row) => row.row_index);

describe("mock bulk attach Impact links: the shapes", () => {
  it("match the client's types (checked by tsc)", () => {
    expect(PARITY).toEqual([true, true, true]);
  });
});

describe("mock bulk attach Impact links: the dry run", () => {
  it("classifies each row the way the server does", async () => {
    const res = await call("preview", { rows: ROWS });
    expect(res.status).toBe(200);
    const body = res.body as BulkAttachTrackingPreviewResponse;
    expect(indexes(body.matched)).toEqual([0, 6]);
    expect(indexes(body.commission_update)).toEqual([1]);
    expect(indexes(body.already_has_link)).toEqual([2]);
    expect(indexes(body.slug_conflict)).toEqual([3]);
    expect(indexes(body.unmatched)).toEqual([4, 9]);
    expect(indexes(body.slug_blocked_visible)).toEqual([5, 6]);
    expect(indexes(body.invalid)).toEqual([7, 8]);
    expect(body.invalid.map((row) => row.reason)).toEqual([
      "untrusted_or_malformed_impact_url",
      "campaign_id_mismatch_or_unparseable_path",
    ]);
    expect(body.matched[1]).toMatchObject({
      will_attach_tracking: true,
      will_update_slug: false,
      reason: "slug_blocked_visible_tracking_still_attachable",
    });
    expect(body.commission_update[0]).toMatchObject({
      will_update_commission: true,
      commission_type: "percent",
      proposed_commissions: [{ Commission: "7%" }],
    });
    expect(body.summary).toMatchObject({
      total: ROWS.length,
      matched: 2,
      slug_blocked_visible: 2,
      slug_updates: 0,
    });
  });

  it("with the tick, live addresses become address changes", async () => {
    const res = await call("preview", {
      rows: ROWS,
      confirm_visible_slug_overwrite: true,
    });
    const body = res.body as BulkAttachTrackingPreviewResponse;
    expect(body.slug_blocked_visible).toEqual([]);
    expect(indexes(body.matched)).toEqual([0, 5, 6]);
    expect(body.summary.slug_updates).toBe(2);
  });

  it("refuses a body with no rows list", async () => {
    const res = await call("preview", { rows: "nope" });
    expect(res.status).toBe(400);
  });

  it("gives a percent rate its member rate, and marks a flat one manual, as the server does", async () => {
    const res = await call("preview", {
      rows: [
        ROWS[1],
        {
          brand_name: "Sephora TH",
          campaign_id: 7002,
          commission_type: "flat",
          default_rate: 1290,
          currency: "thb",
        },
        // #5176: a flat rate needs a 3-letter currency.
        {
          brand_name: "Sephora TH",
          campaign_id: 7002,
          commission_type: "flat",
          default_rate: 50,
        },
      ],
    });
    const body = res.body as BulkAttachTrackingPreviewResponse;
    expect(body.commission_update[0]).toMatchObject({
      commission_type: "percent",
      proposed_commissions: [{ Commission: "7%" }],
      proposed_commission_store: 5.6,
      fee_percent: 20,
    });
    expect(body.commission_update[1]).toMatchObject({
      commission_type: "flat",
      proposed_commissions: [{ Commission: "THB 1290.00" }],
      commission_note: "flat – manual",
    });
    expect(
      body.commission_update[1]?.proposed_commission_store,
    ).toBeUndefined();
    expect(body.invalid).toEqual([
      expect.objectContaining({
        row_index: 2,
        status: "invalid_commission",
        reason: "flat_currency_must_be_3_letter_code",
      }),
    ]);

    const commit = (await call("commit", { rows: [ROWS[1]] }))
      .body as BulkAttachTrackingCommitResponse;
    expect(commit.commission_updated).toEqual([
      expect.objectContaining({
        brand_name: "Adidas TH",
        commission_store: 5.6,
      }),
    ]);
  });
});

// #5466: the server with PROGRAM_MANUAL_FEE_ENABLED=1 keeps a Manual program's
// typed member rate. The fixture's Lush TH link is a Manual program, so its
// percent rate row says member_rate_kept and carries no member rate, in the
// dry run and in the apply's answer.
describe("mock bulk attach Impact links: a Manual program's member rate (#5466)", () => {
  const KEPT: BulkAttachTrackingRow = {
    brand_name: "Lush TH",
    campaign_id: 7003,
    commission_type: "percent",
    default_rate: 7,
  };

  it("the dry run marks the rate row kept, with the partner rate and no member rate", async () => {
    const body = (await call("preview", { rows: [ROWS[1], KEPT] }))
      .body as BulkAttachTrackingPreviewResponse;

    expect(body.commission_update).toHaveLength(2);
    expect(body.commission_update[0]).toMatchObject({
      brand_name: "Adidas TH",
      proposed_commission_store: 5.6,
    });
    expect(body.commission_update[0]).not.toHaveProperty("member_rate_kept");
    expect(body.commission_update[1]).toMatchObject({
      brand_name: "Lush TH",
      status: "commission-update",
      will_update_commission: true,
      commission_type: "percent",
      proposed_commissions: [{ Commission: "7%" }],
      member_rate_kept: true,
    });
    expect(body.commission_update[1]).not.toHaveProperty(
      "proposed_commission_store",
    );
  });

  it("the apply writes the partner rate only and says the member rate was kept", async () => {
    const body = (await call("commit", { rows: [ROWS[1], KEPT] }))
      .body as BulkAttachTrackingCommitResponse;

    expect(body.commission_updated).toEqual([
      expect.objectContaining({
        brand_name: "Adidas TH",
        commission_store: 5.6,
      }),
      expect.objectContaining({
        brand_name: "Lush TH",
        commission_type: "percent",
        commissions: [{ Commission: "7%" }],
        member_rate_kept: true,
      }),
    ]);
    expect(body.commission_updated[0]).not.toHaveProperty("member_rate_kept");
    expect(body.commission_updated[1]).not.toHaveProperty("commission_store");
  });

  it("a flat rate on the Manual program is the server's flat – manual row, not kept", async () => {
    const body = (
      await call("preview", {
        rows: [
          {
            brand_name: "Lush TH",
            campaign_id: 7003,
            commission_type: "flat",
            default_rate: 50,
            currency: "THB",
          },
        ],
      })
    ).body as BulkAttachTrackingPreviewResponse;

    expect(body.commission_update[0]).toMatchObject({
      commission_type: "flat",
      commission_note: "flat – manual",
    });
    expect(body.commission_update[0]).not.toHaveProperty("member_rate_kept");
  });
});

describe("mock bulk attach Impact links: the apply", () => {
  it("writes the matched rows, and a second dry run sees them linked", async () => {
    const res = await call("commit", { rows: ROWS });
    expect(res.status).toBe(200);
    const body = res.body as BulkAttachTrackingCommitResponse;
    expect(body.attached.map((row) => row.brand_name)).toEqual([
      "Nike TH",
      "Ray-Ban",
    ]);
    expect(body.commission_updated.map((row) => row.brand_name)).toEqual([
      "Adidas TH",
    ]);
    expect(body.slug_updated).toEqual([]);
    expect(indexes(body.skipped).sort((a, b) => a - b)).toEqual([
      2, 3, 4, 5, 7, 8, 9,
    ]);
    expect(body.errors).toEqual([]);

    const again = (await call("preview", { rows: ROWS }))
      .body as BulkAttachTrackingPreviewResponse;
    expect(indexes(again.already_has_link)).toContain(0);
  });

  it("with the tick, changes the live addresses too", async () => {
    const res = await call("commit", {
      rows: ROWS,
      confirm_visible_slug_overwrite: true,
    });
    const body = res.body as BulkAttachTrackingCommitResponse;
    expect(body.slug_updated).toEqual([
      expect.objectContaining({
        brand_name: "Samsonite",
        previous_shop_slug: "samsonite",
        shop_slug: "samsonite-th",
      }),
      expect.objectContaining({
        brand_name: "Ray-Ban",
        previous_shop_slug: "rayban",
        shop_slug: "ray-ban",
      }),
    ]);
  });
});

describe("mock bulk attach Impact links: who may, and the drawn states", () => {
  it.each(["viewer", "editor", "admin"])(
    "refuses %s with the server's words, for the dry run and the apply",
    async (role) => {
      for (const step of ["preview", "commit"] as const) {
        const res = await call(step, { rows: ROWS }, role);
        expect(res.status).toBe(403);
        expect((res.body as { message: string }).message).toBe(FORBIDDEN);
      }
    },
  );

  it("bulk-attach:empty finds no brand, so there is nothing to apply", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "bulk-attach:empty");
    const body = (await call("preview", { rows: ROWS }))
      .body as BulkAttachTrackingPreviewResponse;
    expect(body.matched).toEqual([]);
    expect(body.commission_update).toEqual([]);
    expect(body.slug_blocked_visible).toEqual([]);
    expect(body.unmatched.length).toBeGreaterThan(0);
  });

  it("bulk-attach:error is a 500 and bulk-attach:refused a 403", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "bulk-attach:error");
    expect((await call("preview", { rows: ROWS })).status).toBe(500);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused");
    const refused = await call("commit", { rows: ROWS });
    expect(refused.status).toBe(403);
    expect((refused.body as { message: string }).message).toBe(FORBIDDEN);
  });

  it("answers nothing else", async () => {
    const res = await handleMockApiRequest({
      method: "GET",
      path: ["brand", "bulk-attach-tracking", "preview"],
      searchParams: new URLSearchParams(),
      body: undefined,
      role: "super_admin",
    });
    expect(res.status).not.toBe(200);
  });
});
