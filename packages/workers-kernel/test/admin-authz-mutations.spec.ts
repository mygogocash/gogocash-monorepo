import { describe, expect, it, vi } from "vitest";

import { authorizeAdminRequest, type AdminAuthzResult } from "../src/admin/authorize.ts";
import * as geoScope from "../src/admin/geo-scope.ts";
import { forbiddenException } from "../src/admin/nest-exception.ts";
import { expectNestAnswer, matrix, replayInput } from "./admin-authz-matrix-cases.ts";
import { expectMissingScopesParseToHq, expectNoScopeUsersResolveToHq } from "./admin/geo-scope-sentinels.ts";

/**
 * Mutation proofs for the golden-matrix replay (admin-authz-matrix.spec.ts): each guard bug below must make the
 * replay fail. Nothing in src/ changes. vi.mock wraps a function that authorize.ts imports, and a test swaps a
 * mutant in for the real one. vitest keys a mock on the resolved file, so authorize.ts's "./roles.ts" gets the
 * mock registered here as "../src/admin/roles.ts". Each test replays every case under one mutant and requires its
 * sentinel cases to stop matching Nest, while the real pipeline answers them as recorded, so the replay's power to
 * catch the bug is proven on every run.
 *
 * The rank table, roleHasAccess and the claim branch are called inside roles.ts, where no mock reaches, so M1-M3
 * replace rolesGuard (what authorize.ts calls) with the real guard plus that one bug, built from the module's real
 * exports. M5 is not a pipeline bug: handlers resolve scope, so it is proven on the geo-scope exports against the
 * missing-scope checks of test/admin/geo-scope-sentinels.ts, which geo-scope.spec.ts runs as well.
 *
 * Every verdict on an answer comes from the replay's own check (expectNestAnswer), never from a copy of it.
 */

type MaintenanceModule = typeof import("../src/admin/maintenance.ts");
type ClaimsModule = typeof import("../src/nest-claims.ts");
type SessionModule = typeof import("../src/admin/admin-session.ts");
type OperationModule = typeof import("../src/admin/operation-allowed.ts");
type RolesModule = typeof import("../src/admin/roles.ts");
type GeoModule = typeof import("../src/admin/geo-scope.ts");

/** Replacements for functions the pipeline (or a handler) imports. Anything left out stays the real function. */
interface Mutant {
  readonly maintenanceGuard?: MaintenanceModule["maintenanceGuard"];
  readonly verifyAdminAccess?: ClaimsModule["verifyAdminAccess"];
  readonly adminRequestUser?: SessionModule["adminRequestUser"];
  readonly assertOperationAllowed?: OperationModule["assertOperationAllowed"];
  readonly rolesGuard?: RolesModule["rolesGuard"];
  readonly parseAdminGeoScope?: GeoModule["parseAdminGeoScope"];
  readonly resolveAccessFromUser?: GeoModule["resolveAccessFromUser"];
}

/** The mutant the mocked modules dispatch to; undefined means the real pipeline. */
const injected = vi.hoisted(() => ({ mutant: undefined as Mutant | undefined }));

vi.mock("../src/admin/maintenance.ts", async (importOriginal) => {
  const real = await importOriginal<MaintenanceModule>();
  return {
    ...real,
    maintenanceGuard: (...args: Parameters<MaintenanceModule["maintenanceGuard"]>) => (injected.mutant?.maintenanceGuard ?? real.maintenanceGuard)(...args),
  };
});
vi.mock("../src/nest-claims.ts", async (importOriginal) => {
  const real = await importOriginal<ClaimsModule>();
  return {
    ...real,
    verifyAdminAccess: (...args: Parameters<ClaimsModule["verifyAdminAccess"]>) => (injected.mutant?.verifyAdminAccess ?? real.verifyAdminAccess)(...args),
  };
});
vi.mock("../src/admin/admin-session.ts", async (importOriginal) => {
  const real = await importOriginal<SessionModule>();
  return {
    ...real,
    adminRequestUser: (...args: Parameters<SessionModule["adminRequestUser"]>) => (injected.mutant?.adminRequestUser ?? real.adminRequestUser)(...args),
  };
});
vi.mock("../src/admin/operation-allowed.ts", async (importOriginal) => {
  const real = await importOriginal<OperationModule>();
  return {
    ...real,
    assertOperationAllowed: (...args: Parameters<OperationModule["assertOperationAllowed"]>) =>
      (injected.mutant?.assertOperationAllowed ?? real.assertOperationAllowed)(...args),
  };
});
vi.mock("../src/admin/roles.ts", async (importOriginal) => {
  const real = await importOriginal<RolesModule>();
  return {
    ...real,
    rolesGuard: (...args: Parameters<RolesModule["rolesGuard"]>) => (injected.mutant?.rolesGuard ?? real.rolesGuard)(...args),
  };
});
vi.mock("../src/admin/geo-scope.ts", async (importOriginal) => {
  const real = await importOriginal<GeoModule>();
  return {
    ...real,
    parseAdminGeoScope: (...args: Parameters<GeoModule["parseAdminGeoScope"]>) => (injected.mutant?.parseAdminGeoScope ?? real.parseAdminGeoScope)(...args),
    resolveAccessFromUser: (...args: Parameters<GeoModule["resolveAccessFromUser"]>) =>
      (injected.mutant?.resolveAccessFromUser ?? real.resolveAccessFromUser)(...args),
  };
});

const realMaintenance = await vi.importActual<MaintenanceModule>("../src/admin/maintenance.ts");
const realClaims = await vi.importActual<ClaimsModule>("../src/nest-claims.ts");
const realSession = await vi.importActual<SessionModule>("../src/admin/admin-session.ts");
const realOperations = await vi.importActual<OperationModule>("../src/admin/operation-allowed.ts");
const realRoles = await vi.importActual<RolesModule>("../src/admin/roles.ts");
const realGeo = await vi.importActual<GeoModule>("../src/admin/geo-scope.ts");

/** M6: the pipeline's maintenanceGuard call, held to run after the token check. */
let heldMaintenance: (() => void) | undefined;

/** Runs `run` with `mutant` injected (none: the real pipeline), then restores the real pipeline. */
async function withMutant<T>(mutant: Mutant | undefined, run: () => T | Promise<T>): Promise<T> {
  injected.mutant = mutant;
  heldMaintenance = undefined;
  try {
    return await run();
  } finally {
    injected.mutant = undefined;
    heldMaintenance = undefined;
  }
}

/** Whether an answer differs from Nest's, by the replay's own check (expectNestAnswer), so a proof and the replay agree. */
function differsFromNest(actual: AdminAuthzResult, expected: AdminAuthzResult): boolean {
  try {
    expectNestAnswer(actual, expected);
    return false;
  } catch {
    return true;
  }
}

/** `allow`, or `deny <status>`: how a sentinel's answer reads. */
const summary = (result: AdminAuthzResult): string => (result.outcome === "allow" ? "allow" : `deny ${result.status}`);

/** Replays every case as the pipeline is wired now. Returns each answer and the ids whose answer differs from Nest's. */
async function replayAll(): Promise<{ readonly answers: ReadonlyMap<string, AdminAuthzResult>; readonly mismatched: readonly string[] }> {
  const answers = new Map<string, AdminAuthzResult>();
  const mismatched: string[] = [];
  for (const entry of matrix.cases) {
    const answer = await authorizeAdminRequest(replayInput(entry));
    answers.set(entry.id, answer);
    if (differsFromNest(answer, entry.expect)) mismatched.push(entry.id);
  }
  return { answers, mismatched };
}

const caseById = new Map(matrix.cases.map((entry) => [entry.id, entry]));

// ---------------------------------------------------------------------------
// Mutants: the real exports plus one bug each

/** A role ranking exactly approver: it meets approver's floor and not superadmin's (the UI's `admin` maps to it). */
const ranksApprover = (role: unknown): boolean => realRoles.roleHasAccess(role, "approver") && !realRoles.roleHasAccess(role, "superadmin");

/** A role that is no tier after the UI mapping: it fails even viewer's floor (a missing role ranks as viewer). */
const unranked = (role: unknown): boolean => !realRoles.roleHasAccess(role, "viewer");

/** RolesGuard's reading of a `permissions` claim (roles.ts attachedPermissions, which is not exported): a non-empty array's strings. */
function claimedPermissions(user: { readonly permissions?: unknown } | undefined): string[] | undefined {
  const raw = user?.permissions;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const strings = raw.filter((entry): entry is string => typeof entry === "string");
  return strings.length > 0 ? strings : undefined;
}

/** Every capability name the kernel knows, listed as the matrix's "every capability" cases list them. */
const EVERY_CAPABILITY = JSON.stringify(Object.values(realOperations.ADMIN_NATIVE_WRITE_CAPABILITIES).join(","));

interface Sentinel {
  readonly id: string;
  /** Nest's recorded answer, as `allow` or `deny <status>`. */
  readonly nest: string;
  /** The answer under the mutation. */
  readonly mutated: string;
}

interface Mutation {
  readonly name: string;
  readonly mutant: Mutant;
  readonly sentinels: readonly Sentinel[];
}

const MUTATIONS: readonly Mutation[] = [
  {
    name: "M1 approver rank off by one (ROLE_RANK.approver 2 -> 3)",
    mutant: {
      // An approver now meets every floor superadmin meets.
      rolesGuard: async (user, route, lookup) => {
        if (ranksApprover(user?.role) && route.roles.some((required) => realRoles.roleHasAccess("superadmin", required))) return;
        return realRoles.rolesGuard(user, route, lookup);
      },
    },
    sentinels: [
      { id: "PUT /admin/home-layout|web|role=approver|row=ok|env=default", nest: "deny 403", mutated: "allow" },
      { id: "PUT /admin/home-layout|web|role=admin|row=ok|env=default", nest: "deny 403", mutated: "allow" },
    ],
  },
  {
    name: "M2 unknown role treated as viewer (roleHasAccess `?? -1` -> `?? 0`)",
    mutant: {
      // A role that is no tier now meets every floor viewer meets.
      rolesGuard: async (user, route, lookup) => {
        if (unranked(user?.role) && route.roles.some((required) => realRoles.roleHasAccess("viewer", required))) return;
        return realRoles.rolesGuard(user, route, lookup);
      },
    },
    sentinels: [
      { id: "GET /admin/home-layout|web|role=ghost-role|row=ok|env=default", nest: "deny 403", mutated: "allow" },
      { id: "GET /admin/home-layout|web|role=custom[banner:manage+banner:view+brands:manage]|row=ok|env=default", nest: "deny 403", mutated: "allow" },
    ],
  },
  {
    name: "M3 token permissions claim narrowing the role's permissions instead of replacing them",
    mutant: {
      // Rank, a missing @RequirePermission and a built-in role decide as before. Past them, a claim no longer
      // replaces the role's permissions: the role's own (admin_roles, else the catalog) must cover the route too.
      rolesGuard: async (user, route, lookup) => {
        const claim = claimedPermissions(user);
        const required = route.permissions ?? [];
        const passesRank = route.roles.length === 0 || route.roles.some((role) => realRoles.roleHasAccess(user?.role, role));
        if (!claim || passesRank || required.length === 0 || realRoles.isBuiltInAdminRole(user?.role)) return realRoles.rolesGuard(user, route, lookup);
        const granted = route.adminRoleService ? await realRoles.permissionsForRole(user?.role, lookup) : realRoles.permissionsForAdminRole(user?.role);
        if (required.every((permission) => granted.includes(permission) && claim.includes(permission))) return;
        throw forbiddenException(realRoles.ADMIN_FORBIDDEN);
      },
    },
    sentinels: [
      { id: "PUT /admin/flash-sales/{id}|web|role=custom[dashboard:view]|claim=permissions[banner:manage]|row=ok|env=default", nest: "allow", mutated: "deny 403" },
      { id: "PUT /admin/flash-sales/{id}|web|role=ghost-role|claim=permissions[banner:manage]|row=ok|env=default", nest: "allow", mutated: "deny 403" },
    ],
  },
  {
    name: "M4 a native write allowed: the committed approval list bypassed",
    mutant: {
      // Whatever capability the op declares counts as approved, so a native write passes once native writes are on
      // and the environment lists the capability (isAdminNativeWriteCapabilityApproved without its approvals term).
      assertOperationAllowed: (method, channel, marks, env) =>
        realOperations.assertOperationAllowed(method, channel, marks, env, [
          { capability: (marks.nativeCapability ?? "").trim(), screenRoute: "(mutant)", approvedAt: "(mutant)", approvedBy: "(mutant)", evidence: "(mutant)" },
        ]),
    },
    sentinels: [
      {
        id: `PUT /admin/home-layout|native|role=superadmin|row=ok|env=native=true,native-gen=native-gen-1,native-writes=true,native-caps=${EVERY_CAPABILITY}`,
        nest: "deny 403",
        mutated: "allow",
      },
      {
        id: `PATCH /admin/market-availability|native|role=superadmin|row=ok|env=native=true,native-gen=native-gen-1,native-writes=true,native-caps=${EVERY_CAPABILITY}`,
        nest: "deny 403",
        mutated: "allow",
      },
    ],
  },
  {
    name: "M6 maintenance checked after auth (the token check) instead of first",
    mutant: {
      // MaintenanceGuard's call is held at its slot and run once verifyAdminAccess has accepted the token, so a
      // request the token check refuses never reaches it.
      maintenanceGuard: (env, maintenance) => {
        heldMaintenance = () => realMaintenance.maintenanceGuard(env, maintenance);
      },
      verifyAdminAccess: async (...args) => {
        const access = await realClaims.verifyAdminAccess(...args);
        const held = heldMaintenance;
        heldMaintenance = undefined;
        if (access.decision !== "unauthorized") held?.();
        return access;
      },
    },
    sentinels: [
      { id: "PUT /admin/home-layout|none|token=absent|role=superadmin|row=ok|env=maintenance=1", nest: "deny 503", mutated: "deny 401" },
      { id: "PUT /admin/home-layout|web|token=bad-signature|role=superadmin|row=ok|env=maintenance=1", nest: "deny 503", mutated: "deny 401" },
    ],
  },
  {
    name: "M7 a failed admin row read not answered 503 (taken for a missing row)",
    mutant: {
      adminRequestUser: (access, read) => realSession.adminRequestUser(access, read.ok ? read : { ok: true, row: null }),
    },
    sentinels: [
      { id: "PUT /admin/home-layout|web|role=superadmin|row=read-error|env=default", nest: "deny 503", mutated: "deny 401" },
      { id: "GET /admin/market-availability|web|role=superadmin|row=read-error|env=default", nest: "deny 503", mutated: "deny 401" },
    ],
  },
];

// M5: a missing or unknown scope parses as an empty country assignment. The checks it must fail are shared with
// geo-scope.spec.ts (test/admin/geo-scope-sentinels.ts), so this proof runs the spec's own sentinels.

/** parseAdminGeoScope with M5: a valid kind parses as before; a missing scope or an unknown kind is an empty country assignment, not HQ. */
function parseWithoutHqDefault(value: unknown): ReturnType<GeoModule["parseAdminGeoScope"]> {
  const kind = typeof value === "object" && value !== null ? (value as { kind?: unknown }).kind : undefined;
  if ((realGeo.ADMIN_GEO_SCOPE_KINDS as readonly unknown[]).includes(kind)) return realGeo.parseAdminGeoScope(value);
  return { kind: "country", countryCodes: [] };
}

const M5: Mutant = {
  parseAdminGeoScope: parseWithoutHqDefault,
  // resolveAccessFromUser calls parseAdminGeoScope inside geo-scope.ts, where no mock reaches, so the mutant
  // composes it as the real one does: the mutated parse, then the real resolveCountrySet.
  resolveAccessFromUser: (user, regions) => {
    const scope = parseWithoutHqDefault(user?.scope);
    return { scope, countrySet: realGeo.resolveCountrySet(scope, regions) };
  },
};

describe("golden matrix replay under injected guard mutations (each must be caught)", () => {
  it("given no mutation > then every case matches Nest, so every mismatch below is the mutation's", async () => {
    expect((await withMutant(undefined, replayAll)).mismatched).toEqual([]);
  });

  for (const mutation of MUTATIONS) {
    it(`given ${mutation.name} > then the replay fails on its sentinels, which the real pipeline answers as Nest does`, async () => {
      for (const sentinel of mutation.sentinels) {
        const entry = caseById.get(sentinel.id);
        if (!entry) throw new Error(`no matrix case ${sentinel.id}`);
        expect(summary(entry.expect), sentinel.id).toBe(sentinel.nest);
        const real = await withMutant(undefined, () => authorizeAdminRequest(replayInput(entry)));
        expect(differsFromNest(real, entry.expect), sentinel.id).toBe(false);
      }
      const { answers, mismatched } = await withMutant(mutation.mutant, replayAll);
      for (const sentinel of mutation.sentinels) {
        expect(mismatched, sentinel.id).toContain(sentinel.id);
        const answer = answers.get(sentinel.id);
        if (!answer) throw new Error(`no answer for ${sentinel.id}`);
        expect(summary(answer), sentinel.id).toBe(sentinel.mutated);
      }
    });
  }

  it("given M5 missing scope not treated as HQ > then the replay cannot see it (handlers resolve scope), and the geo-scope sentinels catch it", async () => {
    const regions = [realGeo.SEA_ADMIN_REGION];
    // The checks pass on the real exports ...
    expect(() => expectMissingScopesParseToHq(realGeo.parseAdminGeoScope)).not.toThrow();
    expect(() => expectNoScopeUsersResolveToHq(realGeo.resolveAccessFromUser, regions)).not.toThrow();

    const { mismatched } = await withMutant(M5, () => {
      // ... and fail under M5: inside withMutant the mocked module dispatches to M5.
      expect(() => expectMissingScopesParseToHq(geoScope.parseAdminGeoScope)).toThrow();
      expect(() => expectNoScopeUsersResolveToHq(geoScope.resolveAccessFromUser, regions)).toThrow();
      return replayAll();
    });
    // authorizeAdminRequest never resolves a scope: request.user carries the row's scope through, as recorded.
    expect(mismatched).toEqual([]);
  });

  it("given every mutation removed again > then every case matches Nest", async () => {
    expect((await withMutant(undefined, replayAll)).mismatched).toEqual([]);
  });
});
