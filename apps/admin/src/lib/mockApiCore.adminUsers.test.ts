/**
 * The admin users mock answers the Admin users page's writes as the API does
 * (#5159, the #5095 review's L5). The API rule each test mirrors is named
 * above it.
 */
import { afterEach, describe, expect, it } from "vitest";

import { mockAdminUsers } from "@/app/api/mock/data";
import { handleMockApiRequest, type MockApiResult } from "@/lib/mockApiCore";

const SEED = structuredClone(mockAdminUsers);

afterEach(() => {
  mockAdminUsers.splice(0, mockAdminUsers.length, ...structuredClone(SEED));
});

const call = (
  method: string,
  path: string[],
  body?: unknown,
  role = "super_admin",
): Promise<MockApiResult> =>
  handleMockApiRequest({
    method,
    path,
    searchParams: new URLSearchParams(),
    body,
    role,
  });

const storedAdmin = (id: string) =>
  mockAdminUsers.find((admin) => admin._id === id);

const NO_COUNTRY = "A country scope requires at least one ISO-2 country";

describe("admin users mock: the API's answers to the Admin users page (#5159)", () => {
  // AdminService.update reads the role first; requireTrimmedString refuses a
  // missing or blank one.
  it("P1 PATCH /admin/:id without a role > then 400 with the API's words, and nothing is saved", async () => {
    for (const body of [
      { scope: { kind: "country", countryCodes: ["TH"] } },
      { role: "  ", scope: { kind: "country", countryCodes: ["TH"] } },
    ]) {
      const res = await call("PATCH", ["admin", "a3"], body);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        message: "The admin role you provided is not valid.",
      });
    }
    expect(storedAdmin("a3")?.scope).toEqual({ kind: "hq" });
  });

  // requireInviteAdminGeoScope refuses an empty assignment; it never widens it.
  it("P2 PATCH /admin/:id with an empty country list > then 400, and the stored scope stays", async () => {
    const res = await call("PATCH", ["admin", "a3"], {
      role: "editor",
      scope: { kind: "country", countryCodes: [] },
    });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: NO_COUNTRY });
    expect(storedAdmin("a3")?.scope).toEqual({ kind: "hq" });
    expect(storedAdmin("a3")?.countrySet).toBe("all");
  });

  it("P3 PATCH /admin/:id with an empty region list > then 400", async () => {
    const res = await call("PATCH", ["admin", "a3"], {
      role: "editor",
      scope: { kind: "region", regionIds: [] },
    });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      message: "A region scope requires at least one region",
    });
  });

  it("P4 PATCH /admin/:id with the stored role and new countries > then both are saved", async () => {
    const res = await call("PATCH", ["admin", "a3"], {
      role: "editor",
      scope: { kind: "country", countryCodes: ["TH", "VN"] },
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      _id: "a3",
      role: "editor",
      scope: { kind: "country", countryCodes: ["TH", "VN"] },
      countrySet: ["TH", "VN"],
    });
  });

  it("P5 POST /admin/invite with an empty country list > then 400 and no admin row", async () => {
    const before = mockAdminUsers.length;
    const res = await call("POST", ["admin", "invite"], {
      email: "new.person@gogocash.co",
      role: "editor",
      scope: { kind: "country", countryCodes: [] },
    });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: NO_COUNTRY });
    expect(mockAdminUsers).toHaveLength(before);
  });

  // AdminInviteService.invite stores an invite token; the admin row is made
  // only when the invite is accepted.
  it("P6 POST /admin/invite > then 200 and no admin row until the invite is accepted", async () => {
    const before = mockAdminUsers.length;
    const res = await call("POST", ["admin", "invite"], {
      email: "new.person@gogocash.co",
      role: "editor",
      scope: { kind: "country", countryCodes: ["TH"] },
    });
    expect(res.status).toBe(200);
    expect(mockAdminUsers).toHaveLength(before);
    const list = await call("GET", ["admin"]);
    const emails = (list.body as { data: { email: string }[] }).data.map(
      (row) => row.email,
    );
    expect(emails).not.toContain("new.person@gogocash.co");
  });

  // POST /admin/forgot-password is @Public() and answers the same words for
  // any email, so it never tells which accounts exist.
  it("P7 POST /admin/forgot-password signed out > then the same answer for a known and an unknown email", async () => {
    for (const email of ["mod@gogocash.co", "nobody@gogocash.co"]) {
      const res = await call(
        "POST",
        ["admin", "forgot-password"],
        { email },
        "viewer",
      );
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        message: "If that email is registered, a reset link has been sent.",
      });
    }
  });

  it("P8 POST /admin/forgot-password with no email > then 400", async () => {
    const res = await call("POST", ["admin", "forgot-password"], { email: "" });
    expect(res.status).toBe(400);
  });

  // GET /admin reads with .select('-password').
  it("P9 GET /admin > then no row carries a password", async () => {
    const res = await call("GET", ["admin"]);
    const rows = (res.body as { data: Record<string, unknown>[] }).data;
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row).not.toHaveProperty("password");
  });
});
