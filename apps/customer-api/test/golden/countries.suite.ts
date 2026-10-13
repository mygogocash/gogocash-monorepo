// What the golden recording of GET /countries asks Nest (packages/api-contract-golden,
// README "Recording"). Edit it only together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/customer-api/test/golden/countries.suite.ts --out apps/customer-api/test/golden/countries.golden.json
import type { GoldenSuite } from "../../../../packages/api-contract-golden/src/index.ts";

const NOW = "2026-09-21T13:33:20.000Z";
const TH = {
  _id: { $oid: "66f0000000000000000000a1" },
  iso2: "TH",
  name: "Thailand",
  timezone: "Asia/Bangkok",
  locale_ids: ["en", "th"],
  payout_rails: ["promptpay"],
  fee_lane: "THB",
  updated_at: { $date: { $numberLong: "1790000000000" } },
  updated_by: "admin-1",
};

const suite: GoldenSuite = {
  op: "GET /countries",
  scenarios: [
    {
      name: "an empty registry answers the compiled seed list",
      now: NOW,
      collections: { countries: [] },
      requests: [{ method: "GET", path: "/countries" }],
    },
    {
      name: "byte order with null first, missing versus null, the registry filters, and Express's HEAD, conditional GET, matching and CORS",
      now: NOW,
      collections: {
        countries: [
          TH,
          { ...TH, _id: { $oid: "66f0000000000000000000b1" }, iso2: "vn" },
          { ...TH, _id: { $oid: "66f0000000000000000000b2" }, iso2: "SG" },
          {
            _id: { $oid: "66f0000000000000000000c1" },
            iso2: "MY",
            name: null,
            locale_ids: ["en", "xx-unknown", { $numberInt: "7" }],
            fee_lane: "GBP",
            updated_by: { $numberInt: "42" },
          },
          { _id: { $oid: "66f0000000000000000000d2" }, iso2: null, name: "No code" },
        ],
      },
      requests: [
        { method: "GET", path: "/countries" },
        { method: "HEAD", path: "/countries" },
        { method: "GET", path: "/countries", headers: { "if-none-match": "{{etag:0}}" } },
        { method: "GET", path: "/COUNTRIES/" },
        { method: "GET", path: "/countrie%73?x=1" },
        { method: "OPTIONS", path: "/countries", headers: { origin: "https://admin.gogocash.co", "access-control-request-method": "GET" } },
        { method: "GET", path: "/countries", headers: { origin: "https://evil.example" } },
        { method: "GET", path: "/countries", headers: { origin: "https://admin.gogocash.co" } },
      ],
    },
  ],
};

export default suite;
