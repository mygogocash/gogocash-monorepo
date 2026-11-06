/**
 * #5158: the withdraw fee coupons page offers a write only to the admins the
 * API takes it from (`feeCouponWriteAccess` and `feeCouponNeedsSuperadmin` in
 * feeCouponsModel.ts). This reads the API service and pins each rule those
 * two copy, at the method that applies it. If a test here fails, the API rule
 * moved: move the page rule with it. #5216: `feeCouponRowControls` offers
 * Switch off to every writer because the API skips the Super Admin rule for
 * a write that only switches a coupon off (RT4).
 *
 * RT5 to RT7 (#5158 review L2) go past the service: the controller's guards
 * and RolesGuard's rank path, the API's role names and ranks, and its scope
 * helpers. They work out from those sources which admins the API takes a
 * write from and check `feeCouponWriteAccess` gives the same answer, so a
 * renamed role, a new guard or a widened scope fails here, not on a 403.
 * RT8 pins every refusing call in the writes, in order, so a new one fails.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  ADMIN_GEO_SCOPE_KINDS,
  ROLES,
  canFetchForCountrySet,
  canMutateGlobalBrand,
  type AdminCountrySet,
} from "@/lib/rbac";

import { feeCouponWriteAccess } from "./feeCouponsModel";

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const read = (path: string) => readFileSync(resolve(REPO_ROOT, path), "utf8");
const SERVICE = read(
  "apps/api/src/admin/withdraw-fee-coupons/withdraw-fee-coupons.service.ts",
);
const CONTROLLER = read(
  "apps/api/src/admin/withdraw-fee-coupons/withdraw-fee-coupons.controller.ts",
);
const GUARD = read("apps/api/src/admin/roles.guard.ts");
const ROLE_SCHEMA = read(
  "apps/api/src/admin/user-admin/schemas/user-admin.schema.ts",
);
const GEO_SCOPE = read("apps/api/src/admin/scope/admin-geo-scope.ts");
const PERMISSIONS_HOOK = read("apps/admin/src/hooks/usePermissions.ts");

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/**
 * A member's text: its signature, found once, to its closing brace. A class
 * member closes at two spaces, a module function at none.
 */
function member(
  signature: string,
  source = SERVICE,
  close = "\n  }\n",
): string {
  expect(count(source, signature), signature).toBe(1);
  const from = source.indexOf(signature);
  const end = source.indexOf(close, from);
  expect(end, `${signature} closes`).toBeGreaterThan(from);
  return source.slice(from, end);
}

function moduleFunction(source: string, signature: string): string {
  return member(signature, source, "\n}\n");
}

/** Its lines, trimmed, blank lines dropped. */
function lines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Its lines without the comments. */
function code(text: string): string[] {
  return lines(text).filter((line) => !line.startsWith("//"));
}

/** One decorator call: `@Name(...)`, one level of nested parentheses. */
const DECORATOR = /@[A-Za-z]+\((?:[^()]|\([^()]*\))*\)/g;

/**
 * Every decorator between the previous member (or statement) and a
 * signature found once, comments skipped, so one above a comment still
 * counts. Anything else in that stretch fails the test.
 */
function decorators(source: string, signature: string): string[] {
  expect(count(source, signature), signature).toBe(1);
  const above = source.slice(0, source.indexOf(signature)).split("\n");
  above.pop(); // the signature line's own indent
  const kept: string[] = [];
  for (let at = above.length - 1; at >= 0; at -= 1) {
    const line = above[at]!.replace(/\s+\/\/.*$/, "").trim();
    if (
      line === "" ||
      line.startsWith("//") ||
      line.startsWith("/*") ||
      line.startsWith("*")
    ) {
      continue;
    }
    const ends = line === "}" || line.endsWith(";") || line.endsWith("{");
    if (ends && !line.startsWith("@")) break;
    kept.unshift(line);
  }
  const text = kept.join(" ");
  expect(
    text.replace(DECORATOR, "").trim(),
    `only decorators above ${signature}`,
  ).toBe("");
  return text.match(DECORATOR) ?? [];
}

/**
 * The calls that can refuse a write, in order: every `assert*` and
 * `require*` helper and every `throw new`, so a new refusal shows here.
 */
function refusals(body: string): string[] {
  return [
    ...body.matchAll(
      /\b((?:this\.)?(?:assert|require)[A-Za-z]*)\(|throw new ([A-Za-z]+)\(/g,
    ),
  ].map((m) => m[1] ?? `throw ${m[2]}`);
}

/** A `const NAME: Record<...> = { key: 'value' | number, ... };` block. */
function record(source: string, header: string): Map<string, string> {
  expect(count(source, header), header).toBe(1);
  const from = source.indexOf(header) + header.length;
  const block = source.slice(from, source.indexOf("\n};", from));
  const entries = new Map<string, string>();
  for (const line of lines(block)) {
    const entry = line.match(/^([a-z_]+): (?:'([a-z_]+)'|(\d+)),$/);
    expect(entry, `${header} ${line}`).toBeTruthy();
    entries.set(entry![1]!, entry![2] ?? entry![3]!);
  }
  return entries;
}

/** The first group of the first match of a pattern, which must match. */
function captured(text: string, pattern: RegExp): string {
  const found = text.match(pattern);
  expect(found, String(pattern)).toBeTruthy();
  return found![1]!;
}

const WRITES = ["async create(", "async update("];

/** `user-admin.schema.ts`, as RT6 pins it. */
const API_RANK = record(
  ROLE_SCHEMA,
  "const ROLE_RANK: Record<AdminRole, number> = {",
);
const API_UI_ROLE = record(
  ROLE_SCHEMA,
  "const UI_ROLE_TO_API: Record<string, AdminRole> = {",
);

function apiNormalizeRole(role: string | undefined): string | undefined {
  if (role == null) return undefined;
  return API_UI_ROLE.get(role) ?? role;
}

/** The API's `roleHasAccess`, line for line (RT6 pins its lines). */
function apiRoleHasAccess(actual: string | undefined, required: string) {
  const a = apiNormalizeRole(actual) ?? "viewer";
  const req = apiNormalizeRole(required) ?? required;
  return Number(API_RANK.get(a) ?? -1) >= Number(API_RANK.get(req));
}

/** RolesGuard's built-in test: a missing role counts as `viewer`. */
function apiIsBuiltInRole(role: string | undefined): boolean {
  return API_RANK.has(apiNormalizeRole(role || undefined) ?? "viewer");
}

/** `@Roles(...)` on create and update, the floor RolesGuard checks (RT5). */
const GUARD_FLOOR = captured(
  decorators(CONTROLLER, "async create(").join("\n"),
  /^@Roles\('([a-z_]+)'\)$/m,
);
/** The service's rank floor for every write (RT1). */
const WRITE_FLOOR = captured(
  member("private assertCanMutateCoupons("),
  /if \(!roleHasAccess\(actor\.role, '([a-z_]+)'\)\) \{/,
);
/** The rank that may save a waiver, a fixed amount, 100% or no limit (RT2). */
const ELEVATED_FLOOR = captured(
  member("private assertActorMayManagePrivilege("),
  /if \(roleHasAccess\(actor\.role, '([a-z_]+)'\)\) \{/,
);

/**
 * True when the API takes a fee coupon write from this role, at head office.
 * RolesGuard lets a built-in role through on rank and a custom role through
 * on `coupon:manage` (taken as held: the most a custom role can have); the
 * service then asks its own rank of the role on the token.
 */
function apiTakesWrite(role: string | undefined): boolean {
  const guard = apiRoleHasAccess(role, GUARD_FLOOR) || !apiIsBuiltInRole(role);
  return guard && apiRoleHasAccess(role, WRITE_FLOOR);
}

describe("fee coupon write rule, as the API applies it (#5158)", () => {
  // RT1
  it("rank: create and update refuse any role below approver, by built-in rank", () => {
    expect(lines(member("private assertCanMutateCoupons("))).toEqual([
      "private assertCanMutateCoupons(actor: AdminActor): void {",
      "if (!roleHasAccess(actor.role, 'approver')) {",
      "throw new ForbiddenException(",
      `"You don't have permission to manage withdraw fee coupons.",`,
      ");",
      "}",
    ]);
    for (const write of WRITES) {
      expect(
        count(member(write), "this.assertCanMutateCoupons(actor);"),
        write,
      ).toBe(1);
    }
  });

  // RT2
  it("privilege: a waiver, a fixed amount, no limit and 100% need a superadmin, on create and update", () => {
    expect(lines(member("private isElevatedCouponPrivilege("))).toEqual([
      "private isElevatedCouponPrivilege(shape: CouponPrivilegeShape): boolean {",
      "if (shape.unlimited_quantity) return true;",
      "if (shape.discount_mode === 'waive') return true;",
      "if (shape.discount_mode === 'fixed') return true;",
      "if (shape.discount_mode === 'percent' && shape.discount_value >= 100) {",
      "return true;",
      "}",
      "return false;",
    ]);
    const privilege = member("private assertActorMayManagePrivilege(");
    expect(
      count(privilege, "if (roleHasAccess(actor.role, 'superadmin')) {"),
    ).toBe(1);
    expect(
      count(privilege, "if (this.isElevatedCouponPrivilege(shape)) {"),
    ).toBe(1);
    for (const write of WRITES) {
      expect(
        count(member(write), "this.assertActorMayManagePrivilege(actor, {"),
        write,
      ).toBe(1);
    }
  });

  // RT3
  it("scope: create and update refuse a country team and markets without Thailand", () => {
    expect(count(SERVICE, "const FEE_COUPON_MARKET = 'TH';")).toBe(1);
    for (const write of WRITES) {
      const body = member(write);
      expect(count(body, "assertCanMutateGlobal(access);"), write).toBe(1);
      expect(
        count(body, "assertInScope([FEE_COUPON_MARKET], access.countrySet);"),
        write,
      ).toBe(1);
    }
  });

  // RT4
  it("switch off: only a write whose one key is disabled: true skips the Super Admin rule, on update only (#5216)", () => {
    expect(lines(member("private isSwitchOffOnly("))).toEqual([
      "private isSwitchOffOnly(dto: UpdateWithdrawFeeCouponDto): boolean {",
      "if (dto.disabled !== true) return false;",
      "return Object.entries(dto).every(",
      "([key, value]) => key === 'disabled' || value === undefined,",
      ");",
    ]);
    expect(count(SERVICE, "isSwitchOffOnly(")).toBe(2);
    expect(count(member("async create("), "isSwitchOffOnly(")).toBe(0);
    const update = lines(member("async update("));
    const gate = "if (!this.isSwitchOffOnly(dto)) {";
    expect(update.filter((line) => line === gate)).toHaveLength(1);
    const at = update.indexOf(gate);
    expect(update.slice(at, at + 9)).toEqual([
      gate,
      "this.assertActorMayManagePrivilege(actor, {",
      "discount_mode: discountMode,",
      "discount_value:",
      "discountMode === 'waive' ? 0 : Number(discountValue ?? 0),",
      "unlimited_quantity: nextUnlimited,",
      "});",
      "}",
      "if (dto.start_at || dto.end_at) {",
    ]);
  });

  // RT5
  it("guards: create and update pass RolesGuard at support or on coupon:manage, with no money approval, then run the service's rules on the token's role", () => {
    expect(
      decorators(CONTROLLER, "export class WithdrawFeeCouponsController {"),
    ).toEqual([
      "@ApiTags('Withdraw Fee Coupons')",
      "@Controller('admin/withdraw-fee-coupons')",
      "@UseGuards(AuthAdminGuard, RolesGuard)",
      "@ApiSecurity('access-token')",
      "@ApiBearerAuth()",
    ]);
    expect(decorators(CONTROLLER, "async create(")).toEqual([
      "@Post()",
      "@Roles('support')",
      "@RequirePermission('coupon:manage')",
    ]);
    expect(decorators(CONTROLLER, "async update(")).toEqual([
      "@Patch(':id')",
      "@Roles('support')",
      "@RequirePermission('coupon:manage')",
    ]);
    // The class's two guards are the only ones anywhere in the controller.
    expect(
      [...CONTROLLER.matchAll(/@UseGuards\(([^)]*)\)/g)].map((m) => m[1]),
    ).toEqual(["AuthAdminGuard, RolesGuard"]);
    // `@MoneyApproval()` would refuse every admin without withdraw:approve
    // (no Admin or Super Admin holds it) once WITHDRAW_APPROVAL_ACCOUNTANT_ONLY
    // is on, so the page's rank rule would no longer hold.
    expect(count(CONTROLLER, "MoneyApproval")).toBe(0);
    for (const [write, call] of [
      [
        "async create(",
        "return this.service.create(dto, requireAdminActor(req), access);",
      ],
      [
        "async update(",
        "return this.service.update(id, dto, requireAdminActor(req), access);",
      ],
    ] as const) {
      const body = lines(member(write, CONTROLLER));
      expect(body, write).toContain(
        "const access = await this.requireFeeCouponAccess(req);",
      );
      expect(body, write).toContain(call);
    }
    // RolesGuard: a built-in role passes or fails on rank alone; only a
    // custom role reaches the permission.
    const rank = code(member("private rankOrPermission(", GUARD));
    const passes = rank.indexOf(
      "if (required.some((role) => roleHasAccess(user?.role, role))) {",
    );
    expect(rank.slice(passes, passes + 2)).toEqual([
      "if (required.some((role) => roleHasAccess(user?.role, role))) {",
      "return true;",
    ]);
    const builtIn = rank.indexOf("if (isBuiltInAdminRole(user?.role)) {");
    expect(builtIn).toBeGreaterThan(passes);
    expect(rank[builtIn + 1]).toBe("deny();");
    // So the guard's floor never binds: the service asks more of every role.
    expect(apiRoleHasAccess(WRITE_FLOOR, GUARD_FLOOR)).toBe(true);
  });

  // RT6
  it("role names: every role the API ranks, in either vocabulary, writes on the page exactly when the API takes its write", () => {
    expect(
      code(moduleFunction(ROLE_SCHEMA, "function normalizeRole(")),
    ).toEqual([
      "function normalizeRole(role: string | undefined | null): AdminRole | undefined {",
      "if (role == null) return undefined;",
      "return (UI_ROLE_TO_API[role] ?? role) as AdminRole;",
    ]);
    expect(
      code(moduleFunction(ROLE_SCHEMA, "export function roleHasAccess(")),
    ).toEqual([
      "export function roleHasAccess(",
      "actual: AdminRole | string | undefined | null,",
      "required: AdminRole,",
      "): boolean {",
      "const a = (normalizeRole(actual) ?? 'viewer') as AdminRole;",
      "const req = (normalizeRole(required) ?? required) as AdminRole;",
      "return (ROLE_RANK[a] ?? -1) >= ROLE_RANK[req];",
    ]);
    const roles = [
      ...new Set([...API_RANK.keys(), ...API_UI_ROLE.keys(), ...ROLES]),
      "marketing-lead",
      "",
      undefined,
    ];
    const pageWriters: string[] = [];
    const pageElevated: string[] = [];
    for (const apiRole of roles) {
      const page = feeCouponWriteAccess({
        apiRole,
        canMutateGlobal: true,
        countrySet: "all",
      });
      const write = apiTakesWrite(apiRole);
      expect(page, `role ${JSON.stringify(apiRole)}`).toStrictEqual({
        mayWrite: write,
        mayManageElevated: write && apiRoleHasAccess(apiRole, ELEVATED_FLOOR),
      });
      if (page.mayWrite) pageWriters.push(String(apiRole));
      if (page.mayManageElevated) pageElevated.push(String(apiRole));
    }
    // The sources were read: someone writes, someone does not, and the
    // Super Admin kinds are narrower than writing.
    expect(pageWriters.length).toBeGreaterThan(pageElevated.length);
    expect(pageElevated.length).toBeGreaterThan(0);
    expect(pageWriters.length).toBeLessThan(roles.length);
  });

  // RT7
  it("scope: head office, a region and a country team write on the page exactly when the API's scope helpers take them", () => {
    const kinds = GEO_SCOPE.match(
      /^export const ADMIN_GEO_SCOPE_KINDS = \[([^\]]*)\] as const;$/m,
    );
    expect(kinds).toBeTruthy();
    expect([...ADMIN_GEO_SCOPE_KINDS]).toEqual(
      [...kinds![1]!.matchAll(/'([a-z]+)'/g)].map((m) => m[1]),
    );
    const global = code(
      moduleFunction(GEO_SCOPE, "export function canMutateGlobalBrand("),
    );
    expect(global).toEqual([
      "export function canMutateGlobalBrand(kind: AdminGeoScopeKind): boolean {",
      "return kind === 'hq' || kind === 'region';",
    ]);
    const globalKinds = [...global[1]!.matchAll(/kind === '([a-z]+)'/g)].map(
      (m) => m[1]!,
    );
    expect(
      code(moduleFunction(GEO_SCOPE, "export function assertCanMutateGlobal(")),
    ).toEqual([
      "export function assertCanMutateGlobal(",
      "access: AdminGeoAccess,",
      "message = 'Country teams cannot change worldwide brand settings.',",
      "): void {",
      "if (!canMutateGlobalBrand(access.scope.kind)) {",
      "throw new ForbiddenException(message);",
      "}",
      // #5645: a scope whose countries resolve to none is refused too.
      "if (isEmptyCountryAssignment(access.countrySet)) {",
      "throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);",
      "}",
    ]);
    expect(
      code(
        moduleFunction(GEO_SCOPE, "export function isEmptyCountryAssignment("),
      ),
    ).toEqual([
      "export function isEmptyCountryAssignment(countrySet: AdminCountrySet): boolean {",
      "return !isHqCountrySet(countrySet) && countrySet.length === 0;",
    ]);
    expect(
      code(moduleFunction(GEO_SCOPE, "export function isHqCountrySet(")),
    ).toEqual([
      "export function isHqCountrySet(",
      "countrySet: AdminCountrySet,",
      "): countrySet is 'all' {",
      "return countrySet === 'all';",
    ]);
    expect(
      code(moduleFunction(GEO_SCOPE, "export function assertInScope(")),
    ).toEqual([
      "export function assertInScope(",
      "countryCodes: readonly string[],",
      "countrySet: AdminCountrySet,",
      "): void {",
      "if (isHqCountrySet(countrySet)) return;",
      "if (!tokensSubsetOfCountrySet(countryCodes, countrySet)) {",
      "throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);",
      "}",
    ]);
    expect(
      code(moduleFunction(GEO_SCOPE, "function tokensSubsetOfCountrySet(")),
    ).toEqual([
      "function tokensSubsetOfCountrySet(",
      "tokens: readonly string[] | null | undefined,",
      "countrySet: AdminCountrySet,",
      "): boolean {",
      "if (isHqCountrySet(countrySet)) return true;",
      "const meaningful = (tokens ?? [])",
      ".map((token) => toIso2Server(token))",
      ".filter(",
      "(token) => token && token !== 'INTERNATIONAL' && token !== 'GLOBAL',",
      ");",
      "if (meaningful.length === 0) return false;",
      "return meaningful.every((token) => countrySet.includes(token));",
    ]);
    // A two-letter code reads as itself in `toIso2Server`.
    const market = captured(
      SERVICE,
      /^const FEE_COUPON_MARKET = '([A-Z]{2})';$/m,
    );
    // The page's `canMutateGlobal` is the scope kind through the same rule,
    // and a country set that is not empty (#5645).
    expect(
      count(
        PERMISSIONS_HOOK,
        [
          "    canMutateGlobal:",
          "      canMutateGlobalBrand(access.scope.kind) &&",
          "      canFetchForCountrySet(access.countrySet),",
        ].join("\n"),
      ),
    ).toBe(1);

    const scopes: [(typeof ADMIN_GEO_SCOPE_KINDS)[number], AdminCountrySet][] =
      [
        ["hq", "all"],
        ["region", [market, "VN"]],
        ["region", ["VN", "MY"]],
        ["region", []],
        ["country", [market]],
        ["country", ["VN"]],
      ];
    const taken: string[] = [];
    for (const [kind, countrySet] of scopes) {
      // assertCanMutateGlobal: a global kind, holding some country.
      const apiMutatesGlobal =
        globalKinds.includes(kind) &&
        (countrySet === "all" || countrySet.length > 0);
      // Then assertInScope([FEE_COUPON_MARKET], ...).
      const api =
        apiMutatesGlobal &&
        (countrySet === "all" || countrySet.includes(market));
      const label = `${kind} ${JSON.stringify(countrySet)}`;
      // The hook's `canMutateGlobal`, as pinned above.
      const canMutateGlobal =
        canMutateGlobalBrand(kind) && canFetchForCountrySet(countrySet);
      // #5645: the page offers a worldwide write exactly when
      // assertCanMutateGlobal takes it, not only when Thailand's market
      // happens to refuse the same scope.
      expect(canMutateGlobal, `canMutateGlobal in ${label}`).toBe(
        apiMutatesGlobal,
      );
      for (const apiRole of ["superadmin", "approver"]) {
        expect(
          feeCouponWriteAccess({
            apiRole,
            canMutateGlobal,
            countrySet,
          }).mayWrite,
          `${apiRole} in ${label}`,
        ).toBe(api && apiTakesWrite(apiRole));
      }
      if (api) taken.push(label);
    }
    expect(taken).not.toHaveLength(0);
    expect(taken.length).toBeLessThan(scopes.length);
  });

  // RT8 (this PR's review, round 1, L2): RT1 and RT3 find the lines they
  // know; this fails when a write gains a refusal the page does not copy.
  it("refusals: create and update refuse only through the checks the page copies or Save repeats, in this order", () => {
    // The scope helpers the service may call at all.
    expect(
      lines(
        SERVICE.slice(
          SERVICE.lastIndexOf(
            "import {",
            SERVICE.indexOf("} from '../scope/admin-geo-scope';"),
          ),
          SERVICE.indexOf("} from '../scope/admin-geo-scope';"),
        ),
      ),
    ).toEqual([
      "import {",
      "assertCanMutateGlobal,",
      "assertInScope,",
      "type AdminGeoAccess,",
    ]);
    expect(refusals(member("async create("))).toEqual([
      "assertCanMutateGlobal", // canMutateGlobal
      "assertInScope", // Thailand in the markets
      "this.assertCanMutateCoupons", // rank approver
      "this.assertDiscountValue", // Save: more than 0, a percent to 100
      "this.assertQuantity", // Save: total uses a whole number from 1
      "this.assertUsagePerUser", // Save: uses per member 1 to 1000
      "this.assertActorMayManagePrivilege", // the Super Admin kinds
      "throw BadRequestException", // Save: the end on or after the start
      "throw ConflictException", // the code is taken: the server's words
    ]);
    expect(refusals(member("async update("))).toEqual([
      "assertCanMutateGlobal",
      "assertInScope",
      "this.assertCanMutateCoupons",
      "throw BadRequestException", // a bad id: never from a listed row
      "throw NotFoundException", // gone since the list was read
      "this.assertDiscountValue",
      "this.assertQuantity",
      "this.assertActorMayManagePrivilege", // skipped for a switch off (RT4)
      "throw BadRequestException",
      "this.assertUsagePerUser",
    ]);
    for (const write of WRITES) {
      expect(refusals(member(write, CONTROLLER)), write).toEqual([
        "this.requireFeeCouponAccess",
        "requireAdminActor",
      ]);
    }
    const access = member("private async requireFeeCouponAccess(", CONTROLLER);
    expect(refusals(access)).toEqual([
      "requireFeeCouponAccess",
      "requireAdminActor", // a signed-in admin
      "throw ForbiddenException", // no scope service: nothing is written
    ]);
    expect(lines(access).at(-1)).toBe(
      "return this.adminScope.resolveFromRequest(req);",
    );
  });
});
