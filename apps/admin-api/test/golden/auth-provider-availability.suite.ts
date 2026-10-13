// What the golden recording of GET /admin/auth-provider-availability asks Nest (W1 S2 op 5).
// Edit it only together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/auth-provider-availability.suite.ts --out apps/admin-api/test/golden/auth-provider-availability.golden.json
import { Int32, ObjectId } from "mongodb";

import type { GoldenSuite, GoldenSuiteRequest } from "../../../../packages/api-contract-golden/src/index.ts";
import { adminDocument, ejson, signedAs } from "./kit.ts";

const NOW = "2026-10-01T03:04:05.678Z";
const AT = new Date(NOW);
const PATH = "/admin/auth-provider-availability";

/** A useradmins identity: 64f0c0ffee0000000000a0NN, NN its position in the plan's scope list (README §7.3). */
const id = (nn: string) => `64f0c0ffee0000000000a0${nn}`;
const HQ = id("01"); // {kind:"hq"}
const MISSING = id("02"); // no scope field
const NULL_SCOPE = id("03"); // scope: null
const UNKNOWN = id("04"); // {kind:"galaxy"}
const HQ_CODES = id("05"); // {kind:"hq", countryCodes:["VN"]}
const TH = id("06"); // {kind:"country", countryCodes:["TH"]}
const VNTH = id("07"); // {kind:"country", countryCodes:["vn","TH"]}
const LABEL = id("08"); // {kind:"country", countryCodes:["Thailand"]}
const THA = id("09"); // {kind:"country", countryCodes:["tha"]}
const DUPES = id("10"); // {kind:"country", countryCodes:[" th ","TH","th"]}
const C_EMPTY = id("11"); // {kind:"country", countryCodes:[]}
const C_NO_CODES = id("12"); // {kind:"country"}
const C_NON_STR = id("13"); // {kind:"country", countryCodes:[7,null,true]}
const C_DATE = id("14"); // {kind:"country", countryCodes:[ISODate(0),"VN"]}
const SEA = id("15"); // {kind:"region", regionIds:["sea"]}
const SEA_PAD = id("16"); // {kind:"region", regionIds:["  sea "]}
const TWO = id("17"); // {kind:"region", regionIds:["b-west","a-east"]}
const R_UNKNOWN = id("18"); // {kind:"region", regionIds:["nowhere"]}
const R_EMPTY = id("19"); // {kind:"region", regionIds:[]}
const STR = id("20"); // {kind:"region", regionIds:["str"]}
const NUM = id("21"); // {kind:"region", regionIds:["num"]}
const NUL = id("22"); // {kind:"region", regionIds:["nul"]}
const R01 = id("31"); // vnth, role superadmin
const R02 = id("32"); // hq, role accountant
const R03 = id("33"); // hq, role field absent
const GHOST = id("34"); // hq, role ghost-role (R04, R12, R13)
const R05 = id("35"); // hq, role ""
const R06 = id("36"); // hq, role regional-banner-editor (with its admin_roles row)
const NO_ROW = id("ff"); // signs as an id no row has (R10)

/** Every row of useradmins this suite uses; each scenario picks its own. */
const ADMINS = {
  hq: adminDocument(HQ, { role: "viewer", scope: { kind: "hq" } }),
  missing: adminDocument(MISSING, { role: "viewer" }),
  nullScope: adminDocument(NULL_SCOPE, { role: "viewer", scope: null }),
  unknown: adminDocument(UNKNOWN, { role: "viewer", scope: { kind: "galaxy" } }),
  hqCodes: adminDocument(HQ_CODES, { role: "viewer", scope: { kind: "hq", countryCodes: ["VN"] } }),
  th: adminDocument(TH, { role: "viewer", scope: { kind: "country", countryCodes: ["TH"] } }),
  vnth: adminDocument(VNTH, { role: "viewer", scope: { kind: "country", countryCodes: ["vn", "TH"] } }),
  label: adminDocument(LABEL, { role: "viewer", scope: { kind: "country", countryCodes: ["Thailand"] } }),
  tha: adminDocument(THA, { role: "viewer", scope: { kind: "country", countryCodes: ["tha"] } }),
  dupes: adminDocument(DUPES, { role: "viewer", scope: { kind: "country", countryCodes: [" th ", "TH", "th"] } }),
  cEmpty: adminDocument(C_EMPTY, { role: "viewer", scope: { kind: "country", countryCodes: [] } }),
  cNoCodes: adminDocument(C_NO_CODES, { role: "viewer", scope: { kind: "country" } }),
  cNonStr: adminDocument(C_NON_STR, { role: "viewer", scope: { kind: "country", countryCodes: [7, null, true] } }),
  cDate: adminDocument(C_DATE, { role: "viewer", scope: { kind: "country", countryCodes: [new Date(0), "VN"] } }),
  sea: adminDocument(SEA, { role: "viewer", scope: { kind: "region", regionIds: ["sea"] } }),
  seaPad: adminDocument(SEA_PAD, { role: "viewer", scope: { kind: "region", regionIds: ["  sea "] } }),
  two: adminDocument(TWO, { role: "viewer", scope: { kind: "region", regionIds: ["b-west", "a-east"] } }),
  rUnknown: adminDocument(R_UNKNOWN, { role: "viewer", scope: { kind: "region", regionIds: ["nowhere"] } }),
  rEmpty: adminDocument(R_EMPTY, { role: "viewer", scope: { kind: "region", regionIds: [] } }),
  str: adminDocument(STR, { role: "viewer", scope: { kind: "region", regionIds: ["str"] } }),
  num: adminDocument(NUM, { role: "viewer", scope: { kind: "region", regionIds: ["num"] } }),
  nul: adminDocument(NUL, { role: "viewer", scope: { kind: "region", regionIds: ["nul"] } }),
  r01: adminDocument(R01, { role: "superadmin", scope: { kind: "country", countryCodes: ["vn", "TH"] } }),
  r02: adminDocument(R02, { role: "accountant", scope: { kind: "hq" } }),
  r03: adminDocument(R03, { scope: { kind: "hq" } }),
  ghost: adminDocument(GHOST, { role: "ghost-role", scope: { kind: "hq" } }),
  r05: adminDocument(R05, { role: "", scope: { kind: "hq" } }),
  r06: adminDocument(R06, { role: "regional-banner-editor", scope: { kind: "hq" } }),
};

/** The custom role R06 holds, as admin_roles stores it. */
const CUSTOM_ROLE = ejson({ _id: new ObjectId("64f0c0ffee0000000000d001"), roleId: "regional-banner-editor", system: false, permissions: ["banner:view"] });

/** The boot region: what admin_regions holds after Nest's boot seeder (the compiled SEA countries). */
const SEA_BOOT = ejson({ _id: new ObjectId("66f0000000000000000000a1"), slug: "sea", label: "Southeast Asia", countryCodes: ["TH", "VN", "PH", "LA"] });

/**
 * A decision as the Nest writer stores it: _id, the fields, then the audit fields. Market absent is the base row.
 * The id is the plan's label written out: cell(11) is 66f000000000000000000011 (the digits, not their hex value).
 */
function cell(n: number, fields: Record<string, unknown>): Record<string, unknown> {
  return ejson({ _id: new ObjectId(`66f00000${String(n).padStart(16, "0")}`), ...fields, updated_at: AT, updated_by: "admin-1" });
}

/** D1: the base, a TH overlay and a VN overlay (the plan's seven decisions). */
const D1 = (): Record<string, unknown>[] => [
  cell(1, { platform: "web", provider: "line", market: "TH", enabled: true }),
  cell(2, { platform: "ios", provider: "apple", enabled: true }),
  cell(3, { platform: "ios", provider: "google", market: null, enabled: true }),
  cell(4, { platform: "android", provider: "google", enabled: true }),
  cell(5, { platform: "ios", provider: "line", market: "TH", enabled: true }),
  cell(6, { platform: "ios", provider: "google", market: "TH", enabled: false }),
  cell(7, { platform: "ios", provider: "apple", market: "VN", enabled: false }),
];

/** D2: the post-update state. The …11 row is already false, as Mongo keeps an updated document in place (README §7.2). */
const D2 = (): Record<string, unknown>[] => [
  cell(11, { platform: "android", provider: "google", enabled: false }),
  cell(12, { platform: "ios", provider: "apple", enabled: true }),
  cell(13, { platform: "web", provider: "line", enabled: false }),
  cell(14, { platform: "ios", provider: "google", enabled: true }),
  cell(15, { platform: "ios", provider: "apple", market: "TH", enabled: true }),
  cell(16, { platform: "ios", provider: "apple", market: " th", enabled: false }),
  cell(17, { platform: "miniapp", provider: "telegram", market: "VNM", enabled: true }),
];

/** D3: refused, odd and non-boolean values, which the base must read as lean() does. */
const D3 = (): Record<string, unknown>[] => [
  cell(21, { platform: "ios", provider: "apple", enabled: "true" }),
  cell(22, { platform: "IOS", provider: "apple", enabled: true }),
  cell(23, { platform: "desktop", provider: "apple", enabled: true }),
  cell(24, { platform: "ios", provider: "github", enabled: true }),
  cell(25, { platform: "ios", provider: "google", enabled: new Int32(1) }),
  cell(26, { platform: "ios", provider: "line" }),
  cell(27, { platform: "android", provider: "google", market: new Int32(12), enabled: true }),
  cell(28, { platform: "android", provider: "line", market: "", enabled: true }),
];

/** Extra regions: each sits beside the boot region sea. */
const B_WEST = ejson({ _id: new ObjectId("66f0000000000000000000a2"), slug: "b-west", countryCodes: ["TH"] });
const A_EAST = ejson({ _id: new ObjectId("66f0000000000000000000a3"), slug: "a-east", countryCodes: ["VN", "PH"] });
const STR_REGION = ejson({ _id: new ObjectId("66f0000000000000000000a2"), slug: "str", countryCodes: "VN" });
const NUM_REGION = ejson({ _id: new ObjectId("66f0000000000000000000a2"), slug: "num", countryCodes: [new Int32(66), "VN"] });
const NUL_REGION = ejson({ _id: new ObjectId("66f0000000000000000000a2"), slug: "nul", countryCodes: [null, "vn"] });
const BROKEN = ejson({ _id: new ObjectId("66f0000000000000000000a2"), slug: "broken", countryCodes: null });

/** A GET of the route as identity `identity`, with the query string it names. */
const get = (identity: string, query = ""): GoldenSuiteRequest => ({ method: "GET", path: `${PATH}${query}`, auth: signedAs(identity) });

/** `count` query pairs that are not market, for the pair limit (node:querystring parses at most 1000). */
const filler = (count: number) => Array.from({ length: count }, (_, i) => `k${i}=1`).join("&");

const suite: GoldenSuite = {
  op: "GET /admin/auth-provider-availability",
  scenarios: [
    {
      name: "D0, no matrix rows, R_BOOT: E1-E3, an empty answer for HQ and for a country",
      now: NOW,
      collections: {
        useradmins: [ADMINS.hq, ADMINS.th],
        admin_regions: [SEA_BOOT],
      },
      requests: [
        get(HQ), // E1
        get(HQ, "?market=th"), // E2
        get(TH), // E3
      ],
    },
    {
      name: "D1 with R_BOOT: the base, both overlays, every scope key, the refusals and the protocol cases",
      now: NOW,
      collections: {
        useradmins: [
          ADMINS.hq,
          ADMINS.missing,
          ADMINS.nullScope,
          ADMINS.unknown,
          ADMINS.hqCodes,
          ADMINS.th,
          ADMINS.vnth,
          ADMINS.label,
          ADMINS.tha,
          ADMINS.dupes,
          ADMINS.cEmpty,
          ADMINS.cNoCodes,
          ADMINS.cNonStr,
          ADMINS.cDate,
          ADMINS.sea,
          ADMINS.seaPad,
          ADMINS.rUnknown,
          ADMINS.rEmpty,
          ADMINS.r01,
          ADMINS.r02,
          ADMINS.r03,
          ADMINS.ghost,
          ADMINS.r05,
          ADMINS.r06,
        ],
        admin_roles: [CUSTOM_ROLE],
        admin_regions: [SEA_BOOT],
        auth_provider_availability: D1(),
      },
      requests: [
        get(HQ), // Q01
        get(HQ, "?market="), // Q02
        get(HQ, "?market=%20%20"), // Q03
        get(HQ, "?market"), // Q04
        get(HQ, "?market=th"), // Q05
        get(HQ, "?market=TH"), // Q06
        get(HQ, "?market=%20th%09"), // Q07
        get(HQ, "?market=%54%48"), // Q08
        get(HQ, "?market=t+h"), // Q09
        get(HQ, "?market=THA"), // Q10
        get(HQ, "?market=T1"), // Q11
        get(HQ, "?market=ZZ"), // Q12
        get(HQ, "?market=th&market=th"), // Q13
        get(HQ, "?market[]=th"), // Q14
        get(HQ, "?Market=th"), // Q15
        get(HQ, "?foo=bar&market=th"), // Q16
        get(HQ, "?market=vn&"), // Q17
        get(HQ, `?${filler(999)}&market=th`), // Q18
        get(HQ, `?${filler(1000)}&market=th`), // Q19
        get(HQ, "?market=%C3%9F"), // Q20
        get(MISSING), // H1
        get(MISSING, "?market=vn"), // H2
        get(NULL_SCOPE, "?market=th"), // H3
        get(UNKNOWN, "?market=th"), // H4
        get(HQ_CODES), // H5
        get(TH), // C01
        get(TH, "?market="), // C02
        get(TH, "?market=th"), // C03
        get(TH, "?market=vn"), // C04
        get(TH, "?market=THA"), // C05
        get(TH, "?market=ZZ"), // C06
        get(TH, "?market=th&market=th"), // C07
        get(TH, "?market=t+h"), // C08
        get(TH, "?market[]=vn"), // C09
        get(VNTH), // C10
        get(VNTH, "?market=th"), // C11
        get(VNTH, "?market=%20%20"), // C12
        get(LABEL), // C13
        get(THA), // C14
        get(THA, "?market=th"), // C15
        get(DUPES), // C16
        get(C_EMPTY, "?market=th"), // C17
        get(C_NO_CODES), // C18
        get(C_NON_STR), // C19
        get(C_DATE), // C20
        get(SEA), // G01
        get(SEA_PAD, "?market=vn"), // G02
        get(SEA, "?market=sg"), // G03
        get(R_UNKNOWN, "?market=th"), // G06
        get(R_EMPTY), // G07
        get(R01), // R01
        get(R02, "?market=vn"), // R02
        get(R03), // R03
        get(GHOST), // R04
        get(R05), // R05
        get(R06), // R06
        { method: "GET", path: PATH }, // R09, no Authorization
        get(NO_ROW), // R10
        get(GHOST, "?market=th&token=secret"), // R13
        { method: "HEAD", path: `${PATH}?market=th`, auth: signedAs(HQ) }, // P01
        { method: "GET", path: PATH, headers: { "if-none-match": "{{etag:0}}" }, auth: signedAs(HQ) }, // P02
        { method: "GET", path: PATH, headers: { "if-none-match": "{{etag:0}}", "cache-control": "no-cache" }, auth: signedAs(HQ) }, // P03
        { method: "GET", path: PATH, headers: { "if-none-match": "*" }, auth: signedAs(HQ) }, // P04
        { method: "GET", path: PATH, headers: { origin: "https://admin.gogocash.co" }, auth: signedAs(HQ) }, // P05
        { method: "GET", path: PATH, headers: { origin: "https://evil.example" }, auth: signedAs(HQ) }, // P06
        { method: "OPTIONS", path: PATH, headers: { origin: "https://admin.gogocash.co", "access-control-request-method": "GET" } }, // P07
        { method: "GET", path: "/ADMIN/Auth-Provider-Availability/", auth: signedAs(HQ) }, // P08
        { method: "GET", path: `${PATH}//`, auth: signedAs(HQ) }, // P09
        { method: "GET", path: PATH, headers: { "if-none-match": "{{etag:41}}" }, auth: signedAs(C_EMPTY) }, // P10
      ],
    },
    {
      name: "D1 with R_TWO: the regions in slug order, a-east before b-west",
      now: NOW,
      collections: {
        useradmins: [ADMINS.two],
        admin_regions: [SEA_BOOT, B_WEST, A_EAST],
        auth_provider_availability: D1(),
      },
      requests: [
        get(TWO), // G04
        get(TWO, "?market=th"), // G05
      ],
    },
    {
      name: "D1 with R_EMPTY: no region row, so the compiled SEA",
      now: NOW,
      collections: {
        useradmins: [ADMINS.sea],
        admin_regions: [],
        auth_provider_availability: D1(),
      },
      requests: [get(SEA)], // G08
    },
    {
      name: "D1 with R_STR: a country list held as a string spreads into characters",
      now: NOW,
      collections: {
        useradmins: [ADMINS.str],
        admin_regions: [SEA_BOOT, STR_REGION],
        auth_provider_availability: D1(),
      },
      requests: [get(STR)], // G09
    },
    {
      name: "D1 with R_NUM: a numeric country code fails for its region and not for HQ or a country",
      now: NOW,
      collections: {
        useradmins: [ADMINS.num, ADMINS.hq, ADMINS.th],
        admin_regions: [SEA_BOOT, NUM_REGION],
        auth_provider_availability: D1(),
      },
      requests: [
        get(NUM), // G10
        get(HQ), // G11
        get(TH), // G12
      ],
    },
    {
      name: "D1 with R_NULLCODE: a null country code is dropped and the lower-case one kept",
      now: NOW,
      collections: {
        useradmins: [ADMINS.nul],
        admin_regions: [SEA_BOOT, NUL_REGION],
        auth_provider_availability: D1(),
      },
      requests: [get(NUL)], // G13
    },
    {
      name: "D1 with R_BROKEN: a null country list is a 500 for every admin past the guards, and a guard refusal still wins",
      now: NOW,
      collections: {
        useradmins: [ADMINS.hq, ADMINS.cEmpty, ADMINS.ghost],
        admin_regions: [SEA_BOOT, BROKEN],
        auth_provider_availability: D1(),
      },
      requests: [
        get(HQ), // B01
        get(C_EMPTY), // B02
        get(GHOST), // R12
      ],
    },
    {
      name: "D2 with R_BOOT: the post-update row keeps its position, and an overlay keeps the last value",
      now: NOW,
      collections: {
        useradmins: [ADMINS.hq, ADMINS.th],
        admin_regions: [SEA_BOOT],
        auth_provider_availability: D2(),
      },
      requests: [
        get(HQ), // O1
        get(HQ, "?market=th"), // O2
        get(TH), // O3
        get(HQ, "?market=VNM"), // O4
      ],
    },
    {
      name: "D3 with R_BOOT: refused, odd and non-boolean values are dropped or read as false",
      now: NOW,
      collections: {
        useradmins: [ADMINS.hq],
        admin_regions: [SEA_BOOT],
        auth_provider_availability: D3(),
      },
      requests: [
        get(HQ), // X1
        get(HQ, "?market=th"), // X2
      ],
    },
  ],
};

export default suite;
