import { afterEach, describe, expect, it, vi } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";
import { tryMockHeldConversionsRequest } from "@/lib/mockHeldConversions";
import {
  BOARD_REVIEW_ROWS,
  BOARD_ROWS,
  boardList,
  emptyList,
} from "@/redesign/held/heldFixtures";

const PATH = "admin/money-operations/held-conversions";

function call(method = "GET", path = PATH, query = "") {
  return tryMockHeldConversionsRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body: undefined,
    role: "viewer",
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("mockHeldConversions (#4202)", () => {
  it("stays out of the way unless the switch names it, so the dashboard keeps its list", () => {
    expect(call()).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "missing-orders:empty");
    expect(call()).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:board");
    expect(call()).toBeNull();
  });

  it("draws the boards' rows, nothing held, could not load and the HQ-only refusal", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "held-conversions:board");
    expect(call()).toEqual({ status: 200, body: boardList });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "held-conversions:empty");
    expect(call()).toEqual({ status: 200, body: emptyList });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "held-conversions:error");
    expect(call()).toEqual({
      status: 500,
      body: {
        statusCode: 500,
        message: "Internal server error",
        timestamp: expect.any(String),
        path: `/${PATH}`,
      },
    });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused");
    expect(call()).toEqual({
      status: 403,
      body: {
        statusCode: 403,
        message: "Money and attribution decisions are HQ-only.",
        timestamp: expect.any(String),
        path: `/${PATH}`,
      },
    });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused,held-conversions:board");
    expect(call()?.status).toBe(200);
  });

  it("answers the list read, the preview and the decide, and nothing else", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "held-conversions:board");
    expect(call("POST", PATH)).toBeNull();
    expect(call("GET", `${PATH}/preview`)).toBeNull();
    expect(call("GET", "admin/money-operations/unclaimed")).toBeNull();
    expect(call("POST", `${PATH}/preview`)).not.toBeNull();
    expect(call("POST", `${PATH}/decide`)).not.toBeNull();
  });

  it("the board's counts and payout totals add up to its rows", () => {
    const count = (key: "flag_reason" | "evidence", value: string) =>
      BOARD_ROWS.filter((row) => row[key] === value).length;
    expect(boardList.total).toBe(BOARD_ROWS.length);
    for (const [reason, n] of Object.entries(boardList.by_reason)) {
      expect(count("flag_reason", reason)).toBe(n);
    }
    for (const [bucket, n] of Object.entries(boardList.evidence)) {
      expect(count("evidence", bucket)).toBe(n);
    }
    for (const [currency, total] of Object.entries(
      boardList.payout_by_currency,
    )) {
      // Every board payout has exactly two decimals, so whole cents add exactly.
      const cents = BOARD_ROWS.filter((row) => row.currency === currency)
        .map((row) => Number(String(row.payout).replace(".", "")))
        .reduce((sum, value) => sum + value, 0);
      expect(
        `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`,
      ).toBe(total);
    }
  });

  it("is wired into mockApiCore: the switch reaches the page, and unset keeps the four THB rows", async () => {
    const get = () =>
      handleMockApiRequest({
        method: "GET",
        path: PATH.split("/"),
        searchParams: new URLSearchParams(),
        body: undefined,
        role: "viewer",
      });
    expect(((await get()).body as { total: number }).total).toBe(4);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "held-conversions:board");
    expect(((await get()).body as { total: number }).total).toBe(10);
  });
});

const PREVIEW_TOKEN = "tok-90401-aaaaaaaa";
const KEY = "key-000000000000001";

function post(route: "preview" | "decide", body: unknown) {
  return tryMockHeldConversionsRequest({
    method: "POST",
    path: `${PATH}/${route}`.split("/"),
    searchParams: new URLSearchParams(),
    body,
    role: "super_admin",
  });
}

function decideBody(
  id: string,
  decision: string,
  extra: Record<string, unknown> = {},
) {
  return {
    conversion_id: id,
    decision,
    reason: "Matched the order in the partner export",
    confirm: true,
    preview_token: PREVIEW_TOKEN,
    idempotency_key: KEY,
    ...extra,
  };
}

describe("mockHeldConversions preview and decide (#4202 slice 2)", () => {
  it("previews a board row with a token, a 15-minute expiry and what Keep would do, whatever the list switch says", () => {
    const answer = post("preview", { conversion_id: "90411" });
    expect(answer?.status).toBe(200);
    const body = answer?.body as {
      preview_token: string;
      expires_at: string;
      summary: {
        conversion_id: string;
        release: { possible: boolean };
        keep: { possible: boolean; effect: string; refusal: unknown };
      };
    };
    expect(body.preview_token).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    const minutes = (Date.parse(body.expires_at) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14);
    expect(minutes).toBeLessThanOrEqual(15);
    expect(body.summary.conversion_id).toBe("90411");
    expect(body.summary.release.possible).toBe(true);
    expect(body.summary.keep).toEqual({
      possible: true,
      effect:
        "Stays held and unpaid. A later reviewed release is still possible.",
      refusal: null,
      note_only: false,
      current_note: null,
    });
  });

  it("previews a row already kept as the API does since founder option B (#5218 round 3): Keep changes the note only, with the current note; Release as before", () => {
    const body = post("preview", { conversion_id: "90455" })?.body as {
      summary: {
        release: { possible: boolean };
        keep: Record<string, unknown>;
      };
    };
    expect(body.summary.keep).toEqual({
      possible: true,
      effect:
        "Changes the note only. The hold, its status and the money stay as they are.",
      refusal: null,
      note_only: true,
      current_note: "Asked the partner for the order export",
    });
    expect(body.summary.release.possible).toBe(true);
  });

  it("refuses a preview with the API's words: blank, unknown field, unknown conversion", () => {
    expect(post("preview", { conversion_id: "  " })).toMatchObject({
      status: 400,
      body: {
        message: "conversion_id must be longer than or equal to 1 characters",
      },
    });
    expect(
      post("preview", { conversion_id: "90401", note: "x" }),
    ).toMatchObject({
      status: 400,
      body: { message: "property note should not exist" },
    });
    expect(post("preview", { conversion_id: "99999" })).toMatchObject({
      status: 404,
      body: {
        message: "That conversion does not exist.",
        path: `/${PATH}/preview`,
      },
    });
  });

  it("decides by the row: a release it can take, the two it cannot, a keep, and a repeat keep", () => {
    expect(post("decide", decideBody("90401", "release"))).toEqual({
      status: 200,
      body: {
        released: true,
        conversion_id: "90401",
        restored_status: "approved",
        operation_status: "completed",
        idempotency_key: KEY,
        replayed: false,
      },
    });
    expect(post("decide", decideBody("90433", "release"))).toEqual({
      status: 200,
      body: {
        released: false,
        reason: "original_status_not_releasable",
        operation_status: "refused",
        idempotency_key: KEY,
        replayed: false,
      },
    });
    expect(post("decide", decideBody("90480", "release"))?.body).toMatchObject({
      released: false,
      reason: "fx_pending",
      operation_status: "refused",
    });
    expect(post("decide", decideBody("90452", "keep"))).toEqual({
      status: 200,
      body: {
        kept: true,
        conversion_id: "90452",
        operation_status: "completed",
        idempotency_key: KEY,
        replayed: false,
      },
    });
    // #5218 round 3 (option B): on a kept row a different note is a note
    // change, and the same note after trimming is refused.
    expect(post("decide", decideBody("90455", "keep"))).toEqual({
      status: 200,
      body: {
        kept: true,
        note_updated: true,
        conversion_id: "90455",
        operation_status: "completed",
        idempotency_key: KEY,
        replayed: false,
      },
    });
    expect(
      post(
        "decide",
        decideBody("90455", "keep", {
          reason: "  Asked the partner for the order export ",
        }),
      ),
    ).toEqual({
      status: 200,
      body: {
        kept: false,
        reason: "already_kept",
        operation_status: "refused",
        idempotency_key: KEY,
        replayed: false,
      },
    });
  });

  it("refuses a decide with the DTO's words first, then an unknown conversion", () => {
    expect(
      post("decide", decideBody("90401", "keep", { note: "x" }))?.body,
    ).toMatchObject({
      message: "property note should not exist",
    });
    expect(
      post("decide", decideBody("90401", "keep", { reason: "  too short " }))
        ?.body,
    ).toMatchObject({
      message: "reason must be longer than or equal to 10 characters",
    });
    expect(
      post("decide", decideBody("90401", "keep", { confirm: "yes" }))?.body,
    ).toMatchObject({
      message: "confirm must be equal to true",
    });
    expect(
      post("decide", decideBody("90401", "keep", { preview_token: undefined }))
        ?.body,
    ).toMatchObject({
      message:
        "preview_token must match /^[A-Za-z0-9_-]{16,128}$/ regular expression",
    });
    expect(
      post("decide", decideBody("90401", "keep", { idempotency_key: "short" }))
        ?.body,
    ).toMatchObject({
      message:
        "idempotency_key must match /^[A-Za-z0-9_-]{16,128}$/ regular expression",
    });
    expect(post("decide", decideBody("90401", "approve"))?.body).toMatchObject({
      message: "decision must be one of the following values: release, keep",
    });
    expect(post("decide", decideBody("99999", "keep"))).toMatchObject({
      status: 404,
      body: { message: "That conversion does not exist." },
    });
  });

  it("draws stale, refused and could-not-load decisions from NEXT_PUBLIC_ADMIN_V2_MOCK", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "held-decision:stale");
    expect(post("decide", decideBody("90401", "keep"))).toMatchObject({
      status: 409,
      body: {
        message:
          "This record changed after you previewed it. Nothing was written. Preview it again.",
      },
    });
    expect(post("preview", { conversion_id: "90401" })?.status).toBe(200);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "held-decision:refused");
    for (const route of ["preview", "decide"] as const) {
      expect(post(route, decideBody("90401", "keep"))).toMatchObject({
        status: 403,
        body: {
          message:
            "You don't have permission for this action. Ask an administrator if you need access.",
        },
      });
    }
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error");
    for (const route of ["preview", "decide"] as const) {
      expect(post(route, decideBody("90401", "keep"))).toMatchObject({
        status: 500,
        body: { message: "Internal server error", path: `/${PATH}/${route}` },
      });
    }
  });

  it("is reached through mockApiCore's existing hook, where mockApiCore lets only the super admin write", async () => {
    const send = (role: string) =>
      handleMockApiRequest({
        method: "POST",
        path: `${PATH}/preview`.split("/"),
        searchParams: new URLSearchParams(),
        body: { conversion_id: "90401" },
        role,
      });
    expect((await send("super_admin")).status).toBe(200);
    expect(await send("admin")).toMatchObject({
      status: 403,
      body: {
        message:
          'Forbidden: this action requires the "adminUsers:manage" permission.',
      },
    });
  });
});

/** A held row's #5185 facts, as the list and the preview send them. */
type ReviewRow = {
  conversion_id: string;
  ordered_at?: string | null;
  source?: string | null;
  user_id?: string | null;
  memberName?: { displayName: string | null; source: string | null };
  click_proof?: {
    window_days: number;
    this_shop_clicks: number | null;
    other_clicks: number | null;
    first_link_at: string | null;
  } | null;
  release: {
    possible: boolean;
    restores_to: string | null;
    refusal: string | null;
  };
};

function rowsOf(answer: ReturnType<typeof call>): ReviewRow[] {
  const body = answer?.body as { rows: ReviewRow[] };
  return body.rows;
}

function summaryOf(answer: ReturnType<typeof post>): ReviewRow {
  expect(answer?.status).toBe(200);
  const body = answer?.body as { summary: ReviewRow };
  return body.summary;
}

describe("mockHeldConversions review facts (#5185)", () => {
  it("every list row carries its order date and network; only include_review=true adds the member, D3's name and the click proof", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "held-conversions:board");
    const plain = rowsOf(call());
    expect(plain).toHaveLength(10);
    for (const row of plain) {
      expect(row.ordered_at).toMatch(/^2026-10-\d\dT/);
      expect(row).toHaveProperty("source");
      expect(row).not.toHaveProperty("user_id");
      expect(row).not.toHaveProperty("memberName");
      expect(row).not.toHaveProperty("click_proof");
    }
    // The API's DTO reads only true: any other value is the plain list.
    for (const query of ["include_review=false", "include_review=1"]) {
      expect(rowsOf(call("GET", PATH, query))).toEqual(plain);
    }
    const reviewed = rowsOf(call("GET", PATH, "include_review=true"));
    expect(reviewed).toEqual(BOARD_REVIEW_ROWS);
    const byId = new Map(reviewed.map((row) => [row.conversion_id, row]));
    // 90418's member has no username: the cell shows the user ID alone.
    expect(byId.get("90418")).toMatchObject({
      user_id: "6650a1b2c3d4e5f6a7b83e10",
      memberName: { displayName: null, source: null },
    });
    // 90472 is held as an order dated before the member's first link.
    const predates = byId.get("90472");
    expect(
      Date.parse(String(predates?.click_proof?.first_link_at)),
    ).toBeGreaterThan(Date.parse(String(predates?.ordered_at)));
    // 90455 has no recorded click: none on this shop, and no first link.
    expect(byId.get("90455")?.click_proof).toEqual({
      window_days: 30,
      this_shop_clicks: 0,
      other_clicks: 0,
      first_link_at: null,
    });
    for (const row of reviewed) {
      expect(row.user_id).toMatch(/^[0-9a-f]{24}$/);
    }
  });

  it("held-decision:unread draws the API's preview when the click proof could not be read: Release off as click_proof_unread, the decide refuses it, Keep still answers (founder decision, 7 Nov 2026)", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "held-decision:unread");
    const reviewed = summaryOf(
      post("preview", { conversion_id: "90411", include_review: true }),
    );
    expect(reviewed).toMatchObject({
      user_id: "6650a1b2c3d4e5f6a74f2a91",
      memberName: { displayName: "nok_sirin", source: "username" },
      click_proof: null,
      release: {
        possible: false,
        restores_to: null,
        refusal: "click_proof_unread",
      },
      keep: { possible: true },
    });
    // The classic panel's preview (no include_review) is refused the same
    // way, and still carries no member or proof.
    const classic = summaryOf(post("preview", { conversion_id: "90411" }));
    expect(classic.release).toEqual({
      possible: false,
      restores_to: null,
      refusal: "click_proof_unread",
    });
    expect(classic).not.toHaveProperty("click_proof");
    // A row the release path refuses anyway keeps its own refusal.
    expect(
      summaryOf(post("preview", { conversion_id: "90433" })).release.refusal,
    ).toBe("original_status_not_releasable");
    expect(post("decide", decideBody("90411", "release"))?.body).toMatchObject({
      released: false,
      reason: "click_proof_unread",
      operation_status: "refused",
    });
    expect(post("decide", decideBody("90411", "keep"))?.body).toMatchObject({
      kept: true,
      operation_status: "completed",
    });
    vi.unstubAllEnvs();
    expect(
      summaryOf(post("preview", { conversion_id: "90411" })).release.possible,
    ).toBe(true);
  });

  it("the preview takes include_review as the API's DTO does: true adds the member and the click proof, any other value adds nothing", () => {
    const asked = post("preview", {
      conversion_id: "90411",
      include_review: true,
    });
    expect(summaryOf(asked)).toMatchObject({
      conversion_id: "90411",
      ordered_at: "2026-10-19T06:40:00.000Z",
      source: null,
      user_id: "6650a1b2c3d4e5f6a74f2a91",
      memberName: { displayName: "nok_sirin", source: "username" },
      click_proof: {
        window_days: 30,
        this_shop_clicks: 1,
        other_clicks: 0,
        first_link_at: "2026-10-05T09:10:00.000Z",
      },
    });
    for (const value of ["yes", false, undefined]) {
      const answer = post("preview", {
        conversion_id: "90411",
        include_review: value,
      });
      const summary = summaryOf(answer);
      expect(summary.ordered_at).toBe("2026-10-19T06:40:00.000Z");
      expect(summary).not.toHaveProperty("user_id");
      expect(summary).not.toHaveProperty("memberName");
      expect(summary).not.toHaveProperty("click_proof");
    }
  });
});
