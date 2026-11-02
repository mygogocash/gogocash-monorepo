import { afterEach, describe, expect, it, vi } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";
import { tryMockHeldConversionsRequest } from "@/lib/mockHeldConversions";
import { BOARD_ROWS, boardList, emptyList } from "@/redesign/held/heldFixtures";

const PATH = "admin/money-operations/held-conversions";

function call(method = "GET", path = PATH) {
  return tryMockHeldConversionsRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(),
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
        keep: { possible: boolean; effect: string };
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
    });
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

  it("decides by the row: a release it can take, the two it cannot, and a keep", () => {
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
    expect(post("decide", decideBody("90455", "keep"))).toEqual({
      status: 200,
      body: {
        kept: true,
        conversion_id: "90455",
        operation_status: "completed",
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
