#!/usr/bin/env node
// W1 S5 preview kit (design 2.2): the founder's and the agents' entry point for
// the preview data plane. A default run prints a plan. It makes no connection,
// reads no Keychain item and starts no child process.
//
//   node scripts/migration/w1-s5-preview.mjs [plan] [--draft definers] [--expect-target <fp>]
//
// Every refusal is checked before anything else and exits 2. Output lines have
// the form `w1-s5: <key>: <value>`. Nothing echoes an argument except a flag
// that matches ^--[a-z-]+$.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PlanError, SUBCOMMANDS, buildPlan, readRepoFile, renderPlan } from "./w1-s5/plan.mjs";
import { SqlTextError } from "./w1-s5/sqltext.mjs";
import { CredentialError, parseConnectionString, readCredential } from "./w1-s5/credential.mjs";
import * as defaultRunners from "./w1-s5/runners.mjs";
import { runDb } from "./w1-s5/db.mjs";
import { readFileSync } from "node:fs";

const HEX16 = /^[0-9a-f]{16}$/;
const PRODUCTION = /prod/i;
const USERINFO = /^[^=\s]+:[^@\s]*@/;
const SAFE_FLAG = /^--[a-z-]+$/;

/** Flags each subcommand accepts. Value flags take the next argument. */
const FLAGS = Object.freeze({
  plan: { value: ["--draft", "--expect-target"], bool: [] },
  fingerprint: { value: [], bool: ["--conn-stdin"] },
  db: {
    value: ["--expect-target", "--confirm-plan-digest", "--draft"],
    bool: ["--preflight", "--apply", "--conn-stdin"],
  },
  "roles-diff": { value: ["--expect-target", "--providers", "--out"], bool: ["--conn-stdin"] },
  "hyperdrive-verify": { value: ["--worker", "--expect-target"], bool: [] },
  rotate: { value: ["--railway-auth"], bool: ["--dry-run", "--apply"] },
});

export class Refusal extends Error {
  constructor(message) {
    super(message);
    this.name = "Refusal";
  }
}

function unknownFlag(token) {
  return SAFE_FLAG.test(token) ? `unknown flag ${token}` : "an unknown flag";
}

/** Parses argv after the refusals that need no parse. Throws Refusal on any violation. */
export function parseArgv(argv, env = {}) {
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw new Refusal("NODE_TLS_REJECT_UNAUTHORIZED=0 is refused");
  for (const token of argv) {
    if (PRODUCTION.test(token)) throw new Refusal("production names are refused");
    if (token.includes("://") || USERINFO.test(token)) {
      throw new Refusal("connection strings are never read from argv");
    }
  }
  let subcommand = "plan";
  let rest = argv;
  if (argv.length > 0 && !argv[0].startsWith("--")) {
    subcommand = argv[0];
    rest = argv.slice(1);
    if (!SUBCOMMANDS.includes(subcommand)) throw new Refusal("unknown subcommand");
  }
  const spec = FLAGS[subcommand];
  const values = new Map();
  const bools = new Set();
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (!token.startsWith("--")) throw new Refusal("unexpected argument");
    if (values.has(token) || bools.has(token)) throw new Refusal(`repeated flag ${SAFE_FLAG.test(token) ? token : ""}`.trim());
    if (spec.value.includes(token)) {
      const next = rest[index + 1];
      if (next === undefined || next.startsWith("--")) throw new Refusal(`${token} needs a value`);
      values.set(token, next);
      index += 1;
    } else if (spec.bool.includes(token)) {
      bools.add(token);
    } else {
      throw new Refusal(unknownFlag(token));
    }
  }
  for (const flag of ["--expect-target", "--confirm-plan-digest"]) {
    if (values.has(flag) && !HEX16.test(values.get(flag))) {
      throw new Refusal(`${flag} must be 16 lowercase hex characters`);
    }
  }
  if (values.has("--draft") && values.get("--draft") !== "definers") {
    throw new Refusal(values.get("--draft") === "full" ? "--draft full is pending F-S5-2 (slice s5-9)" : "--draft must be definers");
  }
  if (bools.has("--apply") && bools.has("--dry-run")) throw new Refusal("--apply and --dry-run cannot both be passed");
  if (values.has("--railway-auth") && !["login", "keychain"].includes(values.get("--railway-auth"))) {
    throw new Refusal("--railway-auth must be login or keychain");
  }
  if (subcommand === "db") {
    if (bools.has("--preflight") === bools.has("--apply")) {
      throw new Refusal("db needs exactly one of --preflight or --apply");
    }
    if (!values.has("--expect-target")) throw new Refusal("--expect-target is required");
    if (bools.has("--apply") && !values.has("--confirm-plan-digest")) {
      throw new Refusal("--confirm-plan-digest is required with --apply");
    }
  }
  if ((subcommand === "roles-diff" || subcommand === "hyperdrive-verify") && !values.has("--expect-target")) {
    throw new Refusal("--expect-target is required");
  }
  if (subcommand === "rotate" && bools.has("--apply") && !values.has("--railway-auth")) {
    throw new Refusal("rotate --apply needs --railway-auth login or keychain");
  }
  return { subcommand, values, bools };
}

function runPlan(parsed, io) {
  let plan;
  try {
    plan = buildPlan({
      draft: "definers",
      expectTarget: parsed.values.get("--expect-target") ?? null,
      readFile: io.readFile ?? readRepoFile,
    });
  } catch (error) {
    if (error instanceof PlanError || error instanceof SqlTextError) {
      io.err(`w1-s5: plan refused (${error.code})`);
      return 2;
    }
    throw error;
  }
  for (const line of renderPlan(plan)) io.out(line);
  return 0;
}

/** A credential refusal exits 2; a missing precondition (the Keychain item) exits 4. Never prints input. */
function reportCredentialError(error, io) {
  if (error.exitCode === 4) {
    io.err(`w1-s5: precondition: ${error.detail}`);
    return 4;
  }
  const detail = [error.detail, error.hint].filter((part) => part !== "").join(": ");
  io.err(`w1-s5: refused: ${error.code}${detail === "" ? "" : `: ${detail}`}`);
  return 2;
}

function runFingerprint(parsed, io, runners) {
  let credential;
  try {
    const text = readCredential({ connStdin: parsed.bools.has("--conn-stdin"), io, runners });
    credential = parseConnectionString(text);
  } catch (error) {
    if (error instanceof CredentialError) return reportCredentialError(error, io);
    throw error;
  }
  io.out(`w1-s5: target_fingerprint: ${credential.fingerprint}`);
  io.out(`w1-s5: user: ${credential.user}`);
  io.out(`w1-s5: port: ${credential.port}`);
  io.out(`w1-s5: database: ${credential.database}`);
  return 0;
}

const safeCode = (error) =>
  typeof error?.code === "string" && /^[A-Z0-9_]{1,40}$/.test(error.code) ? error.code : "unknown";

/**
 * `db`: the target and the plan digest are checked before any connection. The
 * session is always ended, on success, refusal and failure alike.
 */
async function runDbCommand(parsed, io, runners) {
  const apply = parsed.bools.has("--apply");
  const expectTarget = parsed.values.get("--expect-target");
  let plan;
  try {
    plan = buildPlan({ draft: "definers", expectTarget, readFile: io.readFile ?? readRepoFile });
  } catch (error) {
    if (error instanceof PlanError || error instanceof SqlTextError) {
      io.err(`w1-s5: plan refused (${error.code})`);
      return 2;
    }
    throw error;
  }
  if (apply && plan.planDigest !== parsed.values.get("--confirm-plan-digest")) {
    io.err("w1-s5: refused: --confirm-plan-digest does not match this plan; nothing ran");
    return 2;
  }
  let credential;
  try {
    credential = parseConnectionString(readCredential({ connStdin: parsed.bools.has("--conn-stdin"), io, runners }));
  } catch (error) {
    if (error instanceof CredentialError) return reportCredentialError(error, io);
    throw error;
  }
  if (credential.fingerprint !== expectTarget) {
    io.err("w1-s5: refused: the origin is not the expected target; nothing ran");
    return 2;
  }
  let session;
  try {
    session = await runners.pg(credential.clientConfig);
  } catch (error) {
    if (safeCode(error) === "PG_VERSION") {
      io.err("w1-s5: refused: the pg driver is not the pinned 8.23.1");
      return 2;
    }
    io.err(`w1-s5: connect failed (${safeCode(error)})`);
    return 1;
  }
  try {
    return await runDb({ mode: apply ? "apply" : "preflight", session, plan, io });
  } finally {
    try {
      await session.end();
    } catch (error) {
      io.err(`w1-s5: disconnect failed (${safeCode(error)})`);
    }
  }
}

const processIo = () => ({
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  env: process.env,
  isTTY: process.stdin.isTTY === true,
  stdin: () => readFileSync(0, "utf8"),
});

/** The CLI's entry. Resolves to the exit code; the caller sets it. */
export async function main(argv, io = processIo(), runners = {}) {
  let parsed;
  try {
    parsed = parseArgv(argv, io.env ?? {});
  } catch (error) {
    if (error instanceof Refusal) {
      io.err(`w1-s5: refused: ${error.message}`);
      return 2;
    }
    throw error;
  }
  const resolved = { ...defaultRunners, ...runners };
  if (parsed.subcommand === "plan") return runPlan(parsed, io);
  if (parsed.subcommand === "fingerprint") return runFingerprint(parsed, io, resolved);
  if (parsed.subcommand === "db") return runDbCommand(parsed, io, resolved);
  io.err(`w1-s5: ${parsed.subcommand} is not available in this build`);
  return 2;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
