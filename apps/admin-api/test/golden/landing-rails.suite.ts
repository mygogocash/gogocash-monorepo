// What the golden recording of GET /admin/landing-rails asks Nest (W1 S2 op 17,
// lane 17a: a found Offer answers the pinned 503, so no case here reads an
// offer). Edit it only together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/landing-rails.suite.ts --out apps/admin-api/test/golden/landing-rails.golden.json
// Deterministic by construction (kit.ts): fixed ids, fixed clock, no randomness.
// Every seed is inserted with the driver after Nest's boot writers finish, so
// the reporter's market 'TH' never reaches A10 or A11. No offer is stored: the
// E<n> ids name offers that do not exist.
import { BSONSymbol, Decimal128, Double, Long, ObjectId } from "mongodb";

import type { GoldenSuite, GoldenSuiteRequest } from "../../../../packages/api-contract-golden/src/index.ts";
import { adminDocument, ejson, signedAs } from "./kit.ts";

const NOW = "2026-10-01T03:04:05.678Z";
const LR = "/admin/landing-rails";

/** Identity i of plan §4.3.1, in order: "66a0000000000000000017" and i in two hex digits. */
const who = (i: number): string => `66a0000000000000000017${i.toString(16).padStart(2, "0")}`;
const HQ_SUPER = who(1);
const HQ_VIEWER = who(2);
const NULL_SCOPE = who(3);
const ODD_KIND = who(4);
const TH_VIEWER = who(5);
const VN_TH_EDITOR = who(6);
const NARNIA_VIEWER = who(7);
const EMPTY_VIEWER = who(8);
const SEA_ACCOUNTANT = who(9);
const TWO_REGIONS = who(10);
const NOWHERE = who(11);
const NO_ROLE = who(12);
const GHOST = who(13);
const CUSTOM_BRANDS = who(14);
const MCP_SUPER = who(15);
const NATIVE_VIEWER = who(16);
/** No useradmins row has this id (A-3). */
const NO_ROW = "66a0000000000000000017ff";

/** An offer id the seeds name; no offer is stored under it. E<n> of plan §4.3.2. */
const E = (n: number): string => `65010000000000000000${n.toString(16).padStart(4, "0")}`;
const offerOid = (n: number): ObjectId => new ObjectId(E(n));

const oid = (prefix: string, n: number): ObjectId => new ObjectId(`${prefix}${n.toString(16).padStart(2, "0")}`);
const railDoc = (n: number, fields: Record<string, unknown>): Record<string, unknown> =>
  ejson({ _id: oid("65a0000000000000000019", n), ...fields });

const identities: Record<string, unknown>[] = [
  adminDocument(HQ_SUPER, { role: "superadmin" }),
  adminDocument(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } }),
  adminDocument(NULL_SCOPE, { role: "viewer", scope: null }),
  adminDocument(ODD_KIND, { role: "viewer", scope: { kind: "continent", countryCodes: ["VN"] } }),
  adminDocument(TH_VIEWER, { role: "viewer", scope: { kind: "country", countryCodes: ["TH"] } }),
  adminDocument(VN_TH_EDITOR, { role: "editor", scope: { kind: "country", countryCodes: ["vn", " Thailand "] } }),
  adminDocument(NARNIA_VIEWER, { role: "viewer", scope: { kind: "country", countryCodes: ["Narnia"] } }),
  adminDocument(EMPTY_VIEWER, { role: "viewer", scope: { kind: "country", countryCodes: [] } }),
  adminDocument(SEA_ACCOUNTANT, { role: "accountant", scope: { kind: "region", regionIds: ["sea"] } }),
  adminDocument(TWO_REGIONS, { role: "viewer", scope: { kind: "region", regionIds: ["sea", "aa-first"] } }),
  adminDocument(NOWHERE, { role: "viewer", scope: { kind: "region", regionIds: ["nowhere"] } }),
  adminDocument(NO_ROLE, { scope: { kind: "hq" } }),
  adminDocument(GHOST, { role: "ghost-role", scope: { kind: "hq" } }),
  adminDocument(CUSTOM_BRANDS, { role: "brands_manager", scope: { kind: "hq" } }),
  adminDocument(MCP_SUPER, { role: "superadmin", scope: { kind: "hq" } }),
  adminDocument(NATIVE_VIEWER, { role: "viewer", scope: { kind: "hq" } }),
];

const adminRoles: Record<string, unknown>[] = [
  ejson({ _id: oid("65c0000000000000000000", 1), roleId: "brands_manager", system: false, permissions: ["brands:manage", "banner:view"] }),
];

/** The post-boot admin_regions, compact (plan §4.3.1): sea and aa-first. */
const regions: Record<string, unknown>[] = [
  ejson({ _id: oid("65d0000000000000000000", 1), slug: "sea", label: "SEA", countryCodes: ["TH", "VN", "PH", "LA"] }),
  ejson({ _id: oid("65d0000000000000000000", 2), slug: "aa-first", label: "AA first", countryCodes: ["PH"] }),
];

/** lr-a's rails A01–A14, in ascending _id (insertion) order. */
const railsA = (): Record<string, unknown>[] => [
  railDoc(1, {
    railId: "trending",
    market: "TH",
    title: " Trending Brands ",
    emoji: "",
    link: "/brand",
    cardVariant: "brandLogoBadge",
    position: 0,
    enabled: true,
    brands: [{ offerId: E(1), cashback: "9%" }],
    brandsDesktop: [{ offerId: ` ${E(1)} `, cashback: "" }, { offerId: E(2) }, { offerId: E(1) }],
  }),
  railDoc(2, { railId: "trending", market: "VN", title: "Trending VN", position: 0, brands: [], brandsDesktop: [], brandsMobile: [{ offerId: E(3) }] }),
  railDoc(3, {
    railId: "Travel Deals!",
    market: "TH",
    title: "Travel",
    emoji: "✈️",
    position: "1",
    enabled: "false",
    brands: [{ offerId: E(4) }],
    brandsDesktop: null,
    brandsMobile: [],
  }),
  railDoc(4, { railId: "makeup", market: "TH", title: "Makeup", cardVariant: "", brands: [{ offerId: E(5) }] }),
  railDoc(5, { railId: "beauty", market: "TH", position: null, enabled: null, emoji: "💄", brands: [] }),
  railDoc(6, {
    railId: "zeta",
    market: "TH",
    position: -1.5,
    enabled: 0,
    link: 5,
    brandsDesktop: Array.from({ length: 17 }, (_, k) => ({ offerId: E(10 + k) })),
    brandsMobile: [{ offerId: "" }, { offerId: "   " }, {}, "str", { offerId: E(6) }],
  }),
  railDoc(7, { railId: "quirk", market: "a", position: 0 }),
  railDoc(8, { railId: "multi", market: ["TH", "VN"], position: 5 }),
  railDoc(9, { railId: "ph-only", market: "PH", position: 0, brands: [{ offerId: offerOid(7) }] }),
  railDoc(10, { railId: "legacy", position: 2 }),
  railDoc(11, { railId: "nullmkt", market: null, position: 3 }),
  railDoc(12, { railId: "TRENDING", market: "TH", position: 0 }),
  railDoc(13, { railId: "symbol", market: new BSONSymbol("TH"), position: 0 }),
  railDoc(14, { railId: "narnia", market: "NARNIA", position: 0 }),
];

/** lr-order's rails: every position type, slug collisions and cross-market ties. */
const railsOrder = (): Record<string, unknown>[] => [
  railDoc(1, { railId: "b", market: "TH", position: 0 }),
  railDoc(2, { railId: "a", market: "TH", position: 0 }),
  railDoc(3, { railId: "a-b", market: "TH", position: 0 }),
  railDoc(4, { railId: "a0", market: "TH", position: 0 }),
  railDoc(5, { railId: "ab", market: "TH", position: 0 }),
  railDoc(6, { railId: "A B", market: "TH", position: 0 }),
  railDoc(7, { railId: "z", market: "TH", position: 0.5 }),
  railDoc(8, { railId: "y", market: "TH", position: "0x10" }),
  railDoc(9, { railId: "x", market: "TH", position: true }),
  railDoc(10, { railId: "w", market: "TH", position: [7] }),
  railDoc(11, { railId: "v", market: "TH", position: {} }),
  railDoc(12, { railId: "u", market: "TH", position: Infinity }),
  railDoc(13, { railId: "t", market: "TH", position: new Double(-0) }),
  railDoc(14, { railId: "s", market: "TH", position: 1e21 }),
  railDoc(15, { railId: "r", market: "TH", position: Long.fromNumber(3) }),
  railDoc(16, { railId: "q", market: "TH", position: Decimal128.fromString("2.50") }),
  railDoc(17, { railId: "p", market: "VN", position: 0 }),
  railDoc(18, { railId: "b", market: "VN", position: 0 }),
];

/** lr-cast: lr-a plus two rails whose offer ids Mongoose cannot cast. */
const railsCast = (): Record<string, unknown>[] => [
  ...railsA(),
  railDoc(15, { railId: "broken", market: "MY", brands: [{ offerId: "not-an-object-id" }] }),
  railDoc(16, { railId: "short", market: "MM", brands: [{ offerId: "aaaaaaaaaaaa" }] }),
];

/** lr-regions-broken's extra region: no countryCodes, so every read of admin_regions fails. */
const apacBroken = ejson({ _id: oid("65d0000000000000000000", 3), slug: "apac", label: "APAC" });

const seedA = (): Record<string, readonly unknown[]> => ({
  useradmins: identities,
  admin_roles: adminRoles,
  admin_regions: regions,
  landingrailconfigs: railsA(),
});

// A-group: wiring, on lr-a. A-2 signs with the other test secret; A-3 names a row that does not exist.
const requestsA: GoldenSuiteRequest[] = [
  { method: "GET", path: LR }, // A-1: no Authorization
  { method: "GET", path: LR, auth: signedAs(HQ_VIEWER, { secret: "other" }) }, // A-2
  { method: "GET", path: LR, auth: signedAs(NO_ROW) }, // A-3
  { method: "GET", path: LR, auth: signedAs(GHOST) }, // A-4
  { method: "GET", path: LR, auth: signedAs(CUSTOM_BRANDS) }, // A-5
  { method: "GET", path: LR, auth: signedAs(NO_ROLE) }, // A-8
  { method: "HEAD", path: LR }, // A-9
];

// B-group: scope and query, on lr-a. All 200.
const requestsB: GoldenSuiteRequest[] = [
  { method: "GET", path: LR, auth: signedAs(HQ_SUPER) }, // B-01
  { method: "GET", path: `${LR}?market=`, auth: signedAs(HQ_VIEWER) }, // B-02
  { method: "GET", path: `${LR}?market=%20%20`, auth: signedAs(HQ_VIEWER) }, // B-03
  { method: "GET", path: `${LR}?market`, auth: signedAs(HQ_VIEWER) }, // B-04
  { method: "GET", path: `${LR}?market=TH`, auth: signedAs(HQ_VIEWER) }, // B-05
  { method: "GET", path: `${LR}?market=th`, auth: signedAs(HQ_VIEWER) }, // B-06
  { method: "GET", path: `${LR}?market=%20vn%20`, auth: signedAs(HQ_VIEWER) }, // B-07
  { method: "GET", path: `${LR}?market=PH`, auth: signedAs(HQ_VIEWER) }, // B-08
  { method: "GET", path: `${LR}?market=THA`, auth: signedAs(HQ_VIEWER) }, // B-09
  { method: "GET", path: `${LR}?market=TH&market=VN`, auth: signedAs(HQ_VIEWER) }, // B-10
  { method: "GET", path: `${LR}?market=a`, auth: signedAs(HQ_VIEWER) }, // B-11
  { method: "GET", path: `${LR}?market[]=TH`, auth: signedAs(HQ_VIEWER) }, // B-12
  { method: "GET", path: `${LR}?MARKET=TH`, auth: signedAs(HQ_VIEWER) }, // B-13
  { method: "GET", path: `${LR}?market=MM`, auth: signedAs(HQ_VIEWER) }, // B-14
  { method: "GET", path: LR, auth: signedAs(NULL_SCOPE) }, // B-15
  { method: "GET", path: `${LR}?market=VN`, auth: signedAs(ODD_KIND) }, // B-16
  { method: "GET", path: LR, auth: signedAs(TH_VIEWER) }, // B-17
  { method: "GET", path: `${LR}?market=th`, auth: signedAs(TH_VIEWER) }, // B-18
  { method: "GET", path: `${LR}?market=VN`, auth: signedAs(TH_VIEWER) }, // B-19
  { method: "GET", path: `${LR}?market=THA`, auth: signedAs(TH_VIEWER) }, // B-20
  { method: "GET", path: `${LR}?market=TH&market=VN`, auth: signedAs(TH_VIEWER) }, // B-21
  { method: "GET", path: LR, auth: signedAs(VN_TH_EDITOR) }, // B-22
  { method: "GET", path: `${LR}?market=TH`, auth: signedAs(VN_TH_EDITOR) }, // B-23
  { method: "GET", path: LR, auth: signedAs(NARNIA_VIEWER) }, // B-24
  { method: "GET", path: LR, auth: signedAs(EMPTY_VIEWER) }, // B-25
  { method: "GET", path: `${LR}?market=TH`, auth: signedAs(EMPTY_VIEWER) }, // B-26
  { method: "GET", path: LR, auth: signedAs(SEA_ACCOUNTANT) }, // B-27
  { method: "GET", path: LR, auth: signedAs(TWO_REGIONS) }, // B-28
  { method: "GET", path: LR, auth: signedAs(NOWHERE) }, // B-29
  { method: "GET", path: `${LR}?market=LA`, auth: signedAs(TWO_REGIONS) }, // B-30
];

/** The index of B-02 among lr-a's exchanges: G-2 sends its ETag back. */
const B02_INDEX = requestsA.length + 1;

// G-group: HTTP, on lr-a.
const requestsG: GoldenSuiteRequest[] = [
  { method: "HEAD", path: LR, auth: signedAs(HQ_VIEWER) }, // G-1
  { method: "GET", path: `${LR}?market=`, headers: { "if-none-match": `{{etag:${B02_INDEX}}}` }, auth: signedAs(HQ_VIEWER) }, // G-2
  { method: "GET", path: `${LR}/`, auth: signedAs(HQ_VIEWER) }, // G-3
  { method: "GET", path: "/ADMIN/Landing-Rails?market=TH", auth: signedAs(HQ_VIEWER) }, // G-4
  { method: "GET", path: `${LR}?market=TH&x=1&market2=VN`, auth: signedAs(HQ_VIEWER) }, // G-5
];

const suite: GoldenSuite = {
  op: "GET /admin/landing-rails",
  scenarios: [
    {
      name: "lr-a",
      now: NOW,
      collections: seedA(),
      requests: [...requestsA, ...requestsB, ...requestsG],
    },
    {
      name: "lr-order",
      now: NOW,
      collections: { ...seedA(), landingrailconfigs: railsOrder() },
      requests: [
        { method: "GET", path: LR, auth: signedAs(HQ_VIEWER) }, // C-1
        { method: "GET", path: `${LR}?market=TH`, auth: signedAs(HQ_VIEWER) }, // C-2
        { method: "GET", path: `${LR}?market=VN`, auth: signedAs(HQ_VIEWER) }, // C-3
        { method: "GET", path: LR, auth: signedAs(TH_VIEWER) }, // C-4
      ],
    },
    {
      name: "lr-cast",
      now: NOW,
      collections: { ...seedA(), landingrailconfigs: railsCast() },
      requests: [
        { method: "GET", path: LR, auth: signedAs(HQ_VIEWER) }, // E-1
        { method: "GET", path: `${LR}?market=MY`, auth: signedAs(HQ_VIEWER) }, // E-2
        { method: "GET", path: `${LR}?market=MM`, auth: signedAs(HQ_VIEWER) }, // E-3
        { method: "GET", path: `${LR}?market=TH`, auth: signedAs(HQ_VIEWER) }, // E-4
        { method: "GET", path: LR, auth: signedAs(TH_VIEWER) }, // E-5
      ],
    },
    {
      name: "lr-empty",
      now: NOW,
      collections: { ...seedA(), landingrailconfigs: [] },
      requests: [
        { method: "GET", path: LR, auth: signedAs(HQ_VIEWER) }, // F-1
        { method: "GET", path: LR, auth: signedAs(TH_VIEWER) }, // F-2
        { method: "GET", path: `${LR}?market=TH`, auth: signedAs(HQ_VIEWER) }, // F-3
      ],
    },
    {
      name: "lr-regions-broken",
      now: NOW,
      collections: { ...seedA(), admin_regions: [...regions, apacBroken] },
      requests: [
        { method: "GET", path: LR, auth: signedAs(HQ_VIEWER) }, // H-1
        { method: "GET", path: LR, auth: signedAs(HQ_SUPER) }, // H-2
      ],
    },
  ],
};

export default suite;
