/**
 * One signed-in admin per role and scope (#5307 C4).
 *
 * The session is built the way `POST /admin/login` builds it: API role claims
 * through `resolveAdminAuthRoleClaims`, scope through
 * `resolveAdminAuthScopeClaims`, then the same access read `usePermissions`
 * does (`resolveAccessFromSession`). Head office and the viewer come from
 * `mockAdminUsers`. A country Super Admin keeps that head-office user's
 * Super Admin rank and swaps in a country scope, so a check on rank alone
 * treats them as global (#5273).
 */
import { describe, it } from "vitest";

import { mockAdminUsers } from "@/app/api/mock/data";
import { resolveAdminAuthRoleClaims } from "@/lib/adminAuthRoleClaims";
import { resolveAdminAuthScopeClaims } from "@/lib/adminAuthScopeClaims";
import { mockRoleForEmail } from "@/lib/mockAdminRole";
import {
  canChangeGlobalSetting,
  canFetchForCountrySet,
  canMutateGlobalBrand,
  canMutateThbList,
  canWithDynamicPermissions,
  isHqCountrySet,
  isSuperadminApiRole,
  resolveAccessFromSession,
  SEA_ADMIN_REGION,
  type AdminCountrySet,
  type AdminGeoScope,
  type Permission,
} from "@/lib/rbac";

/** The six rows, in the order the matrix runs them. */
export const ROLE_MATRIX_IDS = [
  "hqSuperAdmin",
  "countrySuperAdmin",
  "regionLead",
  "countryAdmin",
  "viewer",
  "customRole",
] as const;

export type RoleMatrixId = (typeof ROLE_MATRIX_IDS)[number];

/** What `useSession` would return for this row. */
export type RoleMatrixUser = {
  id: string;
  name: string;
  email: string;
  apiRole: string;
  role: string;
  permissions?: string[];
  scope: AdminGeoScope;
  countrySet: AdminCountrySet;
};

export type RoleMatrixPersona = {
  id: RoleMatrixId;
  /** The name the admin-users tests already use for this row. */
  label: string;
  user: RoleMatrixUser;
  apiRole: string;
  role: string;
  scope: AdminGeoScope;
  countrySet: AdminCountrySet;
  isHq: boolean;
  /** Head office or a region lead who holds a market. */
  canMutateGlobal: boolean;
  /** Head office scope only. A viewer at head office is still true. */
  canChangeGlobalSetting: boolean;
  canMutateThbList: boolean;
  /**
   * Super Admin rank and head office. False for a country Super Admin.
   */
  mayChangeGlobalSetting: boolean;
  can: (permission: Permission) => boolean;
};

export type RoleMatrixExpect = {
  [K in RoleMatrixId]: (persona: RoleMatrixPersona) => void | Promise<void>;
};

export type RoleMatrixCase = {
  /** Draw the page, or apply the persona to the function under test. */
  render: (persona: RoleMatrixPersona) => void | Promise<void>;
  /** One assertion per row. A missing row is a type error. */
  expect: RoleMatrixExpect;
};

export type RoleMatrixFailure = {
  id: RoleMatrixId;
  label: string;
  error: unknown;
};

export type RoleMatrixReport = {
  passed: RoleMatrixId[];
  failed: RoleMatrixFailure[];
};

/**
 * `RolesPage.test.tsx` NIGHT_SHIFT, and the night.shift admin row in
 * `AdminUsersPage.test.tsx`. A custom role id, not a built-in tier.
 */
const NIGHT_SHIFT_PERMISSIONS = [
  "users:view",
  "inbox:view",
  "inbox:manage",
] as const;

const THAILAND: AdminGeoScope = { kind: "country", countryCodes: ["TH"] };
const SEA: AdminGeoScope = {
  kind: "region",
  regionIds: [SEA_ADMIN_REGION.slug],
};

type PersonaInput = {
  id: RoleMatrixId;
  label: string;
  userId: string;
  name: string;
  email: string;
  apiRole: string;
  permissions?: readonly string[];
  scope: AdminGeoScope;
  countrySet: AdminCountrySet;
  /** The email is a `mockAdminUsers` row, so its stored role must agree. */
  knownMockUser: boolean;
};

function mockAdmin(email: string) {
  const user = mockAdminUsers.find((row) => row.email === email);
  if (!user) {
    throw new Error(`mock admin user ${email} is missing`);
  }
  return user;
}

function persona(input: PersonaInput): RoleMatrixPersona {
  const roleClaims = resolveAdminAuthRoleClaims(
    input.apiRole,
    input.permissions ? [...input.permissions] : undefined,
  );
  if (!roleClaims.apiRole) {
    throw new Error(`${input.label} produced no apiRole`);
  }
  if (
    input.knownMockUser &&
    mockRoleForEmail(input.email) !== roleClaims.role
  ) {
    throw new Error(
      `${input.email} maps to ${mockRoleForEmail(input.email)}, not ${roleClaims.role}`,
    );
  }
  const scopeClaims = resolveAdminAuthScopeClaims({
    scope: input.scope,
    countrySet: input.countrySet,
  });
  const access = resolveAccessFromSession(scopeClaims);
  const user: RoleMatrixUser = {
    id: input.userId,
    name: input.name,
    email: input.email,
    apiRole: roleClaims.apiRole,
    role: roleClaims.role,
    ...(roleClaims.permissions ? { permissions: roleClaims.permissions } : {}),
    scope: access.scope,
    countrySet: access.countrySet,
  };
  return {
    id: input.id,
    label: input.label,
    user,
    apiRole: user.apiRole,
    role: user.role,
    scope: user.scope,
    countrySet: user.countrySet,
    isHq: isHqCountrySet(access.countrySet),
    canMutateGlobal:
      canMutateGlobalBrand(access.scope.kind) &&
      canFetchForCountrySet(access.countrySet),
    canChangeGlobalSetting: canChangeGlobalSetting(access.scope.kind),
    canMutateThbList: canMutateThbList(access.countrySet, access.scope.kind),
    mayChangeGlobalSetting:
      isSuperadminApiRole(roleClaims.apiRole) &&
      canChangeGlobalSetting(access.scope.kind),
    can: (permission) =>
      canWithDynamicPermissions(user.role, permission, user.permissions),
  };
}

/** Head-office identity from the mock table, checked before a scope overlay. */
function headOfficeUser(email: string) {
  const user = mockAdmin(email);
  const stored = resolveAccessFromSession(
    resolveAdminAuthScopeClaims({
      scope: user.scope,
      countrySet: user.countrySet,
    }),
  );
  if (stored.scope.kind !== "hq" || stored.countrySet !== "all") {
    throw new Error(`${email} is not stored as head office`);
  }
  return user;
}

const hqSuperAdminUser = headOfficeUser("admin@gogocash.co");
const adminTierUser = headOfficeUser("mod@gogocash.co");
const viewerUser = headOfficeUser("analyst@gogocash.co");

const PERSONAS = {
  hqSuperAdmin: persona({
    id: "hqSuperAdmin",
    label: "an HQ Super Admin",
    userId: hqSuperAdminUser._id,
    name: hqSuperAdminUser.username,
    email: hqSuperAdminUser.email,
    apiRole: "superadmin",
    scope: { kind: "hq" },
    countrySet: "all",
    knownMockUser: true,
  }),
  countrySuperAdmin: persona({
    id: "countrySuperAdmin",
    label: "a country Super Admin",
    userId: hqSuperAdminUser._id,
    name: hqSuperAdminUser.username,
    email: hqSuperAdminUser.email,
    apiRole: "superadmin",
    scope: THAILAND,
    countrySet: ["TH"],
    knownMockUser: true,
  }),
  regionLead: persona({
    id: "regionLead",
    label: "a region lead (API approver)",
    userId: adminTierUser._id,
    name: adminTierUser.username,
    email: adminTierUser.email,
    apiRole: "approver",
    scope: SEA,
    countrySet: [...SEA_ADMIN_REGION.countryCodes],
    knownMockUser: true,
  }),
  countryAdmin: persona({
    id: "countryAdmin",
    label: "a country Admin",
    userId: adminTierUser._id,
    name: adminTierUser.username,
    email: adminTierUser.email,
    apiRole: "approver",
    scope: THAILAND,
    countrySet: ["TH"],
    knownMockUser: true,
  }),
  viewer: persona({
    id: "viewer",
    label: "a viewer (analyst@gogocash.co)",
    userId: viewerUser._id,
    name: viewerUser.username,
    email: viewerUser.email,
    apiRole: "viewer",
    scope: { kind: "hq" },
    countrySet: "all",
    knownMockUser: true,
  }),
  customRole: persona({
    id: "customRole",
    label: "a custom role",
    userId: "a6",
    name: "night.shift",
    email: "night.shift@gogocash.co",
    apiRole: "night_shift",
    permissions: NIGHT_SHIFT_PERMISSIONS,
    scope: { kind: "hq" },
    countrySet: "all",
    knownMockUser: false,
  }),
} satisfies Record<RoleMatrixId, RoleMatrixPersona>;

export const ROLE_MATRIX: readonly RoleMatrixPersona[] = ROLE_MATRIX_IDS.map(
  (id) => PERSONAS[id],
);

/** The `useSession()` value for this row. */
export function mockSessionForRole(personaRow: RoleMatrixPersona) {
  return {
    data: {
      user: personaRow.user,
      expires: "2099-01-01T00:00:00.000Z",
    },
    status: "authenticated" as const,
  };
}

/**
 * Runs every row and collects failures. A country Super Admin who is treated
 * as global shows up in `failed` instead of failing the whole file, so a
 * self-test can require that leak to be caught.
 */
export async function runRoleMatrix(
  cases: RoleMatrixCase,
): Promise<RoleMatrixReport> {
  const passed: RoleMatrixId[] = [];
  const failed: RoleMatrixFailure[] = [];
  for (const personaRow of ROLE_MATRIX) {
    try {
      await cases.render(personaRow);
      await cases.expect[personaRow.id](personaRow);
      passed.push(personaRow.id);
    } catch (error) {
      failed.push({
        id: personaRow.id,
        label: personaRow.label,
        error,
      });
    }
  }
  return { passed, failed };
}

/** One vitest test per row. The expectation table has to name every row. */
export function describeRoleMatrix(title: string, cases: RoleMatrixCase): void {
  describe(title, () => {
    for (const personaRow of ROLE_MATRIX) {
      it(personaRow.label, async () => {
        await cases.render(personaRow);
        await cases.expect[personaRow.id](personaRow);
      });
    }
  });
}
