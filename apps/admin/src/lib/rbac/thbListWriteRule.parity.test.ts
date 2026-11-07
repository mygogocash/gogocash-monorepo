/**
 * #5287 (founder, 6 Nov 2026): the membership tiers and the subscription
 * plans are one THB list each, so Thailand's. The pages offer a tier or plan
 * write only to the admins the API takes it from (`canMutateThbList` in
 * geoScope.ts, read through `usePermissions`). This reads the API sources
 * and pins each rule the page copies: the scope helper, the controllers that
 * call it on every write, and the class role. If a test here fails, the API
 * rule moved: move the page rule with it.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { canMutateThbList, type AdminCountrySet } from "./geoScope";

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const read = (path: string) => readFileSync(resolve(REPO_ROOT, path), "utf8");
const GEO_SCOPE = read("apps/api/src/admin/scope/admin-geo-scope.ts");
const MEMBERSHIP = read(
  "apps/api/src/admin/membership/membership.controller.ts",
);
const SUBSCRIPTIONS = read(
  "apps/api/src/admin/subscriptions/subscriptions.controller.ts",
);
const PERMISSIONS_HOOK = read("apps/admin/src/hooks/usePermissions.ts");
const PAGES = [
  "apps/admin/src/redesign/membership/MembershipPage.tsx",
  "apps/admin/src/components/membership/MembershipManagement.tsx",
  "apps/admin/src/redesign/subscription/SubscriptionPage.tsx",
  "apps/admin/src/components/subscription/SubscriptionManagement.tsx",
];

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** A member's text: its signature, found once, to its closing brace. */
function member(source: string, signature: string, close = "\n  }\n") {
  expect(count(source, signature), signature).toBe(1);
  const from = source.indexOf(signature);
  const end = source.indexOf(close, from);
  expect(end, `${signature} closes`).toBeGreaterThan(from);
  return source.slice(from, end);
}

/** Its lines, trimmed, blank lines and comments dropped. */
function code(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("//"));
}

/** The calls in a body that can refuse, in order. */
function refusals(body: string): string[] {
  return [
    ...body.matchAll(
      /\b((?:this\.)?(?:assert|require)[A-Za-z]*)\(|throw new ([A-Za-z]+)\(/g,
    ),
  ].map((m) => m[1] ?? `throw ${m[2]}`);
}

const CONTROLLERS = [
  {
    name: "MembershipController",
    source: MEMBERSHIP,
    gate: "private async requireThbTierWrite(",
    call: "await this.requireThbTierWrite(req),",
    scopeStep: "this.requireMemberWriteAccess",
    writes: ["async createTier(", "async updateTier(", "async deleteTier("],
  },
  {
    name: "SubscriptionsController",
    source: SUBSCRIPTIONS,
    gate: "private async requireThbPlanWrite(",
    call: "await this.requireThbPlanWrite(req),",
    scopeStep: "this.requireSubscriptionAccess",
    writes: ["async createPlan(", "async updatePlan(", "async deletePlan("],
  },
];

describe("tier and plan write rule, as the API applies it (#5287)", () => {
  it("scope: the API takes a THB list write from markets that include Thailand, and refuses no market at all", () => {
    const market = GEO_SCOPE.match(
      /^export const THB_LIST_MARKET = '([A-Z]{2})';$/m,
    );
    expect(market?.[1]).toBe("TH");
    expect(
      code(
        member(GEO_SCOPE, "export function assertCanMutateThbList(", "\n}\n"),
      ),
    ).toEqual([
      "export function assertCanMutateThbList(",
      "access: AdminGeoAccess,",
      "message: string,",
      "): void {",
      "if (isEmptyCountryAssignment(access.countrySet)) {",
      "throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);",
      "}",
      "if (!countrySetIncludes(access.countrySet, THB_LIST_MARKET)) {",
      "throw new ForbiddenException(message);",
      "}",
    ]);
    expect(
      code(member(GEO_SCOPE, "function countrySetIncludes(", "\n}\n")),
    ).toEqual([
      "function countrySetIncludes(",
      "countrySet: AdminCountrySet,",
      "code: string | null | undefined,",
      "): boolean {",
      "if (isHqCountrySet(countrySet)) return true;",
      "const iso2 = toIso2Server(code);",
      "return Boolean(iso2 && countrySet.includes(iso2));",
    ]);
    expect(
      code(
        member(GEO_SCOPE, "export function isEmptyCountryAssignment(", "\n}\n"),
      ),
    ).toEqual([
      "export function isEmptyCountryAssignment(countrySet: AdminCountrySet): boolean {",
      "return !isHqCountrySet(countrySet) && countrySet.length === 0;",
    ]);
  });

  it.each(CONTROLLERS)(
    "guards: $name is Super Admin only, and every write passes the Thailand rule before the service",
    ({ source, gate, call, scopeStep, writes }) => {
      expect(count(source, "@Roles('superadmin')")).toBe(1);
      expect(count(source, "@UseGuards(AuthAdminGuard, RolesGuard)")).toBe(1);
      // No route of the class sets a role of its own.
      expect([...source.matchAll(/@Roles\(/g)]).toHaveLength(1);
      const name = gate.replace("private async ", "").replace("(", "");
      expect(refusals(member(source, gate))).toEqual([
        name,
        "requireAdminActor", // a signed-in admin (401)
        scopeStep, // no scope service: refused, never head office
        "requireAdminGeoAccess", // a malformed scope
        "assertCanMutateThbList", // markets that include Thailand
      ]);
      for (const write of writes) {
        const body = member(source, write);
        expect(count(body, call), write).toBe(1);
        expect(refusals(body), write).toEqual([`this.${name}`]);
      }
      expect(count(source, call)).toBe(writes.length);
    },
  );

  it("pages: the hook's rule is the country set through `canMutateThbList`, and the tier and plan pages read it", () => {
    expect(
      count(
        PERMISSIONS_HOOK,
        "    canMutateThbList: canMutateThbList(access.countrySet, access.scope.kind),",
      ),
    ).toBe(1);
    for (const path of PAGES) {
      const page = read(path);
      expect(count(page, "canMutateThbList"), path).toBeGreaterThan(0);
      // The worldwide rule refuses a Thailand team, so it never gates them.
      expect(count(page, "canMutateGlobal"), path).toBe(0);
    }
  });

  it("scope: head office, a region and a country team change a tier or plan on the page exactly when the API takes it", () => {
    const scopes: AdminCountrySet[] = [
      "all",
      ["TH"],
      ["VN", "TH"],
      ["TH", "VN", "MY"],
      ["VN"],
      ["VN", "LA"],
      [],
    ];
    const taken: string[] = [];
    for (const countrySet of scopes) {
      // assertCanMutateThbList, as pinned above.
      const api =
        countrySet === "all" ||
        (countrySet.length > 0 && countrySet.includes("TH"));
      const label = JSON.stringify(countrySet);
      expect(canMutateThbList(countrySet), label).toBe(api);
      if (api) taken.push(label);
    }
    expect(taken).not.toHaveLength(0);
    expect(taken.length).toBeLessThan(scopes.length);
  });
});
