// What the golden recording of GET /admin/floating-widget/{market} asks Nest
// with maintenance mode on, and both session channels enabled (W1 S2 op 9,
// D8 and §J.5): a GET passes maintenance, so the read still answers. The same
// sets-basic documents as floating-widget.suite.ts. Edit it only together with
// a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/floating-widget-sessions.suite.ts --out apps/admin-api/test/golden/floating-widget-sessions.golden.json
import { Int32, ObjectId } from "mongodb";

import type { GoldenSuite } from "../../../../packages/api-contract-golden/src/index.ts";
import { adminDocument, ejson, SESSION_AND_MAINTENANCE_ENV, signedAs } from "./kit.ts";

const NOW = "2026-10-01T03:04:05.678Z";
const START = new Date("2026-10-01T00:00:00.000Z");
const END = new Date("2026-10-08T00:00:00.000Z");
const CREATED = new Date("2026-09-30T00:00:00.000Z");
const STATIC = "https://media.gogocash.co/floating-widget/";
const ANIMATED = "https://media.gogocash.co/floating-widget-animated/";

const HQ = "64f0c0ffee0000000000a001";
const SEA_ACCOUNTANT = "64f0c0ffee0000000000a009";
const CUSTOM_BANNER = "64f0c0ffee0000000000a013";
const NULL_ROLE = "64f0c0ffee0000000000a016";

const APPEARANCE = { size: 64, shape: "circle", corner: "bottom-right" };
const TH_WIDGETS = [
  {
    widget_id: "fw-low",
    appearance: APPEARANCE,
    enabled: true,
    priority: 10,
    label: "Low",
    image_static_url: `${STATIC}low.webp`,
    image_animated_url: null,
    motion: "none",
    link_kind: "app",
    link: "quest",
    starts_at: START,
    ends_at: END,
  },
  {
    widget_id: "fw-high",
    appearance: APPEARANCE,
    enabled: false,
    priority: 90,
    label: "High",
    image_static_url: `${STATIC}high.webp`,
    image_animated_url: `${ANIMATED}high.webp`,
    motion: "pulse",
    link_kind: "external",
    link: "https://example.com/high",
    starts_at: START,
    ends_at: END,
  },
  {
    widget_id: "fw-mid",
    appearance: APPEARANCE,
    enabled: true,
    priority: 50,
    label: "Mid",
    image_static_url: `${STATIC}mid.webp`,
    image_animated_url: null,
    motion: "wiggle",
    link_kind: "app",
    link: "wallet",
    starts_at: new Date("2026-09-01T00:00:00.000Z"),
    ends_at: new Date("2026-09-08T00:00:00.000Z"),
  },
];

const suite: GoldenSuite = {
  op: "GET /admin/floating-widget/{market}",
  env: SESSION_AND_MAINTENANCE_ENV,
  scenarios: [
    {
      name: "sets-basic: maintenance on, and the read still answers",
      now: NOW,
      collections: {
        useradmins: [
          adminDocument(HQ, { role: "viewer", scope: { kind: "hq" } }),
          adminDocument(SEA_ACCOUNTANT, { role: "accountant", scope: { kind: "region", regionIds: [" sea ", 7] } }),
          adminDocument(CUSTOM_BANNER, { role: "banner_reader", scope: { kind: "country", countryCodes: ["VN"] } }),
          adminDocument(NULL_ROLE, { role: null, scope: { kind: "country", countryCodes: ["TH"] } }),
        ],
        admin_roles: [
          ejson({ _id: new ObjectId("64f0c0ffee0000000000d001"), roleId: "banner_reader", system: false, permissions: ["banner:view"] }),
        ],
        admin_regions: [
          ejson({ _id: new ObjectId("64f0c0ffee0000000000e001"), slug: "sea", label: "Southeast Asia", countryCodes: ["TH", "VN", "PH", "LA"] }),
        ],
        countries: ["TH", "VN", "PH", "LA", "ID", "SG", "MY", "MM", "US", "ST", "KH"].map((iso2, index) =>
          ejson({ _id: new ObjectId(`64f0c0ffee0000000000c0${String(index + 1).padStart(2, "0")}`), iso2, name: iso2, timezone: "UTC" }),
        ),
        floating_widget_sets: [
          ejson({
            _id: new ObjectId("64f0c0ffee0000000000b001"),
            key: "TH",
            market: "TH",
            widgets: TH_WIDGETS,
            createdAt: CREATED,
            updatedAt: CREATED,
            __v: new Int32(0),
          }),
        ],
      },
      requests: [
        // Group C's maintenance case: MAINTENANCE_MODE_ENABLED=1 does not stop a GET.
        { method: "GET", path: "/admin/floating-widget/TH", auth: signedAs(HQ) },
      ],
    },
  ],
};

export default suite;
