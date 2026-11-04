import { describe, expect, it, vi } from "vitest";

const mockClient = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/axios/client", () => ({ default: mockClient }));

import {
  adjudicateMyCashback,
  applyPartnerRefresh,
  claimAttach,
  decideHeldConversion,
  describeRefreshResult,
  formatAmounts,
  listHeldConversions,
  listHeldConversionsForReview,
  listUnclaimedConversions,
  newIdempotencyKey,
  previewClaimAttach,
  previewHeldConversion,
  previewMyCashbackAdjudication,
  previewPartnerRefresh,
} from "./moneyOperationsApi";

const confirm = {
  reason: "Matched the partner order export",
  confirm: true as const,
  preview_token: "preview-token-000000000001",
  idempotency_key: "idem-key-000000000001",
};

describe("moneyOperationsApi (#2889)", () => {
  it("talks to the real /admin/money-operations routes", async () => {
    mockClient.get.mockResolvedValue({ data: { rows: [] } });
    mockClient.post.mockResolvedValue({ data: { ok: true } });

    await listHeldConversions();
    await previewHeldConversion("4242");
    await decideHeldConversion({
      ...confirm,
      conversion_id: "4242",
      decision: "release",
    });
    await previewMyCashbackAdjudication({ account_id: "b".repeat(24) });
    await adjudicateMyCashback({
      ...confirm,
      account_id: "b".repeat(24),
      user_id: "a".repeat(24),
    });
    await previewPartnerRefresh("2026-08");
    await applyPartnerRefresh({ ...confirm, cohort: "2026-08" });

    expect(mockClient.get).toHaveBeenCalledWith(
      "/admin/money-operations/held-conversions",
    );
    expect(mockClient.post.mock.calls.map((call) => call[0])).toEqual([
      "/admin/money-operations/held-conversions/preview",
      "/admin/money-operations/held-conversions/decide",
      "/admin/money-operations/mycashback/preview",
      "/admin/money-operations/mycashback/adjudicate",
      "/admin/money-operations/involve-refresh/preview",
      "/admin/money-operations/involve-refresh/apply",
    ]);
    expect(mockClient.post.mock.calls[1][1]).toEqual({
      ...confirm,
      conversion_id: "4242",
      decision: "release",
    });
  });

  it("shows the server's exact amounts per currency, never a sum", () => {
    expect(formatAmounts({ THB: "12.3456", USD: "7" })).toBe(
      "THB 12.3456 · USD 7",
    );
    expect(formatAmounts({})).toBe("—");
    expect(formatAmounts(undefined)).toBe("—");
  });

  it("says what a month refresh skipped, not only what it passed on", () => {
    expect(
      describeRefreshResult({
        operation_status: "completed",
        replayed: false,
        ingested: 6,
        skipped_backwards: 1,
      }),
    ).toBe(
      "Refreshed: 6 rows passed on · 1 skipped (would move backwards). Logged in activity.",
    );
    // #4157: rows held back by the never-stored floor are named, not hidden,
    // with the floor month the API reports.
    expect(
      describeRefreshResult({
        operation_status: "completed",
        replayed: false,
        ingested: 1,
        skipped_never_stored_before_floor: 7990,
        never_stored_floor_cohort: "2026-03",
      }),
    ).toBe(
      "Refreshed: 1 rows passed on · 7990 never-stored rows before 2026-03 not imported. Logged in activity.",
    );
    expect(
      describeRefreshResult({
        operation_status: "completed",
        replayed: false,
        ingested: 0,
        skipped_never_stored_before_floor: 3,
      }),
    ).toBe(
      "Refreshed: 0 rows passed on · 3 never-stored rows before the floor month not imported. Logged in activity.",
    );
    expect(
      describeRefreshResult({
        operation_status: "completed",
        replayed: false,
        ingested: 0,
        partner_read_failed: true,
      }),
    ).toContain("Involve could not be read");
    expect(
      describeRefreshResult({
        operation_status: "refused",
        replayed: false,
        reason: "reconciliation_disabled",
      }),
    ).toBe("Not applied: reconciliation_disabled.");
  });

  it("page 17's held list asks for the Review panel's facts with include_review=true (#5185)", async () => {
    mockClient.get.mockClear();
    mockClient.get.mockResolvedValue({ data: { rows: [] } });

    await listHeldConversionsForReview();
    await listHeldConversions();

    expect(mockClient.get.mock.calls).toEqual([
      [
        "/admin/money-operations/held-conversions",
        { params: { include_review: true } },
      ],
      ["/admin/money-operations/held-conversions"],
    ]);
  });

  it("the held preview sends include_review only when page 17 asks; the classic panel's body is unchanged (#5185)", async () => {
    mockClient.post.mockClear();
    mockClient.post.mockResolvedValue({ data: { summary: {} } });

    await previewHeldConversion("4242", { includeReview: true });
    await previewHeldConversion("4243");
    await previewHeldConversion("4244", { includeReview: false });

    expect(mockClient.post.mock.calls).toEqual([
      [
        "/admin/money-operations/held-conversions/preview",
        { conversion_id: "4242", include_review: true },
      ],
      [
        "/admin/money-operations/held-conversions/preview",
        { conversion_id: "4243" },
      ],
      [
        "/admin/money-operations/held-conversions/preview",
        { conversion_id: "4244" },
      ],
    ]);
  });

  it("makes a distinct request id per attempt that passes the server's format", () => {
    const a = newIdempotencyKey();
    const b = newIdempotencyKey();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
  });

  it("talks to the Unclaimed list and the claim-attach routes (#3108 slice 3)", async () => {
    mockClient.get.mockClear();
    mockClient.post.mockClear();
    mockClient.get.mockResolvedValue({ data: { rows: [], total: 0 } });
    mockClient.post.mockResolvedValue({ data: { ok: true } });
    const member = "a".repeat(24);
    const body = {
      conversion_id: "900003516",
      user_id: member,
      order_id: "2208017777777",
    };

    await listUnclaimedConversions({ page: 2, limit: 25 });
    await listUnclaimedConversions();
    await previewClaimAttach(body);
    await claimAttach({ ...confirm, ...body });

    expect(mockClient.get.mock.calls).toEqual([
      ["/admin/money-operations/unclaimed", { params: { page: 2, limit: 25 } }],
      ["/admin/money-operations/unclaimed", { params: {} }],
    ]);
    expect(mockClient.post.mock.calls).toEqual([
      ["/admin/money-operations/claim-attach/preview", body],
      ["/admin/money-operations/claim-attach", { ...confirm, ...body }],
    ]);
  });
});
