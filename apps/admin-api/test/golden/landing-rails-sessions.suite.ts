// What the golden recording of GET /admin/landing-rails asks Nest when the
// requests use the MCP or native session channel (W1 S2 op 17, lane 17a; plan
// §4.3.3 A-6 and A-7, moved here by README §7.2 because the channels need
// Nest's session env). The scenario is lr-a's seed, identical to
// landing-rails.suite.ts. Edit it only together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/landing-rails-sessions.suite.ts --out apps/admin-api/test/golden/landing-rails-sessions.golden.json
import { BSONSymbol, ObjectId } from "mongodb";

import type { GoldenSuite } from "../../../../packages/api-contract-golden/src/index.ts";
import { adminDocument, ejson, signedAs, SESSION_AND_MAINTENANCE_ENV } from "./kit.ts";

const NOW = "2026-10-01T03:04:05.678Z";
const LR = "/admin/landing-rails";

/** Identity i of plan §4.3.1: "66a0000000000000000017" and i in two hex digits. */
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

/** An offer id the seed names; no offer is stored under it. E<n> of plan §4.3.2. */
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

const regions: Record<string, unknown>[] = [
  ejson({ _id: oid("65d0000000000000000000", 1), slug: "sea", label: "SEA", countryCodes: ["TH", "VN", "PH", "LA"] }),
  ejson({ _id: oid("65d0000000000000000000", 2), slug: "aa-first", label: "AA first", countryCodes: ["PH"] }),
];

const rails: Record<string, unknown>[] = [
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

const suite: GoldenSuite = {
  op: "GET /admin/landing-rails",
  env: SESSION_AND_MAINTENANCE_ENV,
  scenarios: [
    {
      name: "lr-a",
      now: NOW,
      collections: {
        useradmins: identities,
        admin_roles: adminRoles,
        admin_regions: regions,
        landingrailconfigs: rails,
      },
      requests: [
        // A-6: the MCP channel reads a route that no MCP token may read.
        { method: "GET", path: LR, auth: signedAs(MCP_SUPER, { session_channel: "mcp", session_generation: "mcp-gen-1" }) },
        // A-7: the native channel reads the route as an HQ viewer.
        { method: "GET", path: LR, auth: signedAs(NATIVE_VIEWER, { session_channel: "native", session_generation: "native-gen-1" }) },
      ],
    },
  ],
};

export default suite;
