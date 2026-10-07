import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

import { usage } from "../src/cli.ts";
import {
  G4_BUCKET_ACCESS_ID_ENV,
  G4_BUCKET_ACCESS_KEY_ENV,
  G4_BUCKET_ACCOUNT_ENV,
  G4_BUCKET_NAME_ENV,
  G4_BUCKET_OBJECT_ENV,
  G4_DEPOT_TOKEN_ENV,
  G4_FORWARDED_ENV,
  G4_GITHUB_RUN_ID_ENV,
  G4_GITHUB_TOKEN_ENV,
  G4_SOURCE_ENV,
  createDrillEvidenceSource,
  parseG4SourceConfig,
} from "../src/g4-source.ts";
import { evaluateG4 } from "../src/g4.ts";
import type { G4Http, G4HttpRequest } from "../src/g4-http.ts";

const NOW = new Date("2026-10-02T12:00:00.000Z");
const ACCOUNT = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SILENT_HTTP: G4Http = async () => {
  throw new Error("http must not run for an unconfigured or invalid source");
};

test("unset, empty and unconfigured stay fail-closed; leftover tokens do not enable G4", async () => {
  for (const env of [{}, { [G4_SOURCE_ENV]: "" }, { [G4_SOURCE_ENV]: "unconfigured" }, { [G4_SOURCE_ENV]: " unconfigured " }]) {
    assert.equal(parseG4SourceConfig(env).kind, "unconfigured");
  }
  const leftover = parseG4SourceConfig({
    [G4_DEPOT_TOKEN_ENV]: "synthetic-depot-read",
    [G4_GITHUB_TOKEN_ENV]: "synthetic-github-read",
    [G4_GITHUB_RUN_ID_ENV]: "41234567890",
  });
  assert.equal(leftover.kind, "unconfigured");
  const source = createDrillEvidenceSource(leftover, SILENT_HTTP);
  const state = await evaluateG4(source, NOW);
  assert.equal(state.status, "UNREADABLE");
  assert.equal(state.status === "UNREADABLE" && state.code, "G4_EVIDENCE_SOURCE_NOT_CONFIGURED");
});

test("an unknown selector fails closed and never echoes the value", async () => {
  const config = parseG4SourceConfig({ [G4_SOURCE_ENV]: "yes" });
  assert.equal(config.kind, "invalid");
  assert.equal(config.kind === "invalid" && config.code, "G4_EVIDENCE_SOURCE_UNKNOWN");
  const state = await evaluateG4(createDrillEvidenceSource(config, SILENT_HTTP), NOW);
  assert.equal(state.status === "UNREADABLE" && state.code, "G4_EVIDENCE_SOURCE_UNKNOWN");
  assert.doesNotMatch(JSON.stringify(config), /yes/);
});

test("uppercase DEPOT is unknown, not depot", () => {
  assert.equal(parseG4SourceConfig({ [G4_SOURCE_ENV]: "DEPOT" }).kind, "invalid");
});

test("a selected source without its credentials fails closed", async () => {
  const cases: Array<[Record<string, string>, string]> = [
    [{ [G4_SOURCE_ENV]: "depot" }, "G4_DEPOT_NOT_CONFIGURED"],
    [{ [G4_SOURCE_ENV]: "github", [G4_GITHUB_TOKEN_ENV]: "synthetic-github-read" }, "G4_GITHUB_NOT_CONFIGURED"],
    [{ [G4_SOURCE_ENV]: "github", [G4_GITHUB_RUN_ID_ENV]: "41234567890" }, "G4_GITHUB_NOT_CONFIGURED"],
    [{ [G4_SOURCE_ENV]: "github", [G4_GITHUB_TOKEN_ENV]: "synthetic-github-read", [G4_GITHUB_RUN_ID_ENV]: "trx035r7f7" }, "G4_GITHUB_RUN_ID_MALFORMED"],
    [{ [G4_SOURCE_ENV]: "bucket" }, "G4_BUCKET_NOT_CONFIGURED"],
    [
      {
        [G4_SOURCE_ENV]: "bucket",
        [G4_BUCKET_ACCOUNT_ENV]: "not-hex",
        [G4_BUCKET_NAME_ENV]: "gogocash-mongo-backups",
        [G4_BUCKET_ACCESS_ID_ENV]: "synthetic-access-id",
        [G4_BUCKET_ACCESS_KEY_ENV]: "synthetic-access-key",
      },
      "G4_BUCKET_NOT_CONFIGURED",
    ],
  ];
  for (const [env, code] of cases) {
    const config = parseG4SourceConfig(env);
    assert.equal(config.kind === "invalid" && config.code, code, JSON.stringify(env));
    const state = await evaluateG4(createDrillEvidenceSource(config, SILENT_HTTP), NOW);
    assert.equal(state.status === "UNREADABLE" && state.code, code, code);
  }
});

test("each selector parses a complete config and does not put credentials in the kind", () => {
  assert.deepEqual(parseG4SourceConfig({ [G4_SOURCE_ENV]: "depot", [G4_DEPOT_TOKEN_ENV]: "synthetic-depot-read" }), {
    kind: "depot",
    token: "synthetic-depot-read",
  });
  assert.deepEqual(
    parseG4SourceConfig({
      [G4_SOURCE_ENV]: "github",
      [G4_GITHUB_TOKEN_ENV]: "synthetic-github-read",
      [G4_GITHUB_RUN_ID_ENV]: "41234567890",
    }),
    { kind: "github", token: "synthetic-github-read", runId: "41234567890" },
  );
  const bucket = parseG4SourceConfig({
    [G4_SOURCE_ENV]: "bucket",
    [G4_BUCKET_ACCOUNT_ENV]: ACCOUNT,
    [G4_BUCKET_NAME_ENV]: "gogocash-mongo-backups",
    [G4_BUCKET_ACCESS_ID_ENV]: "synthetic-access-id",
    [G4_BUCKET_ACCESS_KEY_ENV]: "synthetic-access-key",
  });
  assert.equal(bucket.kind, "bucket");
  assert.equal(bucket.kind === "bucket" && bucket.object, "g4/mongo-restore-drill.json");
});

test("an invalid bucket object key fails closed", () => {
  const config = parseG4SourceConfig({
    [G4_SOURCE_ENV]: "bucket",
    [G4_BUCKET_ACCOUNT_ENV]: ACCOUNT,
    [G4_BUCKET_NAME_ENV]: "gogocash-mongo-backups",
    [G4_BUCKET_OBJECT_ENV]: "../secret",
    [G4_BUCKET_ACCESS_ID_ENV]: "synthetic-access-id",
    [G4_BUCKET_ACCESS_KEY_ENV]: "synthetic-access-key",
  });
  assert.equal(config.kind === "invalid" && config.code, "G4_BUCKET_NOT_CONFIGURED");
});

test("the binary selects the adapter from OPS_RUN_G4_SOURCE only; no CLI flag", () => {
  const bin = readFileSync(new URL("../bin/ops-run.ts", import.meta.url), "utf8");
  assert.match(bin, /g4: createDrillEvidenceSource\(/);
  assert.match(bin, /parseG4SourceConfig\(process\.env\)/);
  assert.doesNotMatch(bin, /--g4\b/);
  assert.doesNotMatch(bin, /newestScheduledPass/, "bin must not define a source of its own");
  assert.equal([...bin.matchAll(/process\.argv/g)].length, 1);
  assert.match(bin, /main\(process\.argv\.slice\(2\), \{/);
  assert.deepEqual([...new Set([...bin.matchAll(/process\.env\.([A-Za-z0-9_]+)/g)].map((match) => match[1]))], ["NODE_OPTIONS"]);
  assert.doesNotMatch(bin, /process\.env\[/);
});

test("src still never reads process.env; G4 config is injected", () => {
  const src = new URL("../src/", import.meta.url);
  for (const entry of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!entry.endsWith(".ts")) continue;
    assert.doesNotMatch(readFileSync(new URL(entry, src), "utf8"), /process\.env/, `src/${entry} must not read process.env`);
  }
});

test("the image wrapper names every G4 forwarded variable", () => {
  const wrapper = readFileSync(new URL("../docker/ops-run", import.meta.url), "utf8");
  for (const name of G4_FORWARDED_ENV) assert.ok(wrapper.includes(name), name);
});

test("createDrillEvidenceSource does not call HTTP for unconfigured or invalid", async () => {
  const requests: G4HttpRequest[] = [];
  const http: G4Http = async (request) => {
    requests.push(request);
    return { status: 200, body: "{}" };
  };
  await evaluateG4(createDrillEvidenceSource({ kind: "unconfigured" }, http), NOW);
  await evaluateG4(createDrillEvidenceSource({ kind: "invalid", code: "G4_EVIDENCE_SOURCE_UNKNOWN" }, http), NOW);
  assert.deepEqual(requests, []);
});

test("usage, the README and the D4-P runbook name the one-line selector", () => {
  assert.match(usage(["images-on"]), /OPS_RUN_G4_SOURCE/);
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const runbook = readFileSync(new URL("../../../docs/migration/d4p-run-runbook.md", import.meta.url), "utf8");
  for (const line of ["OPS_RUN_G4_SOURCE=depot", "OPS_RUN_G4_SOURCE=github", "OPS_RUN_G4_SOURCE=bucket"]) {
    assert.ok(readme.includes(line), `README must document ${line}`);
    assert.ok(runbook.includes(line), `d4p-run-runbook must document ${line}`);
  }
  assert.match(readme, /G4_EVIDENCE_SOURCE_NOT_CONFIGURED/);
  assert.match(runbook, /G4_EVIDENCE_SOURCE_NOT_CONFIGURED/);
});
