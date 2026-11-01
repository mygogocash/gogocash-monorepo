#!/usr/bin/env node
/**
 * Tear down processes *this verify run* started (run.json PIDs).
 * Never deletes .verify-evidence artifacts. Never kills Cloud env terminals.
 */
import fs from "node:fs";
import path from "node:path";
import { evidenceDir } from "./lib.mjs";

const dir = evidenceDir();
const runFile = path.join(dir, "run.json");

if (!fs.existsSync(runFile)) {
  console.log(`cleanup: no ${runFile} — nothing to stop (shared terminals left alone)`);
  process.exit(0);
}

let run;
try {
  run = JSON.parse(fs.readFileSync(runFile, "utf8"));
} catch (err) {
  console.error(`cleanup: invalid run.json: ${err.message}`);
  process.exit(1);
}

const pids = Array.isArray(run.pids) ? run.pids : [];
for (const pid of pids) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 1) continue;
  try {
    process.kill(n, "SIGTERM");
    console.log(`cleanup: SIGTERM ${n}`);
  } catch (err) {
    console.log(`cleanup: pid ${n} already gone (${err.code || err.message})`);
  }
}

console.log("cleanup: evidence retained under", dir);
process.exit(0);
