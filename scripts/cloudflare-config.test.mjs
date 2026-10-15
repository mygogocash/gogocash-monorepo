import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  HYPERDRIVE_SQL_ROOTS_PATH,
  REGISTRY_PATH,
  REPO_ROOT,
  TRACKED_CONFIG_PATTERN,
  WRANGLER_PIN_PATH,
  checkWorkerConfig,
  hyperdriveRootProblems,
  parseWranglerJsonc,
  readWranglerPin,
  serviceBindingProblems,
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
// The telemetry policy the synthetic Workers here declare: logs and traces off,
// no logpush, no tail consumers. secretUrls marks a Worker that sees URL secrets.
const OFF = {
  secretUrls: true,
  observability: { enabled: false },
  logpush: false,
  tailConsumers: [],
};
const BASE_WORKER = {
  name: "gogocash-test-preview",
  config: "apps/x/wrangler.jsonc",
  lane: "preview",
  secrets: [],
  uploadVars: [],
  routes: [],
  telemetry: OFF,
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
    ["telemetry is missing", oneWorker({}, { omit: ["telemetry"] }), ["workers[0] is missing telemetry"]],
    [
      "traces on for a Worker that sees secret URLs",
      oneWorker({ telemetry: { ...OFF, observability: { enabled: false, traces: { enabled: true } } } }),
      ["workers[0].telemetry: traces must be off on a Worker that sees secret URLs"],
    ],
    [
      "logs on with no explicit traces off",
      oneWorker({ telemetry: { ...OFF, observability: { enabled: true, logs: { invocation_logs: false } } } }),
      ["workers[0].telemetry: traces must be off on a Worker that sees secret URLs"],
    ],
    [
      "invocation logs on with traces off",
      oneWorker({ telemetry: { ...OFF, observability: { enabled: true, traces: { enabled: false } } } }),
      ["workers[0].telemetry: invocation logs must be off on a Worker that sees secret URLs"],
    ],
    [
      "a trace destination outside Cloudflare",
      oneWorker({
        telemetry: { ...OFF, observability: { enabled: false, traces: { enabled: false, destinations: ["posthog"] } } },
      }),
      ["workers[0].telemetry: logs and traces stay in Cloudflare (destinations must be empty)"],
    ],
    [
      "an unknown observability key",
      oneWorker({ telemetry: { ...OFF, observability: { enabled: false, export: true } } }),
      ["workers[0].telemetry.observability has unknown key export"],
    ],
    [
      "a non-boolean observability.enabled",
      oneWorker({ telemetry: { ...OFF, observability: { enabled: "no" } } }),
      ["workers[0].telemetry.observability.enabled must be a boolean"],
    ],
    [
      "a tail consumer that is the Worker itself",
      oneWorker({ telemetry: { ...OFF, tailConsumers: ["gogocash-test-preview"] } }),
      ["workers[0].telemetry.tailConsumers must be sorted, unique Worker names other than its own"],
    ],
    [
      "a tail consumer that is not registered",
      oneWorker({ telemetry: { ...OFF, tailConsumers: ["gogocash-unregistered-preview"] } }),
      ["workers[0].telemetry.tailConsumers names gogocash-unregistered-preview, which is not a registered Worker"],
    ],
    [
      "a Worker that does not see secret URLs may trace inside Cloudflare",
      oneWorker({
        telemetry: {
          ...OFF,
          secretUrls: false,
          observability: { enabled: true, traces: { enabled: true }, logs: { invocation_logs: true } },
        },
      }),
      [],
    ],
    ["an ingress Worker with telemetry off", oneWorker({ name: "gogocash-ingress-preview", config: "apps/ingress/wrangler.preview.jsonc" }), []],
    [
      "an ingress Worker with Workers Logs on",
      oneWorker({
        name: "gogocash-ingress-preview",
        config: "apps/ingress/wrangler.preview.jsonc",
        telemetry: { ...OFF, observability: { enabled: true, logs: { invocation_logs: false }, traces: { enabled: false } } },
      }),
      ["workers[0].telemetry: gogocash-ingress keeps logs and traces off (approved program §3)"],
    ],
    [
      "a log destination outside Cloudflare (H1 covers logs as well as traces)",
      oneWorker({
        telemetry: { ...OFF, observability: { enabled: false, logs: { destinations: ["posthog"] }, traces: { enabled: false } } },
      }),
      ["workers[0].telemetry: logs and traces stay in Cloudflare (destinations must be empty)"],
    ],
    [
      "invocation logs on through logs.enabled, with traces off (H3's nested clause)",
      oneWorker({ telemetry: { ...OFF, observability: { enabled: false, logs: { enabled: true }, traces: { enabled: false } } } }),
      ["workers[0].telemetry: invocation logs must be off on a Worker that sees secret URLs"],
    ],
    [
      "observability with no explicit enabled",
      oneWorker({ telemetry: { ...OFF, observability: { logs: { invocation_logs: false } } } }),
      ["workers[0].telemetry.observability.enabled must be a boolean"],
    ],
    [
      "a head sampling rate above 1",
      oneWorker({ telemetry: { ...OFF, observability: { enabled: false, head_sampling_rate: 2 } } }),
      ["workers[0].telemetry.observability.head_sampling_rate must be a number from 0 to 1"],
    ],
    [
      "a trace destination that is not a list of names",
      oneWorker({
        telemetry: { ...OFF, observability: { enabled: false, traces: { enabled: false, destinations: "posthog" } } },
      }),
      ["workers[0].telemetry.observability.traces.destinations must be a list of names"],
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

test("configs > a Worker that binds Hyperdrive has its main inside the SQL lint roots (program §4, A1.9)", () => {
  const roots = readJson(HYPERDRIVE_SQL_ROOTS_PATH).roots;
  const bound = { main: "./src/worker.ts", hyperdrive: [{ binding: "DB", id: "x" }] };
  assert.deepEqual(hyperdriveRootProblems(bound, "apps/jobs/wrangler.preview.jsonc", roots), [
    "apps/jobs/wrangler.preview.jsonc binds Hyperdrive, but its main apps/jobs/src/worker.ts is outside the SQL lint roots in packages/workers-kernel/test/hyperdrive-sql-roots.json",
  ]);
  assert.deepEqual(hyperdriveRootProblems(bound, "apps/customer-api/wrangler.preview.jsonc", roots), []);
  for (const worker of readRegistry().workers) {
    const config = parseWranglerJsonc(readFileSync(join(REPO_ROOT, worker.config), "utf8"));
    assert.deepEqual(hyperdriveRootProblems(config, worker.config, roots), [], worker.config);
  }
});

test("service bindings > every registered config's services pass the binding rule (owner routing, GR3)", () => {
  const registry = readRegistry();
  let bound = 0;
  for (const worker of registry.workers) {
    const config = parseWranglerJsonc(readFileSync(join(REPO_ROOT, worker.config), "utf8"));
    if (config.services !== undefined) bound += 1;
    assert.deepEqual(serviceBindingProblems(config, worker, registry), [], worker.config);
  }
  assert.ok(bound >= 2, "the admin and admin-mcp configs bind the gateway, so the rule runs on real bindings");
});

test("service bindings > the rule refuses each unregistered, misdirected or malformed binding (owner routing, GR3)", () => {
  const registry = {
    schema: 1,
    workers: [
      { ...BASE_WORKER, name: "gogocash-x-preview", lane: "preview", config: "apps/x/wrangler.jsonc" },
      { ...BASE_WORKER, name: "gogocash-y-preview", lane: "preview", config: "apps/y/wrangler.jsonc" },
      { ...BASE_WORKER, name: "gogocash-z-staging", lane: "staging", config: "apps/z/wrangler.jsonc" },
    ],
  };
  const entry = registry.workers[0];
  const bind = (...services) => ({ services });
  assert.deepEqual(serviceBindingProblems(bind({ binding: "PEER", service: "gogocash-y-preview" }), entry, registry), []);
  assert.deepEqual(
    serviceBindingProblems(bind({ binding: "PEER", service: "gogocash-y-preview", entrypoint: "AdminUpstream" }), entry, registry),
    [],
  );
  const refused = [
    [bind({ binding: "PEER", service: "gogocash-nope-preview" }), "an unregistered Worker"],
    [bind({ binding: "PEER", service: "gogocash-z-staging" }), "a Worker on another lane"],
    [bind({ binding: "PEER", service: "gogocash-x-preview" }), "the Worker itself"],
    [bind({ binding: "PEER", service: "gogocash-y-preview" }, { binding: "PEER", service: "gogocash-y-preview" }), "a duplicate binding name"],
    [bind({ binding: "peer", service: "gogocash-y-preview" }), "a binding name that is not SCREAMING_SNAKE"],
    [bind("gogocash-y-preview"), "an entry that is a string"],
    [bind({ binding: "PEER", service: "gogocash-y-preview", extra: true }), "an unknown key"],
    [{ services: "gogocash-y-preview" }, "services that is not an array"],
    [bind({ binding: "PEER", service: "gogocash-y-preview", entrypoint: "adminUpstream" }), "an entrypoint that is not PascalCase"],
    [bind({ binding: "PEER", service: "gogocash-y-preview", entrypoint: "Admin Upstream" }), "an entrypoint with a space"],
  ];
  for (const [config, why] of refused) {
    assert.equal(serviceBindingProblems(config, entry, registry).length, 1, why);
  }
});

test("service bindings > the owner Workers are bound only by their lane's gateway, and AdminUpstream only by the lane's admin Worker (owner routing, design §2.5)", () => {
  const registry = readRegistry();
  const boundBy = (caller, ...services) => {
    const entry = registry.workers.find((worker) => worker.name === caller);
    const config = parseWranglerJsonc(readFileSync(join(REPO_ROOT, entry.config), "utf8"));
    return serviceBindingProblems({ ...config, services }, entry, registry);
  };
  // The gateway binds each owner on its reviewed entrypoint, and the admin Worker binds the gateway's AdminUpstream.
  assert.deepEqual(
    boundBy(
      "gogocash-gateway-preview",
      { binding: "CUSTOMER_API", service: "gogocash-customer-api-preview" },
      { binding: "ADMIN_API", service: "gogocash-admin-api-preview", entrypoint: "AdminUpstream" },
    ),
    [],
  );
  assert.deepEqual(boundBy("gogocash-admin-preview", { binding: "ADMIN_API_UPSTREAM", service: "gogocash-gateway-preview", entrypoint: "AdminUpstream" }), []);
  // admin-mcp calls the gateway's default fetch (G10), which has no caller rule.
  assert.deepEqual(boundBy("gogocash-admin-mcp", { binding: "API_GATEWAY", service: "gogocash-gateway-preview" }), []);
  assert.deepEqual(
    boundBy("gogocash-app-web-preview", { binding: "DIRECT_CUSTOMER_API", service: "gogocash-customer-api-preview" }),
    ["services[0]: DIRECT_CUSTOMER_API binds gogocash-customer-api-preview, which only gogocash-gateway-preview may bind"],
  );
  const refused = [
    ["gogocash-admin-mcp", { binding: "DIRECT_ADMIN_API", service: "gogocash-admin-api-preview", entrypoint: "AdminUpstream" }, "admin-mcp binds admin-api's AdminUpstream"],
    ["gogocash-admin-preview", { binding: "DIRECT_CUSTOMER_API", service: "gogocash-customer-api-preview" }, "the admin Worker binds customer-api"],
    ["gogocash-app-web-preview", { binding: "DIRECT_ADMIN_API", service: "gogocash-admin-api-preview", entrypoint: "AdminUpstream" }, "app-web binds admin-api's AdminUpstream"],
    ["gogocash-admin-mcp", { binding: "DIRECT_GATEWAY_ADMIN", service: "gogocash-gateway-preview", entrypoint: "AdminUpstream" }, "admin-mcp binds the gateway's AdminUpstream"],
    ["gogocash-gateway-preview", { binding: "ADMIN_API", service: "gogocash-admin-api-preview" }, "the gateway binds admin-api's default entrypoint"],
    ["gogocash-gateway-preview", { binding: "CUSTOMER_API", service: "gogocash-customer-api-preview", entrypoint: "AdminUpstream" }, "the gateway binds customer-api through AdminUpstream"],
  ];
  for (const [caller, binding, why] of refused) {
    assert.equal(boundBy(caller, binding).length, 1, why);
  }
});

test("checks > each rule fires on its own", () => {
  const base = {
    name: "gogocash-rule-test",
    workers_dev: false,
    preview_urls: false,
    vars: { A: "1" },
    observability: { enabled: false },
    logpush: false,
    tail_consumers: [],
    streaming_tail_consumers: [],
  };
  const entry = {
    name: "gogocash-rule-test",
    config: "apps/x/wrangler.jsonc",
    lane: "preview",
    secrets: ["B"],
    uploadVars: [],
    routes: [],
    telemetry: OFF,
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
  // Telemetry (P1 item 7): every setting is declared and equals the registry.
  assert.deepEqual(check({}, ["observability"]), ["observability must be set explicitly"]);
  assert.deepEqual(check({ observability: { enabled: true } }), [
    "observability must equal the registry's telemetry.observability",
  ]);
  assert.deepEqual(check({ observability: { enabled: false, traces: { enabled: true } } }), [
    "observability must equal the registry's telemetry.observability",
  ]);
  assert.deepEqual(check({}, ["logpush"]), ["logpush must be set explicitly"]);
  assert.deepEqual(check({ logpush: true }), ["logpush must equal the registry's telemetry.logpush"]);
  assert.deepEqual(check({}, ["tail_consumers"]), ["tail_consumers must be set explicitly"]);
  assert.deepEqual(check({ tail_consumers: [{ service: "gogocash-tail-preview" }] }), [
    "tail_consumers must equal the registry's telemetry.tailConsumers",
  ]);
  const tailEntry = { ...entry, telemetry: { ...OFF, tailConsumers: ["gogocash-tail-preview"] } };
  assert.deepEqual(
    checkWorkerConfig({ ...base, tail_consumers: [{ service: "gogocash-tail-preview" }] }, tailEntry),
    [],
  );
  assert.deepEqual(
    checkWorkerConfig(
      { ...base, tail_consumers: [{ service: "gogocash-tail-preview", environment: "staging" }] },
      tailEntry,
    ),
    ["tail_consumers must equal the registry's telemetry.tailConsumers"],
  );
  assert.deepEqual(check({}, ["streaming_tail_consumers"]), [
    "streaming_tail_consumers must be set explicitly",
  ]);
  assert.deepEqual(check({ streaming_tail_consumers: [{ service: "x" }] }), [
    "streaming_tail_consumers are not allowed",
  ]);
  assert.deepEqual(check({ logfwdr: { bindings: [{ name: "L", destination: "d" }] } }), [
    "logfwdr bindings are not allowed",
  ]);
  assert.deepEqual(check({ logfwdr: { bindings: [] } }), []);
  assert.deepEqual(check({ previews: {} }), ["previews (Worker Previews) are not allowed"]);
  assert.deepEqual(check({ unsafe: { metadata: { observability: { enabled: true } } } }), [
    "unsafe.metadata is not allowed",
  ]);
  assert.deepEqual(check({ unsafe: { bindings: [] } }), []);
  assert.deepEqual(checkWorkerConfig(base, { ...entry, telemetry: undefined }), [
    "the registry entry has no telemetry policy",
  ]);
});

test("checks > an approved §10 configuration passes when the registry declares it", () => {
  const PLANNED = {
    enabled: true,
    head_sampling_rate: 1,
    logs: { invocation_logs: false },
    traces: { enabled: false },
  };
  const registry = {
    schema: 1,
    workers: [
      {
        ...BASE_WORKER,
        telemetry: {
          ...OFF,
          observability: PLANNED,
          logpush: true,
          tailConsumers: ["gogocash-tail-preview"],
        },
      },
      { ...BASE_WORKER, name: "gogocash-tail-preview", config: "apps/tail/wrangler.jsonc" },
    ],
  };
  assert.deepEqual(validateWorkerRegistry(registry), []);
  const entry = registry.workers[0];
  assert.deepEqual(
    checkWorkerConfig(
      {
        name: entry.name,
        workers_dev: false,
        preview_urls: false,
        observability: PLANNED,
        logpush: true,
        tail_consumers: [{ service: "gogocash-tail-preview" }],
        streaming_tail_consumers: [],
      },
      entry,
    ),
    [],
  );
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
      telemetry: OFF,
      knownGood: [],
    }),
    [
      "workers_dev must be false",
      "preview_urls must be false",
      "named environments (env) are not allowed",
      "no route may be declared",
      "101 names; the limit is 100 per Worker",
      "observability must equal the registry's telemetry.observability",
      "logpush must equal the registry's telemetry.logpush",
      "tail_consumers must equal the registry's telemetry.tailConsumers",
      "streaming_tail_consumers are not allowed",
      "logfwdr bindings are not allowed",
      "previews (Worker Previews) are not allowed",
      "unsafe.metadata is not allowed",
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
