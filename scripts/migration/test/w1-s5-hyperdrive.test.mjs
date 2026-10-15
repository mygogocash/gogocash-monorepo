// W1 S5 kit: the Hyperdrive specs and the offline verifier (design H1-H10).
// The verifier reads a `wrangler hyperdrive get` output that a test supplies.
// It opens no connection and calls no Cloudflare API.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { HYPERDRIVE_SPECS, verifyHyperdriveConfig } from "../w1-s5/hyperdrive.mjs";
import { main } from "../w1-s5-preview.mjs";
import { fingerprintOf } from "../w1-s5/credential.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..", "..");
const TARGET = "9449821c14a17f7a";
const PREVIEW_BRANCH = "k660wozwfvzq";
const ID = "0123456789abcdef0123456789abcdef";
const SENTINEL = ["sentinel", "fixture", "pw"].join("-");

const specOf = (name) => HYPERDRIVE_SPECS.find((spec) => spec.name === name);
const CUSTOMER = specOf("gogocash-customer-api-preview");
const ADMIN = specOf("gogocash-admin-api-preview");

/** A healthy config for `spec`, with `origin` and the other fields patched by `patch`. */
function config(spec, patch = {}) {
  const base = {
    id: ID,
    name: spec.name,
    origin: { database: "postgres", host: "aws-ap-southeast-1-2.pg.psdb.cloud", port: 5432, scheme: "postgresql", user: `${spec.role}.${PREVIEW_BRANCH}` },
    caching: { disabled: true },
    mtls: { sslmode: "verify-full" },
  };
  return {
    ...base,
    ...patch,
    origin: { ...base.origin, ...(patch.origin ?? {}) },
  };
}

/** The wrangler banner line, then the JSON, as `wrangler hyperdrive get` prints them. */
const banner = (json) => `⛅️ wrangler 4.146.0\n-------------------\n${JSON.stringify(json, null, 2)}\n`;

function harness(overrides = {}) {
  const out = [];
  const err = [];
  return {
    io: { out: (line) => out.push(line), err: (line) => err.push(line), env: {}, ...overrides },
    stdout: () => out.join("\n"),
    stderr: () => err.join("\n"),
  };
}

test("H1: a PASS behind a wrangler banner prints the id and the binding fragment for that Worker", async () => {
  const h = harness({ stdin: () => banner(config(ADMIN)) });
  assert.equal(await main(["hyperdrive-verify", "--worker", ADMIN.name, "--expect-target", TARGET], h.io, {}), 0);
  assert.match(
    h.stdout(),
    new RegExp(`hyperdrive ${ADMIN.name} id=${ID} role=admin_rw port=5432 caching=disabled sslmode=verify-full target=${TARGET} PASS`),
  );
  assert.match(h.stdout(), /"hyperdrive": \[\{"binding":"HYPERDRIVE","id":"0123456789abcdef0123456789abcdef"\}\]/);
});

test("H2: caching that is absent, not disabled, or carries a max_age each fail", () => {
  const absent = verifyHyperdriveConfig(banner({ ...config(CUSTOMER), caching: undefined }), CUSTOMER, TARGET);
  assert.ok(absent.findings.includes("caching is absent"));
  const enabled = verifyHyperdriveConfig(banner(config(CUSTOMER, { caching: { disabled: false } })), CUSTOMER, TARGET);
  assert.ok(enabled.findings.includes("caching is not disabled"));
  const aged = verifyHyperdriveConfig(banner(config(CUSTOMER, { caching: { disabled: true, max_age: 60 } })), CUSTOMER, TARGET);
  assert.ok(aged.findings.includes("caching has a max_age or stale_while_revalidate"));
  assert.equal(absent.ok, false);
  assert.equal(enabled.ok, false);
  assert.equal(aged.ok, false);
});

test("H3: a user other than the Worker's role fails; postgres carries the integration-config hint", () => {
  const wrong = verifyHyperdriveConfig(banner(config(ADMIN, { origin: { user: "customer_rw" } })), ADMIN, TARGET);
  assert.ok(wrong.findings.includes("user is not admin_rw"));
  const suffixed = verifyHyperdriveConfig(banner(config(ADMIN, { origin: { user: "admin_rw.x" } })), ADMIN, TARGET);
  assert.ok(suffixed.findings.includes("user is not admin_rw"));
  const integration = verifyHyperdriveConfig(banner(config(ADMIN, { origin: { user: "postgres" } })), ADMIN, TARGET);
  assert.ok(
    integration.findings.some((finding) => /integration-created config; never bind it \(runbook §6\)/.test(finding)),
  );
  assert.equal(wrong.ok, false);
});

test("H4: port 6432, a .hyperdrive.local host, and a host containing pooler each fail", () => {
  const port = verifyHyperdriveConfig(banner(config(CUSTOMER, { origin: { port: 6432 } })), CUSTOMER, TARGET);
  assert.ok(port.findings.includes("port is not 5432"));
  const local = verifyHyperdriveConfig(banner(config(CUSTOMER, { origin: { host: "abc.hyperdrive.local" } })), CUSTOMER, TARGET);
  assert.ok(local.findings.includes("origin host is a pooler endpoint"));
  const pooled = verifyHyperdriveConfig(banner(config(CUSTOMER, { origin: { host: "pooler.example.test" } })), CUSTOMER, TARGET);
  assert.ok(pooled.findings.includes("origin host is a pooler endpoint"));
});

test("H5: an absent or weaker sslmode fails", () => {
  const absent = verifyHyperdriveConfig(banner(config(CUSTOMER, { mtls: undefined })), CUSTOMER, TARGET);
  assert.ok(absent.findings.includes("mtls.sslmode is not verify-full"));
  const weak = verifyHyperdriveConfig(banner(config(CUSTOMER, { mtls: { sslmode: "require" } })), CUSTOMER, TARGET);
  assert.ok(weak.findings.includes("mtls.sslmode is not verify-full"));
});

test("H6: an unknown Worker, a production name, a missing target, and another database's origin", async () => {
  assert.equal(await main(["hyperdrive-verify", "--worker", "gogocash-other-preview", "--expect-target", TARGET], harness({ stdin: () => banner(config(ADMIN)) }).io, {}), 2);
  assert.equal(await main(["hyperdrive-verify", "--worker", "gogocash-admin-api-prod", "--expect-target", TARGET], harness({ stdin: () => banner(config(ADMIN)) }).io, {}), 2);
  assert.equal(await main(["hyperdrive-verify", "--worker", ADMIN.name], harness({ stdin: () => banner(config(ADMIN)) }).io, {}), 2);
  const other = harness({ stdin: () => banner(config(ADMIN, { origin: { database: "gogocash-other" } })) });
  assert.equal(await main(["hyperdrive-verify", "--worker", ADMIN.name, "--expect-target", TARGET], other.io, {}), 1);
  assert.match(other.stdout() + other.stderr(), /origin is not the S5 target/);
});

test("H7: a password field fails, and the value is never printed", async () => {
  const exposed = config(ADMIN, { origin: { password: SENTINEL } });
  const result = verifyHyperdriveConfig(banner(exposed), ADMIN, TARGET);
  assert.ok(result.findings.includes("a credential field is present; treat it as exposed"));
  const h = harness({ stdin: () => banner(exposed) });
  assert.equal(await main(["hyperdrive-verify", "--worker", ADMIN.name, "--expect-target", TARGET], h.io, {}), 1);
  assert.ok(!h.stdout().includes(SENTINEL) && !h.stderr().includes(SENTINEL));
});

test("H8: input that holds no JSON exits 2", async () => {
  const h = harness({ stdin: () => "wrangler: not logged in\n" });
  assert.equal(await main(["hyperdrive-verify", "--worker", ADMIN.name, "--expect-target", TARGET], h.io, {}), 2);
});

test("H9: the spec table names both preview Workers with caching disabled, the HYPERDRIVE binding, and no credential field", () => {
  assert.equal(HYPERDRIVE_SPECS.length, 2);
  const registry = JSON.parse(readFileSync(join(ROOT, "infra", "cloudflare", "workers.json"), "utf8")).workers;
  const previewApi = registry
    .filter((worker) => worker.lane === "preview" && /^gogocash-(admin|customer)-api-preview$/.test(worker.name))
    .map((worker) => worker.name)
    .sort();
  assert.deepEqual(HYPERDRIVE_SPECS.map((spec) => spec.name).sort(), previewApi);
  for (const spec of HYPERDRIVE_SPECS) {
    assert.equal(spec.caching, "disabled");
    assert.equal(spec.binding, "HYPERDRIVE");
    assert.equal(spec.port, 5432);
    assert.equal(spec.sslmode, "verify-full");
    for (const key of ["password", "access_client_secret", "client_secret"]) {
      assert.equal(Object.hasOwn(spec, key), false, key);
    }
  }
});

test("H10: normalisation crosses the credential and Hyperdrive inputs: an upper-case host matches the lower-case target", () => {
  const result = verifyHyperdriveConfig(banner(config(CUSTOMER, { origin: { host: "AWS-AP-SOUTHEAST-1-2.PG.PSDB.CLOUD" } })), CUSTOMER, TARGET);
  assert.equal(result.ok, true, JSON.stringify(result.findings));
  assert.deepEqual(result.findings, []);
});

const planetScaleConfig = (spec, user = `${spec.role}.${PREVIEW_BRANCH}`) => config(spec, {
  origin: { host: "aws-ap-southeast-1-2.pg.psdb.cloud", database: "postgres", user },
});

test("H11: PlanetScale accepts the exact role and independently pinned branch for the physical database", async () => {
  for (const spec of [CUSTOMER, ADMIN]) {
    const direct = verifyHyperdriveConfig(banner(planetScaleConfig(spec)), spec, TARGET);
    assert.equal(direct.ok, true, JSON.stringify(direct.findings));
    const h = harness({ stdin: () => banner(planetScaleConfig(spec)) });
    assert.equal(await main([
      "hyperdrive-verify", "--worker", spec.name, "--expect-target", TARGET,
    ], h.io, {}), 0, h.stderr());
    assert.match(h.stdout(), /PASS/);
  }
});

test("H12: the same physical host/database cannot authorize another branch or another role", () => {
  for (const user of ["admin_rw.otherbranch", "customer_rw.k660wozwfvzq", "admin_rw", "postgres.k660wozwfvzq"]) {
    const result = verifyHyperdriveConfig(banner(planetScaleConfig(ADMIN, user)), ADMIN, TARGET);
    assert.equal(result.ok, false, user);
  }
});

test("H13: a caller-supplied fingerprint cannot override the trusted preview origin", () => {
  for (const origin of [
    { host: "other.example.test", database: "postgres", port: 5432, user: `admin_rw.${PREVIEW_BRANCH}` },
    { host: "aws-ap-southeast-1-2.pg.psdb.cloud", database: "another_db", port: 5432, user: `admin_rw.${PREVIEW_BRANCH}` },
  ]) {
    const result = verifyHyperdriveConfig(banner(config(ADMIN, { origin })), ADMIN, fingerprintOf(origin));
    assert.equal(result.ok, false);
    assert.ok(result.findings.includes("origin is not the approved preview origin"));
  }
});
