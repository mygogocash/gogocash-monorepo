import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { parseRouteManifest } from "../src/manifest.ts";
import { bucketOf, flipWaveOf, parseWaves, WAVE_IDS, waveOf, WavesError, type WaveId } from "../src/waves.ts";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const readJson = (path: string): unknown => JSON.parse(readFileSync(join(repo, path), "utf8"));

const manifest = parseRouteManifest(readJson("packages/api-contract/route-manifest.json"));
const committed = parseWaves(readJson("packages/api-contract/waves.json"), manifest);
const domains = readJson("packages/db/ddl/domains.json") as {
  schemas: Record<string, string>;
  modules: Record<string, string>;
  collections: Record<string, string>;
  splits: Record<string, Record<string, readonly string[]>>;
};

/** Every exported controller class under apps/api/src, with its file relative to src. */
function controllerFiles(): Map<string, string> {
  const src = join(repo, "apps/api/src");
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".controller.ts")) {
        for (const match of readFileSync(path, "utf8").matchAll(/export class (\w+)/g)) {
          files.set(match[1], relative(src, path));
        }
      }
    }
  };
  walk(src);
  return files;
}

const files = controllerFiles();

/**
 * W1 from the source of truth: the routes of every module packages/db maps
 * to app_config, plus the AdminController handlers that write the W1
 * banner and merchandising tables through AdminBannerService and
 * AdminMerchandisingService (the domains.json collection overrides).
 */
function deriveW1(): string[] {
  const modules = Object.entries(domains.modules)
    .filter(([, domain]) => domain === "app_config")
    .map(([module]) => module);
  const ops = new Set(
    manifest.routes
      .filter((route) => modules.some((module) => (files.get(route.controller) ?? "").startsWith(`${module}/`)))
      .map((route) => route.op),
  );
  const admin = readFileSync(join(repo, "apps/api/src/admin/admin.controller.ts"), "utf8");
  for (const route of manifest.routes.filter((candidate) => candidate.controller === "AdminController")) {
    const start = admin.search(new RegExp(`\\n  (?:async\\s+)?${route.handler}\\s*\\(`));
    if (start < 0) continue;
    const rest = admin.slice(start + 1);
    const next = rest.search(/\n  @(Get|Post|Put|Patch|Delete)\(/);
    const body = next > 0 ? rest.slice(0, next) : rest;
    if (/this\.adminBanners\.|this\.adminMerchandising\./.test(body)) ops.add(route.op);
  }
  return [...ops].sort();
}

/**
 * Module mappings the wave plans propose and the founder has not decided yet
 * (docs/migration/waves/README.md, "Pending map changes"). They place routes
 * only: domains.json, and with it the DDL, changes in the owning wave's S0.
 * A test below fails once domains.json carries the same mapping, so the
 * entry is deleted in that PR.
 */
const PROPOSED_MODULES: Readonly<Record<string, string>> = {
  // W2 and W5: the policy and category integrity cluster flips with W5's catalog core.
  policy: "catalog",
  // W4: Play Integrity challenges are consumed by the W7 withdraw guards.
  "play-integrity": "money_core",
  // W4: GoGoPass admin reads, today caught by the root admin entry, the redemptions list (496) included.
  "admin/gogopass": "identity",
  // W5: directories without a schema whose routes write or read catalog tables.
  "admin/affiliate-catalog": "catalog",
  "admin/brand-pages": "catalog",
  "admin/commission-management": "catalog",
  "admin/involve-quota": "catalog",
  "admin/missing-orders": "catalog",
  "admin/stuck-reservations": "catalog",
  "admin/tracking-links": "catalog",
  "admin/tracking-liveness": "catalog",
  affiliate: "catalog",
  compare: "catalog",
  golink: "catalog",
  // W7: directories without a schema whose routes write money_core tables.
  accesstrade: "money_core",
  "admin/rejection-reasons": "money_core",
  "admin/transactions": "money_core",
  "admin/withdraw-fee-coupons": "money_core",
  optimise: "money_core",
};

/**
 * The table placements the wave designs were written against: domains.json `collections` and `splits`.
 * The derivation places a route by its module and its handler rules, never by the table it writes, so a
 * re-map would otherwise pass unseen. A re-map is a wave change: it moves this pin and the waves it
 * changes in the same PR (docs/migration/waves/README.md, "Pending map changes").
 */
const PINNED_TABLES = {
  collections: {
    "all_brand_banners": "app_config",
    "banners": "app_config",
    "categories": "content",
    "commerce_carts": "money_core",
    "commerce_inventory_reservations": "money_core",
    "commerce_orders": "money_core",
    "commerce_payment_attempts": "money_core",
    "coupon_activities": "catalog",
    "coupons": "catalog",
    "environment_sentinels": "catalog",
    "landingrailconfigs": "app_config",
    "missingorders": "catalog",
    "missionorders": "catalog",
    "quest_conversion_score_operations": "rewards",
    "quest_conversion_score_operator_cursors": "rewards",
    "quest_conversion_score_operator_preimages": "rewards",
    "quest_conversion_score_operator_rollbacks": "rewards",
    "referralclaims": "money_core",
    "referralcodeentries": "money_core",
    "referralfunneldays": "money_core",
    "referrallinkopens": "money_core",
    "referralpayouts": "money_core",
    "referralprogrammes": "money_core",
    "referralshares": "money_core",
    "referralvisits": "money_core",
    "specific_page_banners": "app_config",
    "terms_acceptances": "identity",
    "terms_decisions": "identity",
    "topbrandconfigs": "app_config",
    "usermycashbacks": "money_core",
    "withdraw_payout_identifier_rejections": "money_core",
    "unmapped_rejection_notes": "money_core",
    "rejection_reason_note_maps": "money_core",
  },
  splits: {
    offers: {
      money_core: [
        "extra_point",
      ],
    },
    users: {
      money_core: [
        "address",
        "email_mcb",
        "mycashback_link_released_at",
        "mycashback_linked_at",
        "mycashback_linked_by",
        "mycashback_linked_ids",
        "quest_task_award_lock_seq",
        "referral_window_days",
        "referred_by",
        "verified_phone_e164",
        "wallet_frozen",
        "wallet_frozen_at",
        "wallet_frozen_by",
        "withdraw_lock_seq",
      ],
    },
  },
} as const;

/**
 * Collection re-maps the wave designs propose and the founder has not decided yet
 * (docs/migration/waves/README.md, "Pending map changes"). Like PROPOSED_MODULES they change no DDL
 * here: the writer check reads table waves through them. A test below fails once the generated DDL
 * places a table in its proposed schema, so the entry is deleted in that PR.
 */
const PROPOSED_COLLECTIONS: Readonly<Record<string, string>> = {
  // W5: written inside the catalog writers' transactions (the policy fence, the offer delete).
  categories: "catalog",
  searchboostrules: "catalog",
  // W5: commerce follows the catalog inventory it changes (decision 13).
  commerce_carts: "catalog",
  commerce_inventory_reservations: "catalog",
  commerce_orders: "catalog",
  commerce_payment_attempts: "catalog",
  // W7: its only writers are the MyCashback claims, in tx site 2.
  mycashbackclaimotps: "money_core",
};

/** Each table's schema in the generated draft DDL (packages/db/ddl/draft/<schema>.sql). */
const ddlSchemaOf = new Map<string, string>();
for (const schema of Object.keys(domains.schemas)) {
  const sql = readFileSync(join(repo, `packages/db/ddl/draft/${schema}.sql`), "utf8");
  for (const match of sql.matchAll(/^CREATE TABLE "([a-z_]+)"\."([a-z0-9_]+)" \(/gm)) ddlSchemaOf.set(match[2], match[1]);
}

/** The wave that owns a table: its pending re-map or its DDL schema, through `schemas`. Undefined for an unknown table. */
const tableWave = (table: string): WaveId | undefined =>
  domains.schemas[PROPOSED_COLLECTIONS[table] ?? ddlSchemaOf.get(table) ?? ""] as WaveId | undefined;

/** The wave that owns a money-group field of a table (domains.json `splits`): the wave of the schema it is split into. */
const fieldWave = (table: string, field: string): WaveId | undefined => {
  const split = Object.entries(domains.splits[table] ?? {}).find(([, fields]) => fields.includes(field));
  return split ? (domains.schemas[split[0]] as WaveId | undefined) : undefined;
};

interface HandlerRule {
  readonly controller: string;
  /** Tested against each handler body of the controller; a match adopts or drops that route. */
  readonly calls: RegExp;
  /**
   * Tables the matched handlers write. Required when the controller has a module wave: there a rule moves only
   * writers, to the latest wave among the tables they write. A read stays in its module's wave.
   */
  readonly writes?: readonly string[];
}

interface WaveRule {
  /** Whole controllers added by name. Only for controllers with no module wave (an `admin/*` directory without a mapping). */
  readonly controllers?: readonly string[];
  /** Handlers in other modules that this wave takes, by the service calls in their bodies. */
  readonly adopt?: readonly HandlerRule[];
  /** Handlers in this wave's modules that another wave takes. */
  readonly drop?: readonly HandlerRule[];
}

// The writers a wave moves off their module's wave, each with the tables that set its wave (waves/README.md,
// "Read-only and writer ops that span waves"). A read in the same controller stays in its module's wave, so each
// pattern names the writing calls only.

/** Terms accept and decline (141, 142). The status read (140) stays in `legal-documents` (W2). */
const TERMS_WRITERS: HandlerRule = {
  controller: "LegalDocumentController",
  calls: /this\.service\.(acceptTerms|declineTerms)\(/,
  writes: ["users", "terms_acceptances", "terms_decisions"],
};
/** Search and boost rule writes (411–413, 420–422). The two list reads (410, 419) stay in `admin/search` (W2). */
const SEARCH_RULE_WRITERS: HandlerRule = {
  controller: "SearchController",
  calls: /this\.searchService\.(createRule|updateRule|deleteRule|createBoostRule|updateBoostRule|deleteBoostRule)\(/,
  writes: ["searchboostrules"],
};
/** The Involve postback (66) ingests conversions. The conversion report (74) is a read and stays in `involve` (W5). */
const INVOLVE_POSTBACK: HandlerRule = {
  controller: "InvolveController",
  calls: /this\.conversionIngestService\./,
  writes: ["conversions"],
};
/**
 * Referral writers (238–242, 245). The MyCashback linking routes (258–260) call MyCashbackClaimService, but
 * MyCashbackLinkingClosedGuard throws before their handler runs, so they write nothing and stay in `user`. The reads
 * 243, 244, 256 and 257 stay in `user` too.
 */
const USER_MONEY_WRITERS: HandlerRule = {
  controller: "UserController",
  calls:
    /this\.userService\.(recordReferralLinkOpen|recordReferralStep|recordReferralShare|fileReferralClaim|nameMyInviter|forgetReferralView)\(/,
  writes: [
    "referrallinkopens",
    "referralvisits",
    "referralfunneldays",
    "referralshares",
    "referralclaims",
    "referralcodeentries",
  ],
};
/** The `/tasks/*` conversion jobs (602–606, 608). */
const TASKS_MONEY: HandlerRule = {
  controller: "TasksController",
  calls:
    /this\.jobService\.|this\.withdrawService\.|this\.tasksService\.(awardApprovedConversionPoints|changeConversionPaid|updateStatusConversionIsPending)\(/,
  writes: ["conversions"],
};
/** The referral programme save (197). Its two reads (195, 196) stay in `point` (W6). */
const REFERRAL_PROGRAMME_SAVE: HandlerRule = {
  controller: "PointController",
  calls: /this\.referralProgramme\.save\(/,
  writes: ["referralprogrammes"],
};
/** The conversion cron (165). The leading newline and `return` skip the commented-out call in `addPoint` (164). */
const POINT_CONVERSIONS: HandlerRule = {
  controller: "PointController",
  calls: /\n\s+return this\.tasksService\.handleCron\(/,
  writes: ["conversions", "referralpayouts"],
};
/** The daily check-in claim (38) issues a withdraw-fee coupon inside its transaction. The status read (36) stays in W6. */
const DAILY_CHECKIN_CLAIM: HandlerRule = {
  controller: "DailyCheckinController",
  calls: /this\.dailyCheckin\.claim\(/,
  writes: ["daily_checkins", "withdraw_fee_coupons"],
};

/** Each wave's rule (docs/migration/waves/W<n>.md, "Derivation rule"). */
// Hand-kept: a handler that starts writing a later wave's table is not caught until one of these rules names the call
// (docs/migration/waves/README.md, "Known limits of the drift test").
const RULES: Readonly<Record<WaveId, WaveRule>> = {
  W1: { adopt: [{ controller: "AdminController", calls: /this\.adminBanners\.|this\.adminMerchandising\./ }] },
  W2: {
    adopt: [{ controller: "AdminController", calls: /this\.adminService\.streamStoredMedia\(/ }],
    drop: [TERMS_WRITERS, SEARCH_RULE_WRITERS],
  },
  W3: { controllers: ["DashboardController"] },
  W4: {
    adopt: [
      {
        controller: "AdminController",
        calls:
          /this\.(userAdminService|adminInviteService|closedBetaInviteService|adminSessions|adminRoles)\b|this\.adminService\.(update|remove|findAll|create|updateUser)\(/,
      },
      TERMS_WRITERS,
    ],
    drop: [USER_MONEY_WRITERS],
  },
  W5: {
    adopt: [
      {
        controller: "AdminController",
        calls:
          /this\.adminService\.(updateOffer|patchOfferCountryMembership|approveOffer|rejectOffer|getDeepLinkList|createCategory|updateCategory)\(/,
      },
      SEARCH_RULE_WRITERS,
    ],
    drop: [INVOLVE_POSTBACK],
  },
  W6: { drop: [TASKS_MONEY, REFERRAL_PROGRAMME_SAVE, POINT_CONVERSIONS, DAILY_CHECKIN_CLAIM] },
  W7: {
    controllers: ["FeatureStatusController", "UniversalSearchController", "UntaggedOrdersAdminController"],
    adopt: [
      {
        controller: "AdminController",
        calls:
          /this\.adminMyCashbackClaim\.|this\.adminService\.(getCreatedConversions|getWithdrawAll|getConversionAll|getConversionInWithdraw|getFeeRate|getReferralBonusPercent|updateFeeRate|updateRequestWithdraw|getMyCashBackUser|listMyCashbackUsers|updateConversionDataByConversionId|releaseQuarantinedConversion|claimAttachUnattributedConversion)\(|addConversionFrozen\(/,
      },
      INVOLVE_POSTBACK,
      USER_MONEY_WRITERS,
      TASKS_MONEY,
      REFERRAL_PROGRAMME_SAVE,
      POINT_CONVERSIONS,
      DAILY_CHECKIN_CLAIM,
    ],
  },
};

const modules: Readonly<Record<string, string>> = { ...domains.modules, ...PROPOSED_MODULES };
const byLength = Object.keys(modules).sort((a, b) => b.length - a.length);

/** The longest module prefix of a controller file: the generator's own rule (domains.json `_comment`). */
const moduleOf = (file: string): string | null => byLength.find((module) => file.startsWith(`${module}/`)) ?? null;

/** The wave of a controller's module, or null when it has none (the root `admin` entry places no route). */
function controllerWave(controller: string): WaveId | null {
  const module = moduleOf(files.get(controller) ?? "");
  if (module === null || module === "admin") return null;
  return (domains.schemas[modules[module]] as WaveId | undefined) ?? null;
}

/** A handler's source, from its method line to the next route decorator, inside its own class. */
function handlerBody(controller: string, handler: string): string {
  const file = files.get(controller);
  if (!file) return "";
  const text = readFileSync(join(repo, "apps/api/src", file), "utf8");
  const own = text.slice(Math.max(0, text.indexOf(`export class ${controller}`)));
  const start = own.search(new RegExp(`\\n  (?:async\\s+)?${handler}\\s*\\(`));
  if (start < 0) return "";
  const rest = own.slice(start + 1);
  const next = rest.search(/\n  @(Get|Post|Put|Patch|Delete|All)\(|\nexport class /);
  return next > 0 ? rest.slice(0, next) : rest;
}

const matches = (rule: HandlerRule) =>
  manifest.routes.filter((route) => route.controller === rule.controller && rule.calls.test(handlerBody(route.controller, route.handler)));

const bucketed = new Set(Object.values(committed.buckets).flatMap((ops) => Object.keys(ops)));

/**
 * A wave from the source of truth: the routes whose controller sits in a
 * module of one of the wave's schemas (the longest prefix decides; the root
 * `admin` entry places no route), plus its named controllers and adopted
 * handlers, minus its dropped handlers and every bucketed op.
 */
function deriveWave(id: WaveId): string[] {
  const rule = RULES[id];
  const schemas = new Set(
    Object.entries(domains.schemas)
      .filter(([, wave]) => wave === id)
      .map(([schema]) => schema),
  );
  const ops = new Set<string>();
  for (const route of manifest.routes) {
    const module = moduleOf(files.get(route.controller) ?? "");
    if (module !== null && module !== "admin" && schemas.has(modules[module])) ops.add(route.op);
    if (rule.controllers?.includes(route.controller)) ops.add(route.op);
  }
  for (const adopt of rule.adopt ?? []) for (const route of matches(adopt)) ops.add(route.op);
  for (const drop of rule.drop ?? []) for (const route of matches(drop)) ops.delete(route.op);
  for (const op of bucketed) ops.delete(op);
  return [...ops].sort();
}

/**
 * Reads that an earlier design moved, or would have moved, by the tables they read. The read rule keeps each in its
 * module's wave: a read changes no ownership, so it reads a later wave's tables through the mirror, behind the freshness
 * gate (docs/migration/waves/README.md, "Read-only and writer ops that span waves"; each wave's "Cross-wave reads").
 */
const MODULE_READS: Readonly<Record<string, WaveId>> = {
  "GET /legal-documents/terms/acceptance-status": "W2",
  "GET /admin/search/rules": "W2",
  "GET /admin/search/boost-rules": "W2",
  "GET /admin/credit-scores/{userId}": "W4",
  "GET /admin/gogopass/redemptions": "W4",
  "GET /admin/notifications": "W4",
  "GET /admin/notifications/unread-count": "W4",
  "GET /user/balance/me/mycashback": "W4",
  "GET /user/balance/me/mycashback/admin/{id}": "W4",
  "GET /user/referral-claim": "W4",
  "GET /user/referral-view": "W4",
  "GET /admin/missing-orders/stats": "W5",
  "GET /admin/missing-orders/{id}": "W5",
  "GET /offer/search/featured": "W5",
  "GET /offer/banner-home": "W5",
  "GET /offer/banner-all-brand-page": "W5",
  "GET /offer/banner-specific-page/{target}": "W5",
  "POST /involve/conversion-all": "W5",
  "GET /point/admin-referral-programme": "W6",
  "GET /point/referral-programme": "W6",
  "GET /point/catchup-purchase-ggq": "W6",
  "GET /rewards/daily-checkin": "W6",
};

/**
 * Writers of a money-group field (domains.json `splits`). They keep their module's wave and flip with the wave that owns the
 * field (docs/migration/waves/README.md, "Writers held to a later flip"): a field is a column, not a table, so the table rule
 * does not move them. `POST /offer` writes it on insert (offer/offer.service.ts:1640, :1738), and
 * `PATCH /point/admin-quest/{id}/tasks` writes it through the quest mirror (point/quest-admin.service.ts:760, :769).
 */
const HELD_FIELD_WRITERS: readonly { readonly op: string; readonly table: string; readonly field: string }[] = [
  { op: "POST /offer", table: "offers", field: "extra_point" },
  { op: "PATCH /point/admin-quest/{id}/tasks", table: "offers", field: "extra_point" },
];

/**
 * The reads that cross into a later wave's tables, with the tables they read (docs/migration/waves/W<n>.md, "Cross-wave
 * reads"). A read stays in its module's wave, so each table must sit in a later wave. These are the entries this placement
 * touched. The list's completeness is a static scan, not this test (docs/migration/waves/README.md, "Known limits").
 */
const CROSS_WAVE_READ_TABLES: Readonly<Record<string, readonly string[]>> = {
  // The FX rate cache is W7's. The Nest helper fills it on a cold live fetch; a Worker port reads it and never fills it.
  "POST /involve/conversion-all": ["conversions", "feerates", "fx_rate_snapshots"],
  "GET /point/quest-list/{startDate}/{endDate}": ["conversions", "fx_rate_snapshots"],
  "GET /point/catchup-purchase-ggq": ["conversions", "fx_rate_snapshots"],
  // The admin bell list and its unread count read the W5 offers, missing orders and affiliate reservations.
  "GET /admin/notifications": ["withdraws", "conversions", "offers", "missionorders", "affiliate_mint_reservations"],
  "GET /admin/notifications/unread-count": ["withdraws", "conversions", "offers", "missionorders", "affiliate_mint_reservations"],
  // The device writers resolve the subject against the W4 users row (notification/push-device.service.ts:63, :102, :264-270).
  "POST /notifications/devices": ["users"],
  "DELETE /notifications/devices": ["users"],
  "POST /notifications/devices/unregister": ["users"],
};

describe("waves", () => {
  it("parses the committed waves file: W1 is app_config, every op real, sorted, once", () => {
    expect(committed.waves.W1?.domain).toBe("app_config");
    expect(committed.waves.W1?.ops.length).toBeGreaterThanOrEqual(35);
  });

  it("matches W1 as the source decides it (edit waves.json by hand when this fails)", () => {
    expect(committed.waves.W1?.ops).toEqual(deriveW1());
  });

  it.each(WAVE_IDS)("matches %s as its rule derives it (edit waves.json by hand when this fails)", (id) => {
    expect(committed.waves[id]?.ops).toEqual(deriveWave(id));
  });

  it("places every route in exactly one wave or one bucket", () => {
    const placed = [
      ...Object.values(committed.waves).flatMap((wave) => wave?.ops ?? []),
      ...Object.values(committed.buckets).flatMap((ops) => Object.keys(ops)),
    ];
    expect(new Set(placed).size).toBe(placed.length);
    expect([...placed].sort()).toEqual(manifest.routes.map((route) => route.op).sort());
  });

  it("derives no op into two waves", () => {
    const owner = new Map<string, WaveId>();
    for (const id of WAVE_IDS) {
      for (const op of deriveWave(id)) {
        expect(owner.get(op), `${op} is derived into ${owner.get(op)} and ${id}`).toBeUndefined();
        owner.set(op, id);
      }
    }
  });

  it("gives each wave exactly the schemas domains.json assigns it", () => {
    for (const id of WAVE_IDS) {
      const schemas = Object.entries(domains.schemas)
        .filter(([, wave]) => wave === id)
        .map(([schema]) => schema)
        .sort();
      expect([...(committed.waves[id]?.domains ?? [])].sort(), id).toEqual(schemas);
    }
  });

  it("keeps every rule live: each adopt or drop matches a route, each named controller exists", () => {
    for (const [id, rule] of Object.entries(RULES)) {
      for (const handlerRule of [...(rule.adopt ?? []), ...(rule.drop ?? [])]) {
        expect(matches(handlerRule).length, `${id} ${handlerRule.controller} ${handlerRule.calls}`).toBeGreaterThan(0);
      }
      for (const controller of rule.controllers ?? []) {
        expect(files.has(controller), `${id} ${controller}`).toBe(true);
        expect(controllerWave(controller), `${id} ${controller} has a module wave: place it by its module`).toBeNull();
      }
    }
  });

  it("pins every table placement: a collection or split re-map is a wave change and moves this pin too", () => {
    expect(domains.collections).toEqual(PINNED_TABLES.collections);
    expect(domains.splits).toEqual(PINNED_TABLES.splits);
  });

  it("keeps proposed module mappings pending: a real directory, a known schema, not yet in domains.json", () => {
    for (const [module, schema] of Object.entries(PROPOSED_MODULES)) {
      expect(existsSync(join(repo, "apps/api/src", module)), module).toBe(true);
      expect(Object.keys(domains.schemas), module).toContain(schema);
      expect(domains.modules[module], `${module} is in domains.json now: delete it from PROPOSED_MODULES`).not.toBe(schema);
    }
  });

  it("names the wave that ports an op, the wave that flips it, and the bucket of an unported op", () => {
    expect(waveOf(committed, "GET /countries")).toBe("W1");
    expect(flipWaveOf(committed, "GET /countries")).toBe("W1");
    expect(waveOf(committed, "POST /withdraw")).toBe("W7");
    expect(waveOf(committed, "GET /point")).toBe("W6");
    expect(flipWaveOf(committed, "GET /point")).toBe("W7");
    expect(waveOf(committed, "GET /health")).toBeNull();
    expect(flipWaveOf(committed, "GET /health")).toBeNull();
    expect(bucketOf(committed, "GET /health")).toBe("stays-nest-until-P10");
    expect(bucketOf(committed, "POST /withdraw")).toBeNull();
  });

  it("keeps proposed collection re-maps pending: a DDL table, a known schema, not yet in the DDL", () => {
    for (const [table, schema] of Object.entries(PROPOSED_COLLECTIONS)) {
      expect(ddlSchemaOf.has(table), table).toBe(true);
      expect(Object.keys(domains.schemas), table).toContain(schema);
      expect(ddlSchemaOf.get(table), `${table} is in the DDL now: delete it from PROPOSED_COLLECTIONS`).not.toBe(schema);
    }
  });

  it("moves only writers off their module's wave, to the latest wave among the tables they write", () => {
    const latest = (tables: readonly string[]): number =>
      Math.max(...tables.map((table) => WAVE_IDS.indexOf(tableWave(table) ?? "W1")));
    for (const id of WAVE_IDS) {
      const moves = [
        ...(RULES[id].adopt ?? []).map((handlerRule) => ["adopt", handlerRule] as const),
        ...(RULES[id].drop ?? []).map((handlerRule) => ["drop", handlerRule] as const),
      ];
      for (const [kind, handlerRule] of moves) {
        const home = controllerWave(handlerRule.controller);
        if (home === null) continue; // no module wave: the handler rule is the only placement
        const label = `${id} ${kind} ${handlerRule.controller} ${handlerRule.calls}`;
        const writes = handlerRule.writes ?? [];
        expect(writes.length, `${label}: name the tables it writes`).toBeGreaterThan(0);
        for (const table of writes) expect(tableWave(table), `${label}: ${table} is not a DDL table`).toBeDefined();
        if (kind === "adopt") {
          expect(WAVE_IDS[latest(writes)], label).toBe(id);
        } else {
          expect(home, label).toBe(id);
          expect(latest(writes), label).toBeGreaterThan(WAVE_IDS.indexOf(id));
        }
      }
    }
  });

  it("keeps reads in their module's wave, even when they read a later wave's tables", () => {
    for (const [op, id] of Object.entries(MODULE_READS)) {
      const route = manifest.routes.find((candidate) => candidate.op === op);
      expect(route, op).toBeDefined();
      expect(controllerWave(route?.controller ?? ""), op).toBe(id);
      expect(waveOf(committed, op), op).toBe(id);
    }
  });

  it("reads each cross-wave table from a later wave, in the wave of the read's module", () => {
    for (const [op, tables] of Object.entries(CROSS_WAVE_READ_TABLES)) {
      const route = manifest.routes.find((candidate) => candidate.op === op);
      const home = controllerWave(route?.controller ?? "");
      expect(route, op).toBeDefined();
      expect(waveOf(committed, op), op).toBe(home);
      for (const table of tables) {
        const owner = tableWave(table);
        expect(owner, `${op} reads ${table}, which no DDL schema holds`).toBeDefined();
        expect(WAVE_IDS.indexOf(owner ?? "W1"), `${op} reads ${table}, which is not in a later wave`).toBeGreaterThan(
          WAVE_IDS.indexOf(home ?? "W1"),
        );
      }
    }
  });

  it("moves a module-routed op out of its module's wave only as a writer that a handler rule drops", () => {
    const dropped = new Set(
      Object.values(RULES).flatMap((rule) =>
        (rule.drop ?? []).flatMap((handlerRule) => matches(handlerRule).map((route) => route.op)),
      ),
    );
    for (const route of manifest.routes) {
      const home = controllerWave(route.controller);
      if (home === null || bucketOf(committed, route.op) !== null) continue;
      const id = waveOf(committed, route.op);
      if (id !== home) {
        expect(dropped.has(route.op), `${route.op} sits in ${id}, not in its module's ${home}, and no rule drops it as a writer`).toBe(true);
      }
    }
  });

  it("holds the writers of a money-group field to the wave that owns the field", () => {
    expect(fieldWave("offers", "extra_point")).toBe("W7");
    for (const { op, table, field } of HELD_FIELD_WRITERS) {
      const route = manifest.routes.find((candidate) => candidate.op === op);
      const home = controllerWave(route?.controller ?? "");
      expect(route, op).toBeDefined();
      expect(waveOf(committed, op), op).toBe(home);
      const owner = fieldWave(table, field);
      expect(owner, `${op} writes ${table}.${field}, which no split owns`).toBeDefined();
      expect(WAVE_IDS.indexOf(owner ?? "W1"), `${op} writes ${table}.${field}, a later wave's field`).toBeGreaterThan(
        WAVE_IDS.indexOf(home ?? "W1"),
      );
      // The held route flips with the wave that owns the field, not with its own wave (waves.json `flips_with`).
      expect(flipWaveOf(committed, op), `${op} flips with the wave that owns ${table}.${field}`).toBe(owner);
    }
  });

  it("routes a held op with the later wave its flips_with map names, and its wave's other ops with their own switch", () => {
    const [first, second] = [manifest.routes[0].op, manifest.routes[1].op].sort();
    const held = parseWaves(
      { schema: "gogocash.api-waves.v1", waves: { W5: { domain: "catalog", ops: [first, second], flips_with: { [first]: "W7" } } } },
      manifest,
    );
    expect(flipWaveOf(held, first)).toBe("W7");
    expect(flipWaveOf(held, second)).toBe("W5");
  });

  it("keeps the MyCashback linking routes in user: their closed guard throws before the handler runs", () => {
    for (const op of [
      "POST /user/mycashback/claim/email/request",
      "POST /user/mycashback/claim/email/verify",
      "POST /user/mycashback/claim/phone",
    ]) {
      const route = manifest.routes.find((candidate) => candidate.op === op);
      expect(route?.guards, op).toContain("MyCashbackLinkingClosedGuard");
      expect(waveOf(committed, op), op).toBe("W4");
    }
  });

  it("moves the writers of later waves' tables: money writers to W7, terms writers to W4", () => {
    for (const op of [
      "GET /involve/postback",
      "GET /point/save-points",
      "PATCH /point/admin-referral-programme",
      "GET /tasks/update-points/{id}",
      "POST /rewards/daily-checkin/claim",
      "POST /user/referral-claim",
      "DELETE /user/referral-view",
    ]) {
      expect(waveOf(committed, op), op).toBe("W7");
    }
    expect(waveOf(committed, "POST /legal-documents/terms/acceptances")).toBe("W4");
    expect(waveOf(committed, "POST /admin/search/rules")).toBe("W5");
    expect(waveOf(committed, "POST /admin/notifications/read")).toBe("W4");
  });

  it("refuses unknown ops, an op in two places, unsorted lists, unknown waves, buckets and keys", () => {
    const op = manifest.routes[0].op;
    const other = manifest.routes[1].op;
    const schema = "gogocash.api-waves.v1";
    const cases: unknown[] = [
      { schema: "v0", waves: {} },
      { schema, waves: { W1: { domain: "app_config", ops: ["GET /nope"] } } },
      { schema, waves: { W1: { domain: "a", ops: [op] }, W2: { domain: "b", ops: [op] } } },
      { schema, waves: { W1: { domain: "a", ops: [op, other].sort().reverse() } } },
      { schema, waves: { W9: { domain: "a", ops: [] } } },
      { schema, waves: { W1: { domain: "", ops: [] } } },
      { schema, waves: {}, extra: true },
      { schema, waves: { W1: { domain: "a", ops: [], subscopes: {} } } },
      { schema, waves: { W3: { domain: "a", domains: ["b", "a"], ops: [] } } },
      { schema, waves: { W3: { domain: "a", domains: ["a", "a"], ops: [] } } },
      { schema, waves: { W7: { domain: "a", ops: [], flips_with: "W6" } } },
      { schema, waves: { W6: { domain: "a", ops: [], flips_with: "W6" } } },
      { schema, waves: { W5: { domain: "a", ops: [op], flips_with: { [op]: "W5" } } } },
      { schema, waves: { W5: { domain: "a", ops: [op], flips_with: { [other]: "W7" } } } },
      { schema, waves: { W5: { domain: "a", ops: [op], flips_with: { [op]: "W9" } } } },
      { schema, waves: { W5: { domain: "a", ops: [op], flips_with: {} } } },
      { schema, waves: { W5: { domain: "a", ops: [op], flips_with: ["W7"] } } },
      { schema, waves: { W1: { domain: "a", ops: [op] } }, buckets: { retire: { [op]: "dead" } } },
      { schema, waves: {}, buckets: { later: { [op]: "dead" } } },
      { schema, waves: {}, buckets: { "stays-nest-until-W9": { [op]: "dead" } } },
      { schema, waves: {}, buckets: { retire: { [op]: " " } } },
      { schema, waves: {}, buckets: { retire: { [other]: "dead", [op]: "dead" } } },
      { schema, waves: {}, buckets: { retire: { "GET /nope": "dead" } } },
    ];
    for (const value of cases) expect(() => parseWaves(value, manifest), JSON.stringify(value)).toThrow(WavesError);
  });
});
