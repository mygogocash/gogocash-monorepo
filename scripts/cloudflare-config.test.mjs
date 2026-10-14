import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  REGISTRY_PATH,
  REPO_ROOT,
  TRACKED_CONFIG_PATTERN,
  WRANGLER_PIN_PATH,
  checkWorkerConfig,
  parseWranglerJsonc,
  readWranglerPin,
  validateWorkerRegistry,
} from "./cloudflare-workers.mjs";

function readJson(path) {
  return JSON.parse(readFileSync(join(REPO_ROOT, path), "utf8"));
}

function readRegistry() {
  return readJson(REGISTRY_PATH);
}

test("pin > infra/cloudflare/package.json is a pin record that installs nothing", () => {
  const pin = readJson(WRANGLER_PIN_PATH);
  assert.deepEqual(Object.keys(pin).sort(), [
    "description",
    "devDependencies",
    "name",
    "private",
  ]);
  assert.equal(pin.private, true);
  assert.deepEqual(Object.keys(pin.devDependencies), ["wrangler"]);
  assert.match(pin.devDependencies.wrangler, /^\d+\.\d+\.\d+$/);
});

test("pin > equals apps/admin's devDependency, the lockfile's installed wrangler and the root override key", () => {
  const pin = readWranglerPin();
  const adminPin = readJson("apps/admin/package.json").devDependencies?.wrangler;
  assert.ok(
    adminPin,
    "apps/admin must keep wrangler as a devDependency: the delivery tooling runs the binary that it installs",
  );
  assert.equal(pin, adminPin);
  assert.equal(
    readJson("package-lock.json").packages["node_modules/wrangler"].version,
    pin,
  );
  const wranglerOverrides = Object.keys(
    readJson("package.json").overrides ?? {},
  ).filter((key) => key.startsWith("wrangler@"));
  assert.ok(wranglerOverrides.length > 0, "the root overrides must pin wrangler");
  for (const key of wranglerOverrides) {
    assert.equal(key, `wrangler@${pin}`);
  }
});

test("parser > strips full-line comments and trailing commas, keeps // inside strings, fails closed on other comments", () => {
  assert.deepEqual(
    parseWranglerJsonc('// c\n{"a": "https://x.example.test/p",}'),
    { a: "https://x.example.test/p" },
  );
  assert.throws(() => parseWranglerJsonc('{"a": 1 /* b */}'));
  assert.throws(() => parseWranglerJsonc('{"a": 1, // c\n"b": 2}'));
});

test("registry > infra/cloudflare/workers.json is valid", () => {
  assert.deepEqual(validateWorkerRegistry(readRegistry()), []);
});

const GOOD_ID = "11111111-1111-4111-8111-111111111111";
const KNOWN_GOOD = {
  versionId: GOOD_ID,
  sha: "a".repeat(40),
  recordedBy: "founder",
  recordedOn: "2026-10-14",
  evidence: "docs/migration/ledger/entries/2026-10-14-example.md",
};
const BASE_WORKER = {
  name: "gogocash-test-preview",
  config: "apps/x/wrangler.jsonc",
  lane: "preview",
  secrets: [],
  uploadVars: [],
  routes: [],
  knownGood: [],
};

function oneWorker(fields = {}, { omit = [] } = {}) {
  const worker = { ...BASE_WORKER, ...fields };
  for (const key of omit) delete worker[key];
  return { schema: 1, workers: [worker] };
}

test("registry > the validator refuses malformed registries", () => {
  const rows = [
    ["an extra top-level key", { ...oneWorker(), extra: 1 }, ["unknown top-level key extra"]],
    ["schema 2", { ...oneWorker(), schema: 2 }, ["schema must be 1"]],
    ["an empty workers list", { schema: 1, workers: [] }, ["workers must be a non-empty array"]],
    [
      "the same worker twice",
      { schema: 1, workers: [BASE_WORKER, BASE_WORKER] },
      ["duplicate Worker name gogocash-test-preview", "duplicate config apps/x/wrangler.jsonc"],
    ],
    ["a name with uppercase", oneWorker({ name: "Gogocash" }), ["workers[0].name is not a Worker name"]],
    [
      "a config that is not a wrangler*.jsonc path",
      oneWorker({ config: "apps/x/config.jsonc" }),
      ["workers[0].config must be a wrangler*.jsonc path"],
    ],
    ["a production lane", oneWorker({ lane: "production" }), ["workers[0].lane must be preview"]],
    [
      "a production Worker registered as preview",
      oneWorker({
        name: "gogocash-gateway",
        config: "infra/cloudflare/gateway/wrangler.production.jsonc",
      }),
      ["workers[0].name must end in -preview"],
    ],
    [
      "a preview marker that is not a suffix",
      oneWorker({ name: "gogocash-preview-gateway" }),
      ["workers[0].name must end in -preview"],
    ],
    [
      "a lowercase secret name",
      oneWorker({ secrets: ["b"] }),
      ["workers[0].secrets must be sorted, unique UPPER_SNAKE names"],
    ],
    [
      "unsorted secrets",
      oneWorker({ secrets: ["B", "A"] }),
      ["workers[0].secrets must be sorted, unique UPPER_SNAKE names"],
    ],
    ["an unknown worker key", oneWorker({ notes: "x" }), ["workers[0] has unknown key notes"]],
    [
      "a missing knownGood",
      oneWorker({}, { omit: ["knownGood"] }),
      ["workers[0] is missing knownGood"],
    ],
    [
      "an uppercase versionId",
      oneWorker({ knownGood: [{ ...KNOWN_GOOD, versionId: GOOD_ID.replaceAll("1", "A") }] }),
      ["workers[0].knownGood[0].versionId must be a lowercase UUID"],
    ],
    [
      "a 39-character sha",
      oneWorker({ knownGood: [{ ...KNOWN_GOOD, sha: "a".repeat(39) }] }),
      ["workers[0].knownGood[0].sha must be a 40-hex lowercase SHA"],
    ],
    [
      "an impossible recordedOn",
      oneWorker({ knownGood: [{ ...KNOWN_GOOD, recordedOn: "2026-13-01" }] }),
      ["workers[0].knownGood[0].recordedOn must be a YYYY-MM-DD date"],
    ],
    [
      "evidence outside the ledger",
      oneWorker({ knownGood: [{ ...KNOWN_GOOD, evidence: "notes.md" }] }),
      ["workers[0].knownGood[0].evidence must be a docs/migration/ledger/entries/*.md path"],
    ],
    [
      "one versionId in two workers",
      {
        schema: 1,
        workers: [
          { ...BASE_WORKER, knownGood: [KNOWN_GOOD] },
          {
            ...BASE_WORKER,
            name: "gogocash-other-preview",
            config: "apps/y/wrangler.jsonc",
            knownGood: [KNOWN_GOOD],
          },
        ],
      },
      [`duplicate known-good version ${GOOD_ID}`],
    ],
  ];
  for (const [label, registry, problems] of rows) {
    assert.deepEqual(validateWorkerRegistry(registry), problems, label);
  }
});

test("registry > admin-mcp is the one preview Worker allowed without a -preview name", () => {
  assert.deepEqual(
    validateWorkerRegistry(
      oneWorker({ name: "gogocash-admin-mcp", config: "packages/admin-mcp/wrangler.jsonc" }),
    ),
    [],
  );
});

test("registry > every tracked Wrangler config is registered and is JSONC", () => {
  const tracked = execFileSync(
    "git",
    ["ls-files", "--", "*wrangler*.json", "*wrangler*.jsonc", "*wrangler*.toml"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  )
    .split("\n")
    .filter((path) => TRACKED_CONFIG_PATTERN.test(path))
    .sort();
  for (const path of tracked) {
    assert.ok(path.endsWith(".jsonc"), `${path} must be JSONC`);
  }
  assert.deepEqual(
    tracked,
    readRegistry()
      .workers.map((worker) => worker.config)
      .sort(),
  );
});

test("registry > known-good evidence files exist", () => {
  for (const worker of readRegistry().workers) {
    for (const known of worker.knownGood) {
      assert.ok(existsSync(join(REPO_ROOT, known.evidence)), known.evidence);
    }
  }
});

test("registry > secrets equal cloudflare-apply-secrets.sh for every target it manages", () => {
  const script = readFileSync(
    join(REPO_ROOT, "scripts/cloudflare-apply-secrets.sh"),
    "utf8",
  );
  const targets = [
    ...script.matchAll(
      /^  ([a-z][a-z-]*)\)\n    CONFIG="([^"\n]+)"\n    ALLOWED_KEYS=\(([A-Z0-9_ ]*)\)$/gm,
    ),
  ];
  assert.ok(targets.length >= 3, "expected the managed apply-secrets targets");
  for (const [, , config, keys] of targets) {
    const worker = readRegistry().workers.find((entry) => entry.config === config);
    assert.ok(worker, `${config} must be registered`);
    assert.deepEqual(
      worker.secrets,
      keys.split(" ").filter(Boolean).sort(),
      config,
    );
  }
});

test("configs > every registered Worker passes every check", () => {
  for (const worker of readRegistry().workers) {
    const config = parseWranglerJsonc(
      readFileSync(join(REPO_ROOT, worker.config), "utf8"),
    );
    assert.deepEqual(checkWorkerConfig(config, worker), [], worker.config);
  }
});

test("checks > each rule fires on its own", () => {
  const base = {
    name: "gogocash-rule-test",
    workers_dev: false,
    preview_urls: false,
    vars: { A: "1" },
  };
  const entry = {
    name: "gogocash-rule-test",
    config: "apps/x/wrangler.jsonc",
    lane: "preview",
    secrets: ["B"],
    uploadVars: [],
    routes: [],
    knownGood: [],
  };
  const check = (patch, remove = []) => {
    const config = { ...base, ...patch };
    for (const key of remove) delete config[key];
    return checkWorkerConfig(config, entry);
  };
  const names = (count) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`V${String(i).padStart(3, "0")}`, "x"]),
    );

  assert.deepEqual(check({}), []);
  assert.deepEqual(check({ name: "other" }), [
    "name is other, but the registry says gogocash-rule-test",
  ]);
  assert.deepEqual(check({ workers_dev: true }), ["workers_dev must be false"]);
  assert.deepEqual(check({}, ["workers_dev"]), ["workers_dev must be false"]);
  assert.deepEqual(check({ preview_urls: true }), ["preview_urls must be false"]);
  assert.deepEqual(check({}, ["preview_urls"]), ["preview_urls must be false"]);
  assert.deepEqual(check({ env: {} }), ["named environments (env) are not allowed"]);
  assert.deepEqual(check({ route: "x.example.test/*" }), [
    "route (singular) is not allowed",
  ]);
  assert.deepEqual(
    check({ routes: [{ pattern: "x.example.test", custom_domain: true }] }),
    ["no route may be declared"],
  );
  assert.deepEqual(
    checkWorkerConfig(
      { ...base, routes: [{ custom_domain: true, pattern: "a.example.test" }] },
      { ...entry, routes: [{ pattern: "a.example.test", custom_domain: true }] },
    ),
    [],
  );
  assert.deepEqual(
    checkWorkerConfig(
      { ...base, routes: [{ custom_domain: true, pattern: "b.example.test" }] },
      { ...entry, routes: [{ pattern: "a.example.test", custom_domain: true }] },
    ),
    ["routes must equal the registry allowance"],
  );
  assert.deepEqual(check({ vars: { A: "1", B: "2" } }), [
    "B is declared more than once",
  ]);
  assert.deepEqual(checkWorkerConfig({ ...base, vars: names(99) }, entry), []);
  assert.deepEqual(checkWorkerConfig({ ...base, vars: names(100) }, entry), [
    "101 names; the limit is 100 per Worker",
  ]);
  // uploadVars count toward the same name limit and the same duplicate rule.
  const withUploads = { ...entry, uploadVars: ["C"] };
  assert.deepEqual(checkWorkerConfig({ ...base, vars: names(98) }, withUploads), []);
  assert.deepEqual(checkWorkerConfig({ ...base, vars: names(99) }, withUploads), [
    "101 names; the limit is 100 per Worker",
  ]);
  assert.deepEqual(checkWorkerConfig(base, { ...entry, uploadVars: ["A"] }), [
    "A is declared more than once",
  ]);
});

test("negative fixture > fails every check (approved program P1 exit)", () => {
  const path = "scripts/fixtures/cloudflare-config/negative-worker.jsonc";
  const fixture = parseWranglerJsonc(readFileSync(join(REPO_ROOT, path), "utf8"));
  assert.equal(Object.keys(fixture.vars).length, 100);
  assert.deepEqual(
    checkWorkerConfig(fixture, {
      name: "gogocash-negative-fixture",
      config: path,
      lane: "preview",
      secrets: ["FIXTURE_SECRET"],
      uploadVars: [],
      routes: [],
      knownGood: [],
    }),
    [
      "workers_dev must be false",
      "preview_urls must be false",
      "named environments (env) are not allowed",
      "no route may be declared",
      "101 names; the limit is 100 per Worker",
    ],
  );
});

// The guard for direct deploys and unpinned wrangler (migration P1). A direct
// deploy moves traffic or secrets without a tagged upload, and an unpinned
// wrangler@<spec> runs whatever version the registry serves that day.
const DIRECT_DEPLOY =
  /\bwrangler(?:@[^\s"'`;&|)]+)?(?:\s+--?[A-Za-z][\w-]*(?:=\S+|\s+(?!-)[^\s"'`;&|)]+)?)*\s+(?:deploy|rollback|(?:versions|triggers|pages)\s+deploy|secret\s+(?:put|bulk|delete))(?=$|[\s"'`;&|)])|\bopennextjs-cloudflare\s+deploy(?=$|[\s"'`;&|)])/;
const WRANGLER_SPEC = /\bwrangler@([^\s"'`;&|)]+)/g;

function scriptProblems(command, pin) {
  const problems = [];
  if (DIRECT_DEPLOY.test(command)) problems.push(`direct deploy: ${command}`);
  for (const [, spec] of command.matchAll(WRANGLER_SPEC)) {
    if (spec !== pin) problems.push(`unpinned wrangler@${spec}: ${command}`);
  }
  return problems;
}

test("scripts > the guard flags direct deploys and unpinned wrangler", () => {
  const pin = "4.146.0";
  const flagged = [
    "npx wrangler@4 deploy --config x",
    "wrangler versions deploy x@100%",
    "wrangler rollback",
    "wrangler triggers deploy --config x",
    "wrangler secret put KEY",
    "wrangler secret bulk s.json",
    "wrangler secret delete KEY",
    "wrangler pages deploy dist",
    "wrangler --config x deploy",
    "wrangler -c x deploy",
    "node_modules/.bin/wrangler deploy",
    "opennextjs-cloudflare deploy",
    "npx wrangler@4 dev",
  ];
  const allowed = [
    "wrangler versions upload --tag x",
    "wrangler versions secret put KEY --config x",
    "wrangler deployments status --name x",
    "wrangler --config deploy.json versions upload",
    "npx wrangler@4.146.0 dev --config wrangler.jsonc",
    "opennextjs-cloudflare build --config wrangler.preview.jsonc",
  ];
  for (const command of flagged) {
    assert.notDeepEqual(scriptProblems(command, pin), [], command);
  }
  for (const command of allowed) {
    assert.deepEqual(scriptProblems(command, pin), [], command);
  }
});

test("scripts > no workspace manifest deploys a Worker directly or runs an unpinned wrangler", () => {
  const pin = readWranglerPin();
  const workspaces = execFileSync(
    "git",
    ["ls-files", "--", "apps/*/package.json", "packages/*/package.json"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  )
    .split("\n")
    .filter((path) => /^(apps|packages)\/[^/]+\/package\.json$/.test(path));
  const problems = [];
  for (const path of ["package.json", WRANGLER_PIN_PATH, ...workspaces]) {
    for (const [name, command] of Object.entries(readJson(path).scripts ?? {})) {
      for (const problem of scriptProblems(command, pin)) {
        problems.push(`${path} ${name}: ${problem}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});
