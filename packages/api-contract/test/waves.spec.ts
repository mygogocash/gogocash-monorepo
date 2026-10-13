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
  // W4: GoGoPass admin reads, today caught by the root admin entry.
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

interface HandlerRule {
  readonly controller: string;
  /** Tested against each handler body of the controller; a match adopts or drops that route. */
  readonly calls: RegExp;
}

interface WaveRule {
  /** Whole controllers added by name: read-only views that span waves. */
  readonly controllers?: readonly string[];
  /** Handlers in other modules that this wave takes, by the service calls in their bodies. */
  readonly adopt?: readonly HandlerRule[];
  /** Handlers in this wave's modules that another wave takes. */
  readonly drop?: readonly HandlerRule[];
}

const TERMS = /this\.service\.(acceptanceStatus|acceptTerms|declineTerms)\(/;
const SEARCH_RULES =
  /this\.searchService\.(getRules|createRule|updateRule|deleteRule|getBoostRules|createBoostRule|updateBoostRule|deleteBoostRule)\(/;
const FEATURED_TERMS = /this\.offerService\.getFeaturedSearchTerms\(/;
const INVOLVE_MONEY = /this\.conversionIngestService\.|this\.involveReporting\.getConversationAllPage\(/;
const USER_MONEY =
  /this\.myCashbackClaimService\.|this\.userService\.(recordReferralLinkOpen|recordReferralStep|recordReferralShare|fileReferralClaim|nameMyInviter|listReferralReports|summariseReferralView|forgetReferralView|getBalanceMyCashback)\(/;
const TASKS_MONEY = /this\.jobService\.|this\.withdrawService\.|this\.tasksService\.(changeConversionPaid|updateStatusConversionIsPending)\(/;
const REFERRAL_PROGRAMME = /this\.referralProgramme\./;

/** Each wave's rule (docs/migration/waves/W<n>.md, "Derivation rule"). */
const RULES: Readonly<Record<WaveId, WaveRule>> = {
  W1: { adopt: [{ controller: "AdminController", calls: /this\.adminBanners\.|this\.adminMerchandising\./ }] },
  W2: {
    adopt: [
      { controller: "AdminController", calls: /this\.adminService\.streamStoredMedia\(/ },
      { controller: "OfferController", calls: FEATURED_TERMS },
    ],
    drop: [
      { controller: "LegalDocumentController", calls: TERMS },
      { controller: "SearchController", calls: SEARCH_RULES },
    ],
  },
  W3: { controllers: ["DashboardController"] },
  W4: {
    adopt: [
      {
        controller: "AdminController",
        calls:
          /this\.(userAdminService|adminInviteService|closedBetaInviteService|adminSessions|adminRoles)\b|this\.adminService\.(update|remove|findAll|create|updateUser)\(/,
      },
      { controller: "LegalDocumentController", calls: TERMS },
    ],
    drop: [{ controller: "UserController", calls: USER_MONEY }],
  },
  W5: {
    adopt: [
      {
        controller: "AdminController",
        calls:
          /this\.adminService\.(updateOffer|patchOfferCountryMembership|approveOffer|rejectOffer|getDeepLinkList|createCategory|updateCategory)\(/,
      },
      { controller: "SearchController", calls: SEARCH_RULES },
    ],
    drop: [
      { controller: "InvolveController", calls: INVOLVE_MONEY },
      { controller: "OfferController", calls: FEATURED_TERMS },
    ],
  },
  W6: {
    drop: [
      { controller: "TasksController", calls: TASKS_MONEY },
      { controller: "PointController", calls: REFERRAL_PROGRAMME },
    ],
  },
  W7: {
    controllers: ["FeatureStatusController", "UniversalSearchController", "UntaggedOrdersAdminController"],
    adopt: [
      {
        controller: "AdminController",
        calls:
          /this\.adminMyCashbackClaim\.|this\.adminService\.(getCreatedConversions|getWithdrawAll|getConversionAll|getConversionInWithdraw|getFeeRate|getReferralBonusPercent|updateFeeRate|updateRequestWithdraw|getMyCashBackUser|listMyCashbackUsers|updateConversionDataByConversionId|releaseQuarantinedConversion|claimAttachUnattributedConversion)\(|addConversionFrozen\(/,
      },
      { controller: "InvolveController", calls: INVOLVE_MONEY },
      { controller: "UserController", calls: USER_MONEY },
      { controller: "TasksController", calls: TASKS_MONEY },
      { controller: "PointController", calls: REFERRAL_PROGRAMME },
    ],
  },
};

const modules: Readonly<Record<string, string>> = { ...domains.modules, ...PROPOSED_MODULES };
const byLength = Object.keys(modules).sort((a, b) => b.length - a.length);

/** The longest module prefix of a controller file: the generator's own rule (domains.json `_comment`). */
const moduleOf = (file: string): string | null => byLength.find((module) => file.startsWith(`${module}/`)) ?? null;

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

describe("waves", () => {
  it("parses the committed waves file: W1 is app_config, every op real, sorted, once", () => {
    expect(committed.waves.W1?.domain).toBe("app_config");
    expect(committed.waves.W1?.ops.length).toBeGreaterThanOrEqual(35);
  });

  it("matches W1 as the source decides it (regenerate waves.json when this fails)", () => {
    expect(committed.waves.W1?.ops).toEqual(deriveW1());
  });

  it.each(WAVE_IDS)("matches %s as its rule derives it (regenerate waves.json when this fails)", (id) => {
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
      for (const controller of rule.controllers ?? []) expect(files.has(controller), `${id} ${controller}`).toBe(true);
    }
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
