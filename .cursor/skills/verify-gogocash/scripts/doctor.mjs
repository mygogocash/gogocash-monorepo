#!/usr/bin/env node
/**
 * Read-only preflight for verify-gogocash.
 * Exit 0 = worth driving. Non-zero = fix Launch first.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  ADMIN_URL,
  API_URL,
  REPO_ROOT,
  evidenceDir,
  fetchOk,
  writeVerdict,
} from "./lib.mjs";

const started = new Date().toISOString();
const dir = evidenceDir();
const logLines = [];
let failed = false;

function log(line) {
  logLines.push(line);
  console.log(line);
}

function fail(line) {
  failed = true;
  log(`FAIL: ${line}`);
}

log(`verify-gogocash doctor @ ${started}`);
log(`API_URL=${API_URL}`);
log(`ADMIN_URL=${ADMIN_URL}`);

const agentDoctor = path.join(REPO_ROOT, "scripts/agent-doctor.mjs");
if (fs.existsSync(agentDoctor)) {
  const r = spawnSync(process.execPath, [agentDoctor], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  log(`agent-doctor exit=${r.status ?? "null"}`);
  if (r.stdout) log(r.stdout.trimEnd());
  if (r.stderr) log(r.stderr.trimEnd());
  if (r.status !== 0) fail("scripts/agent-doctor.mjs reported problems");
} else {
  log("SKIP: scripts/agent-doctor.mjs not present (throughput item 1)");
}

const health = await fetchOk(`${API_URL}/health`);
log(`GET ${API_URL}/health → ${health.status} ${health.text.slice(0, 200)}`);
if (!health.ok) fail("API /health not ok");

const ready = await fetchOk(`${API_URL}/health/ready`);
log(`GET ${API_URL}/health/ready → ${ready.status} ${ready.text.slice(0, 200)}`);
if (!ready.ok) {
  log("WARN: /health/ready not ok — UI smoke may still work; mutations risky");
}

const signin = await fetchOk(`${ADMIN_URL}/signin`);
log(`GET ${ADMIN_URL}/signin → ${signin.status}`);
if (!signin.ok) fail("Admin /signin not reachable");

const logPath = path.join(dir, "logs", "doctor.txt");
fs.writeFileSync(logPath, `${logLines.join("\n")}\n`, "utf8");

writeVerdict(
  dir,
  [
    `# Verdict: ${failed ? "FAIL" : "PASS"}`,
    `- Phase: doctor`,
    `- Started: ${started}`,
    `- Finished: ${new Date().toISOString()}`,
    `- Doctor: ${failed ? "FAIL" : "PASS"}`,
    `- Artifacts: logs/doctor.txt`,
    `- Notes: preflight only; run drive-admin-signin.mjs next`,
  ].join("\n"),
);

process.exit(failed ? 1 : 0);
