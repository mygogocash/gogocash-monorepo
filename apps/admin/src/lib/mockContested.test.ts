import { afterEach, describe, expect, it, vi } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";
import { tryMockAdminV2MoneyHomeRequest } from "@/lib/mockAdminV2MoneyHome";
import {
  CONTESTED_ACCOUNTS,
  CONTESTED_CLAIMS,
  tryMockContestedRequest,
} from "@/lib/mockContested";
import { A01, A02, B1, B3 } from "@/redesign/contested/contestedFixtures";

const PREVIEW = "admin/money-operations/mycashback/preview";
const LINK = "admin/money-operations/mycashback/adjudicate";
const STRANDED = "admin/money-operations/mycashback/stranded";
const TOKEN = "tok-a01-b1-aaaaaaaaaaaa";
const KEY = "key-0001-aaaaaaaaaaaa";
const REASON = "Checked the MyCashback registration email";

type ListRow = {
  account_id: string;
  buyer_id: string | null;
  phone: string;
  email: string;
  balance_thb: string;
};

function call(method: string, route: string, body?: unknown) {
  return tryMockContestedRequest({
    method,
    path: route.split("/"),
    searchParams: new URLSearchParams(),
    body,
    role: "super_admin",
  });
}

function linkBody(over: Record<string, unknown> = {}) {
  return {
    account_id: A01,
    user_id: B1,
    reason: REASON,
    confirm: true,
    preview_token: TOKEN,
    idempotency_key: KEY,
    ...over,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("mockContested (#4197)", () => {
  it("stays out of the way unless the switch names it, and answers only the preview and Link", () => {
    expect(call("POST", PREVIEW, { account_id: A01 })).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "stranded-accounts:empty");
    expect(call("POST", PREVIEW, { account_id: A01 })).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "contested-link:board");
    expect(call("POST", PREVIEW, { account_id: A01 })).not.toBeNull();
    expect(call("POST", LINK, linkBody())).not.toBeNull();
    expect(call("GET", STRANDED)).toBeNull();
    expect(call("GET", PREVIEW)).toBeNull();
    expect(
      call("POST", "admin/money-operations/held-conversions/preview", {}),
    ).toBeNull();
  });

  it("previews each account as the list shows it, with everyone who claims it and linking on", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "contested-link:board");
    const list = tryMockAdminV2MoneyHomeRequest({
      method: "GET",
      path: STRANDED.split("/"),
      searchParams: new URLSearchParams(),
      body: undefined,
      role: "super_admin",
    });
    const rows = (list?.body as { rows: ListRow[] } | undefined)?.rows ?? [];
    expect(rows).toHaveLength(CONTESTED_ACCOUNTS.length);
    for (const row of rows) {
      const answer = call("POST", PREVIEW, { account_id: row.account_id });
      expect(answer?.status).toBe(200);
      expect(
        (answer?.body as { summary?: unknown } | undefined)?.summary,
      ).toEqual({
        account: { ...row, owner_user_id: null },
        claimants: (CONTESTED_CLAIMS[row.account_id] ?? []).map(
          (claim) => claim.claimant,
        ),
        apply_enabled: true,
      });
    }
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "contested-link:off");
    const off = call("POST", PREVIEW, { account_id: A01 });
    expect(
      (off?.body as { summary?: { apply_enabled?: boolean } } | undefined)
        ?.summary?.apply_enabled,
    ).toBe(false);
  });

  it("previews a member: a token for one the server allows, none for one it refuses, 404 for a stranger", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "contested-link:board");
    const allowed = call("POST", PREVIEW, { account_id: A01, user_id: B1 });
    const allowedBody = allowed?.body as
      | {
          preview_token?: string;
          summary?: { subject_user_id?: string; verdict?: { ok: boolean } };
        }
      | undefined;
    expect(allowed?.status).toBe(200);
    expect(allowedBody?.preview_token).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(allowedBody?.summary?.subject_user_id).toBe(B1);
    expect(allowedBody?.summary?.verdict?.ok).toBe(true);
    const refused = call("POST", PREVIEW, { account_id: A02, user_id: B3 });
    const refusedBody = refused?.body as
      { preview_token?: string; summary?: { verdict?: unknown } } | undefined;
    expect(refused?.status).toBe(200);
    expect(refusedBody?.preview_token).toBeUndefined();
    expect(refusedBody?.summary?.verdict).toMatchObject({
      ok: false,
      refusal: "settled_history_names_another_user",
    });
    expect(
      call("POST", PREVIEW, { account_id: A01, user_id: B3 }),
    ).toMatchObject({
      status: 404,
      body: { message: "That user does not exist." },
    });
    expect(
      call("POST", PREVIEW, { account_id: "665f0c0ffee0000000000aff" }),
    ).toMatchObject({
      status: 404,
      body: { message: "That MyCashback account does not exist." },
    });
    expect(call("POST", PREVIEW, { account_id: "not-an-id" })).toMatchObject({
      status: 400,
      body: {
        message: "account_id must match /^[a-f0-9]{24}$/i regular expression",
      },
    });
    expect(call("POST", PREVIEW, { account_id: A01, extra: 1 })).toMatchObject({
      status: 400,
      body: { message: "property extra should not exist" },
    });
  });

  it("Link checks the DTO first, then answers the verdict: completed for an allowed member, a 200 refusal for a refused one", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "contested-link:board");
    expect(call("POST", LINK, linkBody())).toEqual({
      status: 200,
      body: {
        linked: true,
        user_id: B1,
        account_id: A01,
        warnings: expect.any(Array),
        operation_status: "completed",
        idempotency_key: KEY,
        replayed: false,
      },
    });
    expect(
      call("POST", LINK, linkBody({ account_id: A02, user_id: B3 })),
    ).toMatchObject({
      status: 200,
      body: {
        linked: false,
        refusal: "settled_history_names_another_user",
        operation_status: "refused",
        replayed: false,
      },
    });
    expect(
      call("POST", LINK, linkBody({ reason: " too short " })),
    ).toMatchObject({
      status: 400,
      body: { message: "reason must be longer than or equal to 10 characters" },
    });
    expect(call("POST", LINK, linkBody({ confirm: "yes" }))).toMatchObject({
      status: 400,
      body: { message: "confirm must be equal to true" },
    });
    expect(
      call("POST", LINK, linkBody({ preview_token: "short" })),
    ).toMatchObject({
      status: 400,
      body: {
        message:
          "preview_token must match /^[A-Za-z0-9_-]{16,128}$/ regular expression",
      },
    });
    expect(call("POST", LINK, linkBody({ idempotency_key: "" }))).toMatchObject(
      {
        status: 400,
        body: {
          message:
            "idempotency_key must match /^[A-Za-z0-9_-]{16,128}$/ regular expression",
        },
      },
    );
    expect(call("POST", LINK, linkBody({ note: "x" }))).toMatchObject({
      status: 400,
      body: { message: "property note should not exist" },
    });
  });

  it("draws the switch off, a stale preview, could not load and a refusal", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "contested-link:off");
    expect(call("POST", LINK, linkBody())).toMatchObject({
      status: 403,
      body: {
        message:
          "Recording MyCashback ownership decisions is switched off on this server (MYCASHBACK_ADJUDICATION_ENABLED).",
      },
    });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "contested-link:stale");
    expect(call("POST", LINK, linkBody())).toMatchObject({
      status: 409,
      body: {
        message:
          "This record changed after you previewed it. Nothing was written. Preview it again.",
      },
    });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error");
    expect(call("POST", PREVIEW, { account_id: A01 })).toMatchObject({
      status: 500,
      body: { statusCode: 500, message: "Internal server error" },
    });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "contested-link:refused");
    expect(call("POST", LINK, linkBody())).toMatchObject({
      status: 403,
      body: {
        message:
          "You don't have permission for this action. Ask an administrator if you need access.",
      },
    });
  });

  it("is reached through its one hook line in mockApiCore, where only the super admin passes the write gate", async () => {
    const send = (role: string) =>
      handleMockApiRequest({
        method: "POST",
        path: PREVIEW.split("/"),
        searchParams: new URLSearchParams(),
        body: { account_id: A01 },
        role,
      });
    expect(await send("super_admin")).toMatchObject({
      status: 404,
      body: { message: `Mock endpoint not found: POST /${PREVIEW}` },
    });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "contested-link:board");
    const answer = await send("super_admin");
    expect(answer.status).toBe(200);
    expect(
      (
        answer.body as
          { summary?: { account?: { account_id?: string } } } | undefined
      )?.summary?.account?.account_id,
    ).toBe(A01);
    expect(await send("admin")).toMatchObject({
      status: 403,
      body: {
        message:
          'Forbidden: this action requires the "adminUsers:manage" permission.',
      },
    });
  });
});
