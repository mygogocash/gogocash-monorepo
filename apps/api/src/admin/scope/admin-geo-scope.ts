import mongoose from 'mongoose';
import { BadRequestException, ForbiddenException } from '@nestjs/common';

import {
  COMPILED_COUNTRIES,
  COMPILED_COUNTRY_CODES,
} from '@gogocash/contracts';

import {
  countriesToIso2Tokens,
  globalOrCountryIsoClause,
  toIso2Server,
} from 'src/utils/country';
import { DEFAULT_MARKET, parseMarketListFilter } from 'src/utils/market';

export const ADMIN_GEO_SCOPE_KINDS = ['hq', 'region', 'country'] as const;
export type AdminGeoScopeKind = (typeof ADMIN_GEO_SCOPE_KINDS)[number];

export type AdminGeoScope = {
  kind: AdminGeoScopeKind;
  regionIds?: string[];
  countryCodes?: string[];
};

export type AdminRegionRecord = {
  slug: string;
  label: string;
  countryCodes: string[];
};

export const HQ_SCOPE: AdminGeoScope = { kind: 'hq' };

export const SEA_ADMIN_REGION: AdminRegionRecord = {
  slug: 'sea',
  label: 'Southeast Asia',
  countryCodes: [...COMPILED_COUNTRY_CODES],
};

export type AdminCountrySet = 'all' | readonly string[];

export type AdminGeoAccess = {
  scope: AdminGeoScope;
  countrySet: AdminCountrySet;
};

export const HQ_ACCESS: AdminGeoAccess = {
  scope: HQ_SCOPE,
  countrySet: 'all',
};

export const ADMIN_GEO_OUT_OF_SCOPE =
  'This record is outside your assigned markets.';

const LAUNCH_COUNTRY_LABEL: Record<string, string> = Object.fromEntries(
  COMPILED_COUNTRIES.map((country) => [country.iso2, country.name]),
);

function isAdminGeoScopeKind(value: unknown): value is AdminGeoScopeKind {
  return (
    typeof value === 'string' &&
    (ADMIN_GEO_SCOPE_KINDS as readonly string[]).includes(value)
  );
}

function normalizeIso2Codes(values: readonly string[]): string[] {
  const codes: string[] = [];
  for (const value of values) {
    const code = toIso2Server(value);
    if (code && !codes.includes(code)) codes.push(code);
  }
  return codes;
}

function readScopeFields(value: unknown): {
  kind?: unknown;
  regionIds?: unknown;
  countryCodes?: unknown;
} {
  if (value == null || typeof value !== 'object') return {};
  return value as {
    kind?: unknown;
    regionIds?: unknown;
    countryCodes?: unknown;
  };
}

function readRegionIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((id): id is string => typeof id === 'string')
    .map((id) => id.trim())
    .filter(Boolean);
}

function readCountryCodes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return normalizeIso2Codes(
    value.filter((code): code is string => typeof code === 'string'),
  );
}

/** Stored / missing scope. Never throws — missing or unknown kind is HQ. */
export function parseAdminGeoScope(value: unknown): AdminGeoScope {
  const raw = readScopeFields(value);
  if (!isAdminGeoScopeKind(raw.kind) || raw.kind === 'hq') return HQ_SCOPE;
  if (raw.kind === 'region') {
    return { kind: 'region', regionIds: readRegionIds(raw.regionIds) };
  }
  return { kind: 'country', countryCodes: readCountryCodes(raw.countryCodes) };
}

/**
 * #5650: a region id is a region slug, and `admin_regions` stores its slugs
 * trimmed and in lower case. An id typed 'SEA' named no region, so the admin
 * who held it resolved to no countries. What an invite or an edit writes goes
 * through here. What is already stored is read as stored (`readRegionIds`):
 * lower-casing it on read would hand every admin saved with a wrong-case id
 * the countries of a region nobody assigned them.
 */
function normalizeRegionIds(ids: readonly string[]): string[] {
  return [...new Set(ids.map((id) => id.toLowerCase()))];
}

/** An unknown id is echoed back to the caller, so how much of it is bounded. */
const UNKNOWN_REGION_ECHO_COUNT = 5;
const UNKNOWN_REGION_ECHO_LENGTH = 40;

/**
 * Refuses (400) a region id that names no region in `regions`, the live
 * `listRegions()`. With no regions to check against, every id is unknown: a
 * caller that did not load them, or passed `undefined` (apps/api compiles
 * without strictNullChecks, so a required parameter cannot stop that), is
 * refused rather than let through.
 */
function assertKnownRegionIds(
  regionIds: readonly string[],
  regions: readonly AdminRegionRecord[] | undefined,
): void {
  const known = new Set((regions ?? []).map((region) => region.slug));
  const unknown = regionIds.filter((id) => !known.has(id));
  if (unknown.length === 0) return;
  const named = unknown
    .slice(0, UNKNOWN_REGION_ECHO_COUNT)
    .map((id) => id.slice(0, UNKNOWN_REGION_ECHO_LENGTH))
    .join(', ');
  const choices = [...known].sort().join(', ');
  throw new BadRequestException(
    `Unknown region: ${named}.${choices ? ` Known regions: ${choices}.` : ''}`,
  );
}

/**
 * Invite / PATCH payload. Rejects incomplete assignments instead of defaulting
 * to HQ.
 *
 * #5650: a region scope names regions that exist. Each id is trimmed and
 * lower-cased, as `admin_regions` stores its slugs, and checked against
 * `regions` (the caller's `listRegions()`); an unknown id is a 400. Head
 * office and a country scope name no region, so they need none.
 */
export function requireInviteAdminGeoScope(
  value: unknown,
  regions?: readonly AdminRegionRecord[],
): AdminGeoScope {
  const raw = readScopeFields(value);
  if (!isAdminGeoScopeKind(raw.kind)) {
    throw new BadRequestException(
      'Invite scope must be hq, region, or country',
    );
  }
  if (raw.kind === 'hq') return { kind: 'hq' };
  if (raw.kind === 'region') {
    const regionIds = normalizeRegionIds(readRegionIds(raw.regionIds));
    if (regionIds.length === 0) {
      throw new BadRequestException(
        'A region scope requires at least one region',
      );
    }
    assertKnownRegionIds(regionIds, regions);
    return { kind: 'region', regionIds };
  }
  const countryCodes = readCountryCodes(raw.countryCodes);
  if (countryCodes.length === 0) {
    throw new BadRequestException(
      'A country scope requires at least one ISO-2 country',
    );
  }
  return { kind: 'country', countryCodes };
}

export function resolveCountrySet(
  scope: AdminGeoScope | null | undefined,
  regions: readonly AdminRegionRecord[],
): AdminCountrySet {
  const resolved = scope ?? HQ_SCOPE;
  if (resolved.kind === 'hq') return 'all';
  if (resolved.kind === 'country') {
    return normalizeIso2Codes(resolved.countryCodes ?? []);
  }
  const codes: string[] = [];
  const slugs = new Set((resolved.regionIds ?? []).map((id) => id.trim()));
  for (const region of regions) {
    if (!slugs.has(region.slug)) continue;
    for (const code of normalizeIso2Codes(region.countryCodes)) {
      if (!codes.includes(code)) codes.push(code);
    }
  }
  return codes;
}

export function isHqCountrySet(
  countrySet: AdminCountrySet,
): countrySet is 'all' {
  return countrySet === 'all';
}

/** Assigned country scope with no ISO-2 codes — lists must return empty. */
export function isEmptyCountryAssignment(countrySet: AdminCountrySet): boolean {
  return !isHqCountrySet(countrySet) && countrySet.length === 0;
}

function countrySetIncludes(
  countrySet: AdminCountrySet,
  code: string | null | undefined,
): boolean {
  if (isHqCountrySet(countrySet)) return true;
  const iso2 = toIso2Server(code);
  return Boolean(iso2 && countrySet.includes(iso2));
}

function tokensIntersectCountrySet(
  tokens: readonly string[] | null | undefined,
  countrySet: AdminCountrySet,
): boolean {
  if (isHqCountrySet(countrySet)) return true;
  // #5645: a worldwide link counts as one of the admin's markets, so an
  // assignment with no country would still read every worldwide record.
  if (isEmptyCountryAssignment(countrySet)) return false;
  return (tokens ?? []).some((token) => {
    const iso2 = toIso2Server(token);
    return (
      iso2 === 'INTERNATIONAL' || iso2 === 'GLOBAL' || countrySet.includes(iso2)
    );
  });
}

function tokensSubsetOfCountrySet(
  tokens: readonly string[] | null | undefined,
  countrySet: AdminCountrySet,
): boolean {
  if (isHqCountrySet(countrySet)) return true;
  const meaningful = (tokens ?? [])
    .map((token) => toIso2Server(token))
    .filter(
      (token) => token && token !== 'INTERNATIONAL' && token !== 'GLOBAL',
    );
  if (meaningful.length === 0) return false;
  return meaningful.every((token) => countrySet.includes(token));
}

export function canMutateGlobalBrand(kind: AdminGeoScopeKind): boolean {
  return kind === 'hq' || kind === 'region';
}

export type ClampResult =
  | { kind: 'unrestricted' }
  | { kind: 'value'; value: string }
  | { kind: 'empty' };

export function clampRequestedCountry(
  requested: string | null | undefined,
  countrySet: AdminCountrySet,
): ClampResult {
  const trimmed = requested?.trim() ?? '';
  if (isHqCountrySet(countrySet)) {
    return trimmed
      ? { kind: 'value', value: trimmed }
      : { kind: 'unrestricted' };
  }
  if (countrySet.length === 0) return { kind: 'empty' };
  if (!trimmed) return { kind: 'unrestricted' };
  return countrySetIncludes(countrySet, trimmed)
    ? { kind: 'value', value: trimmed }
    : { kind: 'empty' };
}

export function clampRequestedMarket(
  requested: string | null | undefined,
  countrySet: AdminCountrySet,
): ClampResult {
  const market = parseMarketListFilter(requested);
  if (isHqCountrySet(countrySet)) {
    return market ? { kind: 'value', value: market } : { kind: 'unrestricted' };
  }
  // An assignment that resolved to no countries reads nothing. 'unrestricted'
  // tells callers to drop the market clause, which for an empty set meant
  // every market.
  if (countrySet.length === 0) return { kind: 'empty' };
  if (!requested?.trim()) return { kind: 'unrestricted' };
  if (!market) return { kind: 'empty' };
  return countrySetIncludes(countrySet, market)
    ? { kind: 'value', value: market }
    : { kind: 'empty' };
}

export function defaultCountryLabelForAccess(access: AdminGeoAccess): string {
  if (isHqCountrySet(access.countrySet)) return 'Thailand';
  const first = access.countrySet[0];
  return (first && LAUNCH_COUNTRY_LABEL[first]) || first || 'Thailand';
}

export function assertInScope(
  countryCodes: readonly string[],
  countrySet: AdminCountrySet,
): void {
  if (isHqCountrySet(countrySet)) return;
  if (!tokensSubsetOfCountrySet(countryCodes, countrySet)) {
    throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
  }
}

/**
 * True only for a scope whose two halves agree, as `resolveAccessFromUser`
 * builds them: head office and only head office reads every country
 * (`'all'`); any other scope lists its countries as non-empty strings; and a
 * country scope lists exactly the countries it is assigned. The helpers read
 * `countrySet` alone, so a country scope carrying `'all'` would otherwise be
 * read as head office.
 */
function isConsistentAdminGeoAccess(access: unknown): boolean {
  if (access == null || typeof access !== 'object') return false;
  const { scope, countrySet } = access as Partial<AdminGeoAccess>;
  const kind = scope?.kind;
  if (!isAdminGeoScopeKind(kind)) return false;
  if (kind === 'hq') return countrySet === 'all';
  if (!Array.isArray(countrySet)) return false;
  const codes: readonly unknown[] = countrySet;
  if (!codes.every((code) => typeof code === 'string' && code.trim() !== '')) {
    return false;
  }
  if (kind === 'country') {
    const assigned = readCountryCodes(scope.countryCodes);
    return (
      assigned.length === codes.length &&
      assigned.every((code) => codes.includes(code))
    );
  }
  return true;
}

/**
 * #5291: a service method that takes the admin's scope calls this first. A
 * call that arrives without a scope, or with one whose halves disagree, is
 * refused with the out-of-scope 403 before anything is read or changed. It is
 * never read as head office: a head-office caller passes `HQ_ACCESS` itself.
 */
export function requireAdminGeoAccess(
  access: AdminGeoAccess | null | undefined,
): asserts access is AdminGeoAccess {
  if (!isConsistentAdminGeoAccess(access)) {
    throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
  }
}

/**
 * A worldwide record is changed by head office and a region only, never a
 * country team. `message` names the record in the refusal; without it the
 * words are the brand settings', as before. (The subscription plans used it
 * until #5287 moved them to `assertCanMutateThbList`.)
 *
 * #5645: a region whose slugs resolve to no countries (a region deleted or
 * renamed while the admin's scope still names it) holds no market. It reads
 * nothing, so it changes nothing either: refused with the out-of-scope 403.
 */
export function assertCanMutateGlobal(
  access: AdminGeoAccess,
  message = 'Country teams cannot change worldwide brand settings.',
): void {
  if (!canMutateGlobalBrand(access.scope.kind)) {
    throw new ForbiddenException(message);
  }
  if (isEmptyCountryAssignment(access.countrySet)) {
    throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
  }
}

/** #5287: the market of the THB lists that store no market of their own. */
export const THB_LIST_MARKET = 'TH';

/**
 * #5287 (founder, 6 Nov 2026): the membership tiers and the subscription
 * plans store no market. Each is one THB list for every market, so it is
 * Thailand's, and an admin whose markets include Thailand changes it: head
 * office, a region that includes TH, and a country team that includes TH.
 * Any other admin is refused with `message`, which names the list.
 *
 * This is the withdraw fee coupons' Thailand check
 * (`assertInScope([FEE_COUPON_MARKET], ...)`, #4361) without their
 * country-team refusal (`assertCanMutateGlobal`), which still holds for the
 * coupons. An assignment that resolves to no country holds no market and is
 * refused with the out-of-scope 403, as `assertCanMutateGlobal` refuses it
 * (#5645).
 */
export function assertCanMutateThbList(
  access: AdminGeoAccess,
  message: string,
): void {
  if (isEmptyCountryAssignment(access.countrySet)) {
    throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
  }
  if (!countrySetIncludes(access.countrySet, THB_LIST_MARKET)) {
    throw new ForbiddenException(message);
  }
}

export const ADMIN_GEO_MINTING_HQ_ONLY = 'Minting stays HQ-only.';

/** Quest / reward / point minting stays HQ. Region and country tokens cannot. */
export function assertMintingIsHq(access: AdminGeoAccess): void {
  if (!isHqCountrySet(access.countrySet)) {
    throw new ForbiddenException(ADMIN_GEO_MINTING_HQ_ONLY);
  }
}

/**
 * HQ may assign any valid invite scope (omitted scope still defaults to HQ
 * at the invite service). Region leads may only mint country scopes inside
 * their countrySet. Country teams cannot invite.
 */
export function assertActorCanInvite(
  actorAccess: AdminGeoAccess,
  assigned: AdminGeoScope,
): void {
  if (isHqCountrySet(actorAccess.countrySet)) return;
  if (actorAccess.scope.kind === 'country') {
    throw new ForbiddenException('Country teams cannot invite admin users.');
  }
  if (assigned.kind !== 'country') {
    throw new ForbiddenException(
      'Region leads can only invite country-scoped users.',
    );
  }
  const assignedCodes = assigned.countryCodes ?? [];
  if (
    assignedCodes.length === 0 ||
    !assignedCodes.every((code) =>
      countrySetIncludes(actorAccess.countrySet, code),
    )
  ) {
    throw new ForbiddenException(
      'Invite countries must stay inside your region.',
    );
  }
}

/**
 * Editing or deleting an existing admin account. HQ may manage anyone. A
 * non-HQ actor may manage only country-scoped admins whose countries all sit
 * inside its own set, may assign only what `assertActorCanInvite` allows, and
 * may never change its own scope: the stored scope is what restricts it, so
 * letting it rewrite that scope removes the restriction.
 */
export function assertActorCanManageAdmin(
  actorAccess: AdminGeoAccess,
  actorId: string,
  target: { id: string; scope?: unknown },
  nextScope?: AdminGeoScope,
): void {
  if (isHqCountrySet(actorAccess.countrySet)) return;
  if (nextScope !== undefined && String(target.id) === actorId) {
    throw new ForbiddenException('You cannot change your own geo scope.');
  }
  const current = parseAdminGeoScope(target.scope);
  const currentCodes =
    current.kind === 'country' ? (current.countryCodes ?? []) : [];
  if (
    current.kind !== 'country' ||
    currentCodes.length === 0 ||
    !currentCodes.every((code) =>
      countrySetIncludes(actorAccess.countrySet, code),
    )
  ) {
    throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
  }
  if (nextScope !== undefined) assertActorCanInvite(actorAccess, nextScope);
}

export function brandIsReadable(input: {
  isGlobal?: boolean;
  defaultCountry?: string;
  variantTokens: readonly string[];
  countrySet: AdminCountrySet;
}): boolean {
  if (isHqCountrySet(input.countrySet)) return true;
  // #5645: an assignment with no country reads no brand, worldwide included.
  if (isEmptyCountryAssignment(input.countrySet)) return false;
  if (input.isGlobal) return true;
  if (countrySetIncludes(input.countrySet, input.defaultCountry)) return true;
  return tokensIntersectCountrySet(input.variantTokens, input.countrySet);
}

export function brandIsMutable(input: {
  isGlobal?: boolean;
  defaultCountry?: string;
  variantTokens: readonly string[];
  access: AdminGeoAccess;
}): boolean {
  if (isHqCountrySet(input.access.countrySet)) return true;
  // #5645: an assignment with no country changes no brand. Its worldwide
  // links would otherwise count as one of its markets.
  if (isEmptyCountryAssignment(input.access.countrySet)) return false;
  if (input.isGlobal && !canMutateGlobalBrand(input.access.scope.kind)) {
    return false;
  }
  if (countrySetIncludes(input.access.countrySet, input.defaultCountry)) {
    return true;
  }
  return tokensIntersectCountrySet(
    input.variantTokens,
    input.access.countrySet,
  );
}

export const ADMIN_GEO_WORLDWIDE_COVER_REFUSED =
  'Country teams can change the logo of a worldwide brand, not its cover.';

/**
 * What an admin may replace in a brand's brand-wide media (#2876).
 *
 * Owner decision (27 Sep 2026): a country team may edit the brand-wide logo of
 * a worldwide brand, as long as the brand is sold in one of its countries
 * (a worldwide link counts everywhere). The cover and every other brand-wide
 * setting of a worldwide brand stay with HQ and region leads. A brand the
 * admin may fully change keeps both.
 *
 * "Sold in one of its countries" means one of the brand's links works there.
 * `default_country` is only a routing fallback for customers with no
 * dedicated link, so it never grants logo rights on its own (#3112).
 */
export function brandMediaEditRights(input: {
  isGlobal?: boolean;
  defaultCountry?: string;
  variantTokens: readonly string[];
  access: AdminGeoAccess;
}): { logo: boolean; cover: boolean } {
  if (brandIsMutable(input)) return { logo: true, cover: true };
  const countrySet = input.access.countrySet;
  const soldInTheirCountry =
    input.isGlobal === true &&
    !isHqCountrySet(countrySet) &&
    countrySet.length > 0 &&
    tokensIntersectCountrySet(input.variantTokens, countrySet);
  return { logo: soldInTheirCountry, cover: false };
}

export function offerIsReadable(
  tokens: readonly string[] | null | undefined,
  countrySet: AdminCountrySet,
): boolean {
  return tokensIntersectCountrySet(tokens, countrySet);
}

export function offerIsWritable(
  tokens: readonly string[] | null | undefined,
  access: AdminGeoAccess,
): boolean {
  if (isHqCountrySet(access.countrySet)) return true;
  // #5645: an assignment with no country changes no offer, worldwide ones
  // included.
  if (isEmptyCountryAssignment(access.countrySet)) return false;
  const normalized = (tokens ?? []).map((token) => toIso2Server(token));
  if (normalized.includes('INTERNATIONAL') || normalized.includes('GLOBAL')) {
    return canMutateGlobalBrand(access.scope.kind);
  }
  return tokensSubsetOfCountrySet(normalized, access.countrySet);
}

export function assertBrandReadable(input: {
  isGlobal?: boolean;
  defaultCountry?: string;
  variantTokens: readonly string[];
  countrySet: AdminCountrySet;
}): void {
  if (!brandIsReadable(input)) {
    throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
  }
}

export function assertBrandMutable(input: {
  isGlobal?: boolean;
  defaultCountry?: string;
  variantTokens: readonly string[];
  access: AdminGeoAccess;
}): void {
  if (!brandIsMutable(input)) {
    throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
  }
}

export function assertOfferReadable(
  tokens: readonly string[] | null | undefined,
  countrySet: AdminCountrySet,
): void {
  if (!offerIsReadable(tokens, countrySet)) {
    throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
  }
}

export function assertOfferWritable(
  tokens: readonly string[] | null | undefined,
  access: AdminGeoAccess,
): void {
  if (!offerIsWritable(tokens, access)) {
    throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
  }
}

/**
 * Admin geo scope clause for `offers`. Same `$or` shape as the public
 * `countryEligibilityClause` (#2186 expand phase), built by the one shared
 * helper so admin geo, compare, brand list, catalog and tracking-liveness
 * cannot drift from browse.
 *
 * Composition contract: the returned clause owns an `$or`. Callers that also
 * set their own `$or` (search boxes, name regexes) must combine both under
 * `$and` — assigning over it drops the whole geo restriction, which on an admin
 * list is a scope escape, not a slow query.
 *
 * `null` means no filter, and only head office gets it. An assignment with no
 * country gets a clause that matches no offer (#5645): a caller that forgets
 * its own empty-set check reads nothing, never every offer.
 */
export function countrySetInClause(
  countrySet: AdminCountrySet,
):
  | ReturnType<typeof globalOrCountryIsoClause>
  | { _id: { $in: never[] } }
  | null {
  if (isHqCountrySet(countrySet)) return null;
  if (countrySet.length === 0) {
    return { _id: mongoose.trusted({ $in: [] as never[] }) };
  }
  return globalOrCountryIsoClause([...countrySet, 'INTERNATIONAL', 'GLOBAL']);
}

/**
 * Launch-market field on users / conversions / withdraws.
 *
 * DEFAULT_MARKET also matches null and MISSING, exactly as
 * `marketListFilterMatch` does for the market dropdown. Rows written before
 * #1890 carry no `market` key, and Mongo's `$in` does not match an absent
 * field — but by the storage contract (`toMarket(undefined) === DEFAULT_MARKET`)
 * those rows ARE home-market rows, so a home-market-scoped admin must see them.
 *
 * Without the fold, every pre-#1890 withdrawal and conversion is invisible
 * to every non-HQ admin, across the call sites of `mergeMarketScope` —
 * dashboard counts, payout documents, missing-order claims. Nothing errors;
 * the rows are simply absent, which is the silent under-count an operator
 * would act on. Fold on read, never write: stamping DEFAULT_MARKET onto
 * legacy rows would turn "unknown, read as home market" into an asserted
 * fact on the money path (see `withdraw.schema.ts`).
 *
 * Member documents do not use this helper. The member hub refuses a row
 * whose market is missing (`marketCodesOf` is empty), so a country admin
 * must not be shown that member. `mergeMemberMarketScope` is the member
 * list filter.
 */
export function marketScopeFilter(
  countrySet: AdminCountrySet,
): { market: { $in: (string | null)[] } } | null {
  if (isHqCountrySet(countrySet)) return null;
  // Fail closed: an empty assignment matches no market. Returning null here
  // dropped the clause, so every caller that skipped its own
  // isEmptyCountryAssignment check read every market.
  const codes = [...countrySet];
  return {
    market: mongoose.trusted({
      $in: codes.includes(DEFAULT_MARKET) ? [...codes, null] : codes,
    }),
  };
}

/**
 * Admin accounts have no `market` field. Country/region viewers see HQ
 * (legacy missing scope = HQ), overlapping country teams, and region leads
 * whose region countries intersect the viewer. Empty assignment is empty,
 * not a silent fold to worldwide.
 */
export type AdminRosterScopeFilter =
  | { kind: 'unrestricted' }
  | { kind: 'empty' }
  | { kind: 'filter'; filter: { $or: Record<string, unknown>[] } };

export function adminRosterScopeFilter(
  countrySet: AdminCountrySet,
  regions: readonly AdminRegionRecord[] = [SEA_ADMIN_REGION],
): AdminRosterScopeFilter {
  if (isHqCountrySet(countrySet)) return { kind: 'unrestricted' };
  if (isEmptyCountryAssignment(countrySet)) return { kind: 'empty' };

  const codes = [...countrySet];
  const matchingRegionSlugs = regions
    .filter((region) =>
      region.countryCodes.some((code) => countrySetIncludes(countrySet, code)),
    )
    .map((region) => region.slug);

  const clauses: Record<string, unknown>[] = [
    { 'scope.kind': mongoose.trusted({ $exists: false }) },
    { 'scope.kind': mongoose.trusted({ $nin: ['region', 'country'] }) },
    {
      'scope.kind': 'country',
      'scope.countryCodes': mongoose.trusted({ $in: codes }),
    },
  ];
  if (matchingRegionSlugs.length > 0) {
    clauses.push({
      'scope.kind': 'region',
      'scope.regionIds': mongoose.trusted({ $in: matchingRegionSlugs }),
    });
  }
  return { kind: 'filter', filter: { $or: clauses } };
}

/**
 * Applies a market clause to a Mongo filter.
 *
 * When the caller has already pinned `market` — the admin market dropdown does,
 * via `marketListFilterMatch` — the assignment must NARROW that selection, not
 * replace it. Spreading the scope over the filter silently discarded the
 * operator's choice along with its null fold, so both clauses are combined
 * under `$and` instead. Filters with no `market` key keep the cheaper spread.
 */
function combineMarketClause<T extends Record<string, unknown>>(
  filter: T,
  scope: { market: { $in: readonly (string | null)[] } } | null,
): T {
  if (!scope) return filter;
  if (!('market' in filter)) return { ...filter, ...scope } as T;

  const {
    market: requested,
    $and: existing,
    ...rest
  } = filter as Record<string, unknown>;
  return {
    ...rest,
    $and: [
      ...(Array.isArray(existing) ? existing : []),
      { market: requested },
      scope,
    ],
  } as unknown as T;
}

/** Conversions and withdrawals. A missing market reads as the home market. */
export function mergeMarketScope<T extends Record<string, unknown>>(
  filter: T,
  countrySet: AdminCountrySet,
): T {
  return combineMarketClause(filter, marketScopeFilter(countrySet));
}

/**
 * Member documents only. Matches `marketCodesOf`: a missing or blank market
 * is not the home market, so a country admin's member list does not include
 * it. Head office still gets no extra clause. An empty assignment matches
 * nothing.
 */
function memberMarketScopeFilter(
  countrySet: AdminCountrySet,
): { market: { $in: readonly string[] } } | null {
  if (isHqCountrySet(countrySet)) return null;
  return { market: mongoose.trusted({ $in: [...countrySet] }) };
}

/** Users list, member lookup, and the owner check behind a claim. */
export function mergeMemberMarketScope<T extends Record<string, unknown>>(
  filter: T,
  countrySet: AdminCountrySet,
): T {
  return combineMarketClause(filter, memberMarketScopeFilter(countrySet));
}

export function formatAdminScopeLabel(
  access: AdminGeoAccess,
  regions: readonly AdminRegionRecord[] = [SEA_ADMIN_REGION],
): string {
  if (isHqCountrySet(access.countrySet)) return 'All markets';
  if (access.scope.kind === 'region') {
    const labels = (access.scope.regionIds ?? [])
      .map(
        (slug) => regions.find((region) => region.slug === slug)?.label ?? slug,
      )
      .join(', ');
    return `Viewing: ${labels} (${access.countrySet.length} countries)`;
  }
  const names = access.countrySet
    .map((code) => LAUNCH_COUNTRY_LABEL[code] ?? code)
    .join(', ');
  return `Viewing: ${names}`;
}

export type AdminGeoPresentation = {
  scope: AdminGeoScope;
  countrySet: 'all' | string[];
};

export function presentAdminGeo(access: AdminGeoAccess): AdminGeoPresentation {
  return {
    scope: access.scope,
    countrySet: isHqCountrySet(access.countrySet)
      ? 'all'
      : [...access.countrySet],
  };
}

export function resolveAccessFromUser(
  user: { scope?: unknown } | null | undefined,
  regions: readonly AdminRegionRecord[],
): AdminGeoAccess {
  const scope = parseAdminGeoScope(user?.scope);
  return {
    scope,
    countrySet: resolveCountrySet(scope, regions),
  };
}

/**
 * Activity list filters `metadata.market` for country teams. Global / missing
 * market is fail-closed (those events stay HQ-visible only).
 */
export function activityGeoMetadata(
  markets: readonly string[] | undefined,
  access: AdminGeoAccess,
): Record<string, unknown> {
  const codes = [
    ...new Set(
      (markets ?? [])
        .map((market) => toIso2Server(market))
        .filter(
          (code): code is string =>
            Boolean(code) && code !== 'INTERNATIONAL' && code !== 'GLOBAL',
        ),
    ),
  ];
  return {
    ...(codes.length === 1
      ? { market: codes[0] }
      : codes.length > 1
        ? { market: codes }
        : {}),
    scope_kind: access.scope.kind,
  };
}

/** Launch-market on users / conversions / withdraws. Missing market is fail-closed. */
export function marketCodesOf(row: { market?: unknown }): string[] {
  return typeof row.market === 'string' && row.market.trim()
    ? [row.market]
    : [];
}

export function tokensFromOffer(offer: {
  countries_iso?: readonly string[] | null;
  countries?: string | null;
}): string[] {
  if (offer.countries_iso && offer.countries_iso.length > 0) {
    return [...offer.countries_iso];
  }
  return countriesToIso2Tokens(offer.countries);
}
