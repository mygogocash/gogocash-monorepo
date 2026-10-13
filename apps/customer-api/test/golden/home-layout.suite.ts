// What the golden recording of GET /home-layout asks Nest (packages/api-contract-golden,
// README "Recording"). Edit it only together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/customer-api/test/golden/home-layout.suite.ts --out apps/customer-api/test/golden/home-layout.golden.json
import type { GoldenSuite } from "../../../../packages/api-contract-golden/src/index.ts";

const NOW = "2026-09-21T13:33:20.000Z";

const suite: GoldenSuite = {
  op: "GET /home-layout",
  scenarios: [
    {
      name: "the compiled layout without a market, for one with no document, and for values parseIso2 refuses",
      now: NOW,
      collections: { market_home_layout: [] },
      requests: [
        { method: "GET", path: "/home-layout" },
        { method: "GET", path: "/home-layout?market=th" },
        { method: "GET", path: "/home-layout?market=th&market=sg" },
        { method: "GET", path: "/home-layout?market=thailand" },
      ],
    },
    {
      name: "a recorded layout read through Mongo's equality, unknown modules dropped, with Express's HEAD and conditional GET",
      now: NOW,
      collections: {
        market_home_layout: [
          {
            _id: { $oid: "66f0000000000000000000e1" },
            market: "TH",
            modules: [
              { id: "top_brands", state: "live" },
              { id: "hero_banners", state: "hidden" },
              { id: "not_a_module", state: "live" },
            ],
            updated_at: { $date: { $numberLong: "1790000000000" } },
            updated_by: "admin-1",
          },
          { _id: { $oid: "66f0000000000000000000e2" }, market: "SG", modules: [], updated_by: { $numberInt: "7" } },
        ],
      },
      requests: [
        { method: "GET", path: "/home-layout?market=TH" },
        { method: "GET", path: "/home-layout?market=%20th%20" },
        { method: "HEAD", path: "/home-layout?market=TH" },
        { method: "GET", path: "/home-layout?market=TH", headers: { "if-none-match": "{{etag:0}}" } },
        { method: "GET", path: "/home-layout?market=sg" },
      ],
    },
  ],
};

export default suite;
