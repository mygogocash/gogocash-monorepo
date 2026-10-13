// What the golden recording of GET /admin/home-layout asks Nest (W1 S2 op 1):
// the recorded scenario (identities, scopes, query spellings, data shapes and
// HTTP) and the empty table. The documents are the fixtures of
// test/support/home-layout-fixtures.ts, written as canonical EJSON. Edit this
// file only together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/home-layout.suite.ts --out apps/admin-api/test/golden/home-layout.golden.json
import type { GoldenAdminAuth, GoldenSuite, GoldenSuiteRequest } from "../../../../packages/api-contract-golden/src/index.ts";
import * as F from "../support/home-layout-fixtures.ts";
import { ejson, signedAs } from "./kit.ts";

const ADMIN = "/admin/home-layout";

/** Identity n of the recorded useradmins rows (01 … 26), signed as a web-channel access token. */
const as = (n: number, auth: Partial<GoldenAdminAuth> = {}) => signedAs(F.identityId(n), auth);

const identities = (): Record<string, readonly unknown[]> => ({
  useradmins: F.IDENTITY_DOCUMENTS.map((document) => ejson(document)),
  admin_roles: [ejson(F.CUSTOM_ROLE_DOCUMENT)],
});

const requests: GoldenSuiteRequest[] = [
  // A: identities. A01–A10 are the allowed roles, A11–A15 the refused ones, A16 and A17 the custom roles.
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(1) }, // A01 viewer
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(2) }, // A02 support
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(3) }, // A03 approver
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(4) }, // A04 superadmin
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(5) }, // A05 super_admin
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(6) }, // A06 admin
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(7) }, // A07 editor
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(8) }, // A08 accountant
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(9) }, // A09 role absent
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(10) }, // A10 role null
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(11) }, // A11 role ''
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(12) }, // A12 ghost-role
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(13) }, // A13 Superadmin
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(14) }, // A14 constructor
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(15) }, // A15 __proto__
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(16) }, // A16 matrix_custom_role, no admin_roles row
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(17) }, // A17 custom-held, with its row
  { method: "GET", path: "/admin/home-layout?market=TH" }, // A20 no Authorization header
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(1, { issuedSecondsAgo: 901 }) }, // A21 expired
  { method: "GET", path: "/admin/home-layout?market=TH", auth: signedAs(F.NO_ROW) }, // A22 no row
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(26) }, // A23 the token says 0, the row says 1
  // B: scopes. Every one reads TH: no geo-scope is applied.
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(18) }, // B01 hq
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(19) }, // B02 country TH
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(20) }, // B03 country SG, reading TH
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(21) }, // B04 country [], reading TH
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(22) }, // B05 region sea
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(23) }, // B06 region nowhere
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(24) }, // B07 scope {}
  { method: "GET", path: "/admin/home-layout?market=TH", auth: as(25) }, // B08 galaxy
  // C: query spellings. C01–C11 are the 200s, C20–C35 the 400s, C40 and C41 and C43 the guard-order cases.
  { method: "GET", path: "/admin/home-layout?market=th", auth: as(1) }, // C01
  { method: "GET", path: "/admin/home-layout?market=%20th%20", auth: as(1) }, // C02
  { method: "GET", path: "/admin/home-layout?market=+th+", auth: as(1) }, // C03
  { method: "GET", path: "/admin/home-layout?market=%E2%80%83th%0A", auth: as(1) }, // C04
  { method: "GET", path: "/admin/home-layout?market=%74h", auth: as(1) }, // C05
  { method: "GET", path: "/admin/home-layout?m%61rket=th", auth: as(1) }, // C06
  { method: "GET", path: "/admin/home-layout?market=th&foo=bar&foo=baz", auth: as(1) }, // C07
  { method: "GET", path: "/admin/home-layout?market=zz", auth: as(1) }, // C08
  { method: "GET", path: "/admin/home-layout?market=%C3%9F", auth: as(1) }, // C09
  { method: "GET", path: "/admin/home-layout?market=%EF%AC%80", auth: as(1) }, // C10
  { method: "GET", path: "/admin/home-layout?market=%C4%B1d", auth: as(1) }, // C11
  { method: "GET", path: "/admin/home-layout", auth: as(1) }, // C20
  { method: "GET", path: "/admin/home-layout?", auth: as(1) }, // C21
  { method: "GET", path: "/admin/home-layout?market", auth: as(1) }, // C22
  { method: "GET", path: "/admin/home-layout?market=", auth: as(1) }, // C23
  { method: "GET", path: "/admin/home-layout?market=%20%20", auth: as(1) }, // C24
  { method: "GET", path: "/admin/home-layout?market=THA", auth: as(1) }, // C25
  { method: "GET", path: "/admin/home-layout?market=t1", auth: as(1) }, // C26
  { method: "GET", path: "/admin/home-layout?market=t%00h", auth: as(1) }, // C27
  { method: "GET", path: "/admin/home-layout?market=%zz", auth: as(1) }, // C28
  { method: "GET", path: "/admin/home-layout?market=TH&market=SG", auth: as(1) }, // C29
  { method: "GET", path: "/admin/home-layout?market=th&market=", auth: as(1) }, // C30
  { method: "GET", path: "/admin/home-layout?market[]=th", auth: as(1) }, // C31
  { method: "GET", path: "/admin/home-layout?MARKET=th", auth: as(1) }, // C32
  { method: "GET", path: "/admin/home-layout?country=th", auth: as(1) }, // C33
  { method: "GET", path: "/admin/home-layout?market=t+h", auth: as(1) }, // C34
  { method: "GET", path: "/admin/home-layout?market=%E2%80%8Bth", auth: as(1) }, // C35
  { method: "GET", path: "/admin/home-layout" }, // C40 no token, no query: the guard answers first
  { method: "GET", path: "/admin/home-layout?market=THA", auth: as(11) }, // C41 role '', with a bad market
  { method: "GET", path: "/admin/home-layout?market=TH&token=abc", auth: as(1, { issuedSecondsAgo: 901 }) }, // C43 expired, with a token in the query
  // D: data shapes, lower-case codes, one answer per row of the recorded scenario.
  { method: "GET", path: "/admin/home-layout?market=jp", auth: as(1) }, // D01 row 2: categories twice, LIVE, an unknown id, a note
  { method: "GET", path: "/admin/home-layout?market=vn", auth: as(1) }, // D02 row 3: bogus items, numbers, a nested array
  { method: "GET", path: "/admin/home-layout?market=sg", auth: as(1) }, // D03 row 4: no modules field
  { method: "GET", path: "/admin/home-layout?market=my", auth: as(1) }, // D04 row 5: modules null
  { method: "GET", path: "/admin/home-layout?market=id", auth: as(1) }, // D05 row 6: modules [] with audit keys
  { method: "GET", path: "/admin/home-layout?market=kh", auth: as(1) }, // D06 row 7: modules a string
  { method: "GET", path: "/admin/home-layout?market=tl", auth: as(1) }, // D07 row 8: modules an object
  { method: "GET", path: "/admin/home-layout?market=ph", auth: as(1) }, // D08 row 9: null audit fields
  { method: "GET", path: "/admin/home-layout?market=hk", auth: as(1) }, // D09 row 10: updated_at a string, updated_by a number
  { method: "GET", path: "/admin/home-layout?market=gb", auth: as(1) }, // D10 row 11: stored lower case, no match
  { method: "GET", path: "/admin/home-layout?market=la", auth: as(1) }, // D11 row 12: an array market
  { method: "GET", path: "/admin/home-layout?market=mm", auth: as(1) }, // D12 row 12: the array's second code
  { method: "GET", path: "/admin/home-layout?market=kr", auth: as(1) }, // D13 row 13: a number then a code
  { method: "GET", path: "/admin/home-layout?market=au", auth: as(1) }, // D14 row 14: a nested array does not match
  { method: "GET", path: "/admin/home-layout?market=lm", auth: as(1) }, // D15 row 15: a number market
  { method: "GET", path: "/admin/home-layout?market=bn", auth: as(1) }, // D16 row 16: a symbol market and symbol fields
  { method: "GET", path: "/admin/home-layout?market=nz", auth: as(1) }, // D17 row 17: an array of a symbol
  { method: "GET", path: "/admin/home-layout?market=cn", auth: as(1) }, // D18 row 18: an updated_at before 1900
  { method: "GET", path: "/admin/home-layout?market=in", auth: as(1) }, // D19 row 19: the earliest JS date
  { method: "GET", path: "/admin/home-layout?market=us", auth: as(1) }, // D20 row 20: the latest JS date
  { method: "GET", path: "/admin/home-layout?market=de", auth: as(1) }, // D21 row 21: a null module item, 500
];

// G: HTTP. G01 is the exchange the two If-None-Match cases below name.
const g01 = requests.length;
requests.push(
  { method: "HEAD", path: "/admin/home-layout?market=th", auth: as(1) }, // G01 HEAD
  { method: "GET", path: "/admin/home-layout?market=th", headers: { "if-none-match": `{{etag:${g01}}}` }, auth: as(1) }, // G02 If-None-Match = G01's ETag
  { method: "GET", path: "/admin/home-layout?market=th", headers: { "if-none-match": 'W/"0-x"' }, auth: as(1) }, // G03 a stale tag
  { method: "GET", path: "/admin/home-layout/?market=th", auth: as(1) }, // G04 trailing slash
  { method: "GET", path: "/ADMIN/HOME-LAYOUT?market=th", auth: as(1) }, // G05 upper case
  { method: "GET", path: "/admin/home-layout?market=th", headers: { origin: "https://admin.gogocash.co" }, auth: as(1) }, // G06 an allowed origin
  { method: "GET", path: "/admin/home-layout?market=th", headers: { origin: "https://evil.example" }, auth: as(1) }, // G07 a refused origin
  { method: "HEAD", path: "/admin/home-layout?market=th" }, // G08 HEAD, no token
  { method: "HEAD", path: "/admin/home-layout?market=th", headers: { "if-none-match": `{{etag:${g01}}}` }, auth: as(1) }, // G09 HEAD, If-None-Match = G01's ETag
);

const suite: GoldenSuite = {
  op: "GET /admin/home-layout",
  scenarios: [
    {
      name: "the recorded scenario: identities, scopes, query spellings, data shapes and HTTP",
      now: F.NOW,
      collections: { ...identities(), market_home_layout: F.HL_MAIN_DOCUMENTS.map((document) => ejson(document)) },
      requests,
    },
    {
      name: "the empty table: compiled answers, and no geo-scope applied to a country admin",
      now: F.NOW,
      collections: identities(),
      requests: [
        { method: "GET", path: "/admin/home-layout?market=th", auth: as(1) }, // F01 viewer
        { method: "GET", path: "/admin/home-layout?market=sg", auth: as(4) }, // F02 superadmin
        { method: "GET", path: "/admin/home-layout", auth: as(1) }, // F03 no market: 400
        { method: "GET", path: "/admin/home-layout?market=th", auth: as(21) }, // F04 country [], reading TH
      ],
    },
  ],
};

export default suite;
