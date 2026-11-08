import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ADMIN_V2_ADMIN_ROLE_CHANGED_CODE,
  ADMIN_V2_ADMIN_ROLE_CHANGED_MESSAGE,
  ADMIN_V2_ADMIN_SCOPE_CHANGED_CODE,
  ADMIN_V2_ADMIN_SCOPE_CHANGED_MESSAGE,
  adminV2AdminUpdateConflict,
} from "@gogocash/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { mockAdminUsers } from "@/app/api/mock/data";
import { handleMockApiRequest, type MockApiResult } from "@/lib/mockApiCore";

/**
 * #5705 (founder decision, 7 Nov 2026): PATCH /admin/:id refuses a save made
 * from an older read. The mock answers as the API does: the same contract
 * rule (`adminV2AdminUpdateConflict`), the same 409 codes and words, nothing
 * saved, and no check when `expectedRole` and `expectedScope` are left out.
 * The API side is read from source, so a rename fails here instead of
 * silently matching nothing.
 */

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
/** A missing file reads as "", so the source checks below fail by name. */
const read = (path: string) => {
  const full = resolve(REPO_ROOT, path);
  return existsSync(full) ? readFileSync(full, "utf8") : "";
};

const API_CHECK = read("apps/api/src/admin/admin-expected-role.ts");
const API_SERVICE = read("apps/api/src/admin/admin.service.ts");
const API_DTO = read("apps/api/src/admin/dto/update-admin.dto.ts");
const API_ALLOWLIST = read("apps/api/src/common/feature-error-codes.ts");

const SEED = structuredClone(mockAdminUsers);

afterEach(() => {
  mockAdminUsers.splice(0, mockAdminUsers.length, ...structuredClone(SEED));
});

const patch = (id: string, body: unknown): Promise<MockApiResult> =>
  handleMockApiRequest({
    method: "PATCH",
    path: ["admin", id],
    searchParams: new URLSearchParams(),
    body,
    role: "super_admin",
  });

const stored = (id: string) => mockAdminUsers.find((row) => row._id === id);

const ROLE_CHANGED = {
  statusCode: 409,
  code: ADMIN_V2_ADMIN_ROLE_CHANGED_CODE,
  message: ADMIN_V2_ADMIN_ROLE_CHANGED_MESSAGE,
};
const SCOPE_CHANGED = {
  statusCode: 409,
  code: ADMIN_V2_ADMIN_SCOPE_CHANGED_CODE,
  message: ADMIN_V2_ADMIN_SCOPE_CHANGED_MESSAGE,
};

describe("PATCH /admin/:id expected role and countries: mock and API agree (#5705)", () => {
  describe("the API source", () => {
    it("declares the contract codes, allowlists them, and throws them with the contract words", () => {
      expect(API_CHECK).toMatch(
        new RegExp(
          `const ADMIN_ROLE_CHANGED = '${ADMIN_V2_ADMIN_ROLE_CHANGED_CODE}'`,
        ),
      );
      expect(API_CHECK).toMatch(
        new RegExp(
          `const ADMIN_SCOPE_CHANGED = '${ADMIN_V2_ADMIN_SCOPE_CHANGED_CODE}'`,
        ),
      );
      expect(API_CHECK).toContain("ADMIN_V2_ADMIN_ROLE_CHANGED_MESSAGE");
      expect(API_CHECK).toContain("ADMIN_V2_ADMIN_SCOPE_CHANGED_MESSAGE");
      expect(API_CHECK).toContain("adminV2AdminUpdateConflict(");
      expect(API_ALLOWLIST).toContain(`'${ADMIN_V2_ADMIN_ROLE_CHANGED_CODE}'`);
      expect(API_ALLOWLIST).toContain(`'${ADMIN_V2_ADMIN_SCOPE_CHANGED_CODE}'`);
    });

    it("runs the check in AdminService.update and takes both fields in the DTO", () => {
      expect(API_SERVICE).toContain("assertAdminSaveNotStale(");
      expect(API_DTO).toMatch(/expectedRole\?: string \| null;/);
      expect(API_DTO).toMatch(/expectedScope\?: AdminGeoScopeDto \| null;/);
    });
  });

  describe("the contract rule", () => {
    it.each([
      ["no expected value", "viewer", {}, null],
      ["the same role", "viewer", { expectedRole: "viewer" }, null],
      [
        "another role",
        "viewer",
        { expectedRole: "editor" },
        ADMIN_V2_ADMIN_ROLE_CHANGED_CODE,
      ],
      ["no role and an expected blank", undefined, { expectedRole: "" }, null],
      [
        "a role and an expected blank",
        "viewer",
        { expectedRole: "" },
        ADMIN_V2_ADMIN_ROLE_CHANGED_CODE,
      ],
      [
        "no role and an expected role",
        undefined,
        { expectedRole: "viewer" },
        ADMIN_V2_ADMIN_ROLE_CHANGED_CODE,
      ],
    ] as const)("%s > %s", (_label, role, expected, answer) => {
      expect(
        adminV2AdminUpdateConflict({ role, scope: { kind: "hq" } }, expected),
      ).toBe(answer);
    });

    it("compares countries and regions as sets, and head office by kind", () => {
      const country = (...codes: string[]) => ({
        kind: "country" as const,
        countryCodes: codes,
      });
      const region = (...ids: string[]) => ({
        kind: "region" as const,
        regionIds: ids,
      });
      const check = (
        scope: Parameters<typeof adminV2AdminUpdateConflict>[0]["scope"],
        expectedScope: Parameters<
          typeof adminV2AdminUpdateConflict
        >[0]["scope"],
      ) =>
        adminV2AdminUpdateConflict(
          { role: "viewer", scope },
          { expectedScope },
        );

      expect(check(country("TH", "VN"), country("VN", "TH"))).toBeNull();
      expect(check(country("TH"), country("TH", "VN"))).toBe(
        ADMIN_V2_ADMIN_SCOPE_CHANGED_CODE,
      );
      expect(check(country("TH", "VN"), country("TH"))).toBe(
        ADMIN_V2_ADMIN_SCOPE_CHANGED_CODE,
      );
      expect(check(region("sea"), region("sea"))).toBeNull();
      expect(check(region("sea"), region("eu"))).toBe(
        ADMIN_V2_ADMIN_SCOPE_CHANGED_CODE,
      );
      expect(check({ kind: "hq" }, { kind: "hq" })).toBeNull();
      expect(check({ kind: "hq" }, country("TH"))).toBe(
        ADMIN_V2_ADMIN_SCOPE_CHANGED_CODE,
      );
      expect(check(country("TH"), { kind: "hq" })).toBe(
        ADMIN_V2_ADMIN_SCOPE_CHANGED_CODE,
      );
    });

    it("answers the role refusal first when both changed", () => {
      expect(
        adminV2AdminUpdateConflict(
          { role: "viewer", scope: { kind: "hq" } },
          {
            expectedRole: "editor",
            expectedScope: { kind: "country", countryCodes: ["TH"] },
          },
        ),
      ).toBe(ADMIN_V2_ADMIN_ROLE_CHANGED_CODE);
    });
  });

  describe("the mock", () => {
    it("given a role changed after the page read it > then 409 ADMIN_ROLE_CHANGED, and nothing is saved", async () => {
      const res = await patch("a3", {
        role: "admin",
        expectedRole: "viewer",
      });

      expect(res.status).toBe(409);
      expect(res.body).toEqual(ROLE_CHANGED);
      expect(stored("a3")?.role).toBe("editor");
    });

    it("given countries changed after the page read them > then 409 ADMIN_SCOPE_CHANGED, and nothing is saved", async () => {
      const res = await patch("a3", {
        role: "admin",
        scope: { kind: "country", countryCodes: ["TH"] },
        expectedRole: "editor",
        expectedScope: { kind: "country", countryCodes: ["TH"] },
      });

      expect(res.status).toBe(409);
      expect(res.body).toEqual(SCOPE_CHANGED);
      expect(stored("a3")).toMatchObject({
        role: "editor",
        scope: { kind: "hq" },
        countrySet: "all",
      });
    });

    it("given the role and countries the page read > then the save goes ahead", async () => {
      const res = await patch("a3", {
        role: "admin",
        expectedRole: "editor",
        expectedScope: { kind: "hq" },
      });

      expect(res.status).toBe(200);
      expect(stored("a3")?.role).toBe("admin");
    });

    it.each([
      ["left out", {}],
      ["null", { expectedRole: null, expectedScope: null }],
    ])(
      "given the expected values %s > then the save behaves as before",
      async (_label, extra) => {
        const res = await patch("a3", { role: "admin", ...extra });

        expect(res.status).toBe(200);
        expect(stored("a3")?.role).toBe("admin");
      },
    );

    it("given stored countries in another order and case > then they match", async () => {
      const row = stored("a3");
      if (!row) throw new Error("seed admin a3 is missing");
      row.scope = { kind: "country", countryCodes: ["TH", "VN"] };
      row.countrySet = ["TH", "VN"];

      const res = await patch("a3", {
        role: "admin",
        expectedScope: { kind: "country", countryCodes: ["vn", "TH"] },
      });

      expect(res.status).toBe(200);
      expect(stored("a3")?.role).toBe("admin");
    });

    it.each([
      ["an expected role that is a number", { expectedRole: 7 }],
      ["an expected role over 64 characters", { expectedRole: "r".repeat(65) }],
      [
        "expected countries of an unknown kind",
        { expectedScope: { kind: "world" } },
      ],
    ])(
      "given %s > then 400, as the API's DTO answers",
      async (_label, extra) => {
        const res = await patch("a3", { role: "admin", ...extra });

        expect(res.status).toBe(400);
        expect(stored("a3")?.role).toBe("editor");
      },
    );
  });
});
