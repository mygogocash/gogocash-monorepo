import { expect } from "vitest";

import { HQ_ACCESS, HQ_SCOPE, type AdminGeoAccess, type AdminGeoScope, type AdminRegionRecord } from "../../src/admin/geo-scope.ts";

/**
 * The missing-scope checks of geo-scope.spec.ts, shared with the M5 mutation proof (admin-authz-mutations.spec.ts). The
 * proof runs the same sentinels the spec asserts, not a copy of them. The lists stay private: the two helpers are the
 * only way in.
 */

/** Stored scopes that must parse to HQ: a missing scope, or a kind that is not one of the three. */
const MISSING_OR_UNKNOWN_SCOPES: readonly unknown[] = [undefined, null, "country", 7, [], {}, { kind: "unknown" }, { kind: "HQ" }, { kind: "Country", countryCodes: ["TH"] }, { kind: null }];

/** request.user values with no scope claim: resolveAccessFromUser must answer HQ for each. */
const NO_SCOPE_USERS: readonly ({ scope?: unknown } | null | undefined)[] = [{}, undefined];

/** Throws unless `parse` answers HQ for every missing or unknown scope. */
export function expectMissingScopesParseToHq(parse: (value: unknown) => AdminGeoScope): void {
  for (const value of MISSING_OR_UNKNOWN_SCOPES) expect(parse(value), JSON.stringify(value)).toEqual(HQ_SCOPE);
}

/** Throws unless `resolve` answers HQ for every user with no scope. */
export function expectNoScopeUsersResolveToHq(
  resolve: (user: { scope?: unknown } | null | undefined, regions: readonly AdminRegionRecord[]) => AdminGeoAccess,
  regions: readonly AdminRegionRecord[],
): void {
  for (const user of NO_SCOPE_USERS) expect(resolve(user, regions), JSON.stringify(user)).toEqual(HQ_ACCESS);
}
