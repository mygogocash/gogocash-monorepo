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
import { join, resolve, sep } from "node:path";

import { PlanError, REPO_ROOT, SUBCOMMANDS, buildPlan, readRepoFile, renderPlan } from "./w1-s5/plan.mjs";
import { SqlTextError } from "./w1-s5/sqltext.mjs";
import { CredentialError, PREVIEW_TARGET, parseConnectionString, readCredential } from "./w1-s5/credential.mjs";
import * as defaultRunners from "./w1-s5/runners.mjs";
import { runDb, runRolesDiff } from "./w1-s5/db.mjs";
import { HYPERDRIVE_SPECS, HyperdriveError, verifyHyperdriveConfig } from "./w1-s5/hyperdrive.mjs";
import { RotateError, loadContract, runRotate, wranglerEnv } from "./w1-s5/rotate.mjs";
import { nodeControlRefusal } from "./w1-s5/env.mjs";
import { createWranglerRunner, isEntryPoint } from "../cloudflare-workers.mjs";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { insideAny, realPathOf, repositoryRootIdentities } from "./lib/out-path.mjs";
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

class Refusal extends Error {
  constructor(message) {
    super(message);
    this.name = "Refusal";
  }
}

function unknownFlag(token) {
  return SAFE_FLAG.test(token) ? `unknown flag ${token}` : "an unknown flag";
}

/** Parses argv after the refusals that need no parse. Throws Refusal on any violation. */
function parseArgv(argv, env = {}) {
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw new Refusal("NODE_TLS_REJECT_UNAUTHORIZED=0 is refused");
  // Every subcommand, plan included, refuses these before anything runs: NODE_DEBUG prints each child's stdin and
  // env, and NODE_OPTIONS loads code into every child.
  const control = nodeControlRefusal(env);
  if (control !== null) throw new Refusal(control);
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
 * Checks the target, then opens one session. The fingerprint is compared before
 * any connection. A refusal or a failed connect returns the exit code instead.
 */
async function openTarget(parsed, io, runners, expectTarget) {
  let credential;
  try {
    credential = parseConnectionString(readCredential({ connStdin: parsed.bools.has("--conn-stdin"), io, runners }));
  } catch (error) {
    if (error instanceof CredentialError) return { code: reportCredentialError(error, io) };
    throw error;
  }
  const [role, suffix, extra] = credential.user.split(".");
  if (credential.fingerprint !== expectTarget ||
      credential.clientConfig.host !== PREVIEW_TARGET.host || credential.port !== PREVIEW_TARGET.port ||
      credential.database !== PREVIEW_TARGET.database || !/^[a-z_][a-z0-9_]{0,62}$/.test(role) ||
      suffix !== PREVIEW_TARGET.branchSuffix || extra !== undefined) {
    io.err("w1-s5: refused: the origin is not the expected target; nothing ran");
    return { code: 2 };
  }
  try {
    return { session: await runners.pg(credential.clientConfig) };
  } catch (error) {
    if (safeCode(error) === "PG_VERSION") {
      io.err("w1-s5: refused: the pg driver is not the pinned 8.23.1");
      return { code: 2 };
    }
    io.err(`w1-s5: connect failed (${safeCode(error)})`);
    return { code: 1 };
  }
}

/** Ends the session. A failure prints its code only, and the run's exit code stands. */
async function endSession(session, io) {
  try {
    await session.end();
  } catch (error) {
    io.err(`w1-s5: disconnect failed (${safeCode(error)})`);
  }
}

/** `db`: the plan digest and the target are both checked before any connection. */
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
  const opened = await openTarget(parsed, io, runners, expectTarget);
  if (opened.session === undefined) return opened.code;
  try {
    return await runDb({ mode: apply ? "apply" : "preflight", session: opened.session, plan, io });
  } finally {
    await endSession(opened.session, io);
  }
}

/**
 * `roles-diff`: --out must lie outside every checkout, and --providers must be a
 * .json file in packages/db/roles. Both are checked before any connection.
 */
async function runRolesDiffCommand(parsed, io, runners) {
  const expectTarget = parsed.values.get("--expect-target");
  const outValue = parsed.values.get("--out");
  const providersValue = parsed.values.get("--providers");
  let outDir = null;
  if (outValue !== undefined) {
    outDir = resolve(outValue);
    if (insideAny(outDir, repositoryRootIdentities(realPathOf(REPO_ROOT)))) {
      io.err("w1-s5: refused: --out must be outside every checkout");
      return 2;
    }
  }
  let providers = null;
  if (providersValue !== undefined) {
    providers = resolve(providersValue);
    const rolesDir = `${join(REPO_ROOT, "packages", "db", "roles")}${sep}`;
    if (!providers.startsWith(rolesDir) || !providers.endsWith(".json")) {
      io.err("w1-s5: refused: --providers must be a .json file in packages/db/roles");
      return 2;
    }
  }
  const opened = await openTarget(parsed, io, runners, expectTarget);
  if (opened.session === undefined) return opened.code;
  try {
    return await runRolesDiff({ session: opened.session, providers, outDir, io, roleDiff: runners.roleDiff });
  } finally {
    await endSession(opened.session, io);
  }
}

/**
 * `hyperdrive-verify`: one Worker's config, read from stdin (the output of
 * `wrangler hyperdrive get`). Offline: no connection and no network call.
 */
function runHyperdriveVerify(parsed, io) {
  const spec = HYPERDRIVE_SPECS.find((candidate) => candidate.name === parsed.values.get("--worker"));
  if (spec === undefined) {
    io.err("w1-s5: refused: --worker must be one of the two preview API Workers");
    return 2;
  }
  const expectTarget = parsed.values.get("--expect-target");
  let result;
  try {
    result = verifyHyperdriveConfig(io.stdin(), spec, expectTarget);
  } catch (error) {
    if (error instanceof HyperdriveError) {
      io.err("w1-s5: refused: the input holds no Hyperdrive config JSON");
      return 2;
    }
    throw error;
  }
  if (typeof result.config.origin_connection_limit === "number") {
    io.out(`w1-s5: info origin_connection_limit=${result.config.origin_connection_limit} (reported, not gated)`);
  }
  if (!result.ok) {
    for (const finding of result.findings) io.err(`w1-s5: FAIL hyperdrive ${spec.name}: ${finding}`);
    return 1;
  }
  io.out(
    `w1-s5: hyperdrive ${spec.name} id=${result.config.id} role=${spec.role} port=${spec.port} caching=${spec.caching} sslmode=${spec.sslmode} target=${expectTarget} PASS`,
  );
  io.out(`w1-s5: binding: "hyperdrive": [{"binding":"${spec.binding}","id":"${result.config.id}"}]`);
  return 0;
}

/** One line on the terminal, or null on timeout. The prompt goes to stderr and holds no secret. */
function readLineWithTimeout(prompt, timeoutMs) {
  return new Promise((resolveLine) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    const timer = setTimeout(() => {
      rl.close();
      resolveLine(null);
    }, timeoutMs);
    rl.question(prompt, (answer) => {
      clearTimeout(timer);
      rl.close();
      resolveLine(answer);
    });
  });
}

/**
 * `rotate`: dry run by default. --apply is interactive, and its refusals and
 * failures exit with the codes rotate.mjs gives them.
 */
async function runRotateCommand(parsed, io, runners) {
  let contract;
  try {
    contract = (io.contract ?? loadContract)();
  } catch (error) {
    if (error instanceof RotateError) {
      io.err(`w1-s5: refused: ${error.message}`);
      return error.exitCode;
    }
    throw error;
  }
  let realWrangler = null;
  const wrangler = (args) => {
    if (runners.wrangler !== undefined) return runners.wrangler(args);
    const accountId = io.env?.CLOUDFLARE_ACCOUNT_ID;
    realWrangler ??= createWranglerRunner({ accountId, baseEnv: wranglerEnv(io.env ?? {}, accountId) });
    return realWrangler(args);
  };
  try {
    return await runRotate({
      apply: parsed.bools.has("--apply"),
      railwayAuth: parsed.values.get("--railway-auth") ?? null,
      io,
      runners: { ...runners, wrangler },
      contract,
    });
  } catch (error) {
    if (error instanceof RotateError) {
      const label = error.exitCode === 1 ? "FAIL" : error.exitCode === 4 ? "precondition" : "refused";
      io.err(`w1-s5: ${label}: ${error.message}`);
      return error.exitCode;
    }
    throw error;
  }
}

const processIo = () => ({
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  env: process.env,
  isTTY: process.stdin.isTTY === true,
  stdin: () => readFileSync(0, "utf8"),
  random: (size) => randomBytes(size),
  now: () => Date.now(),
  readLine: readLineWithTimeout,
});

/** Runs the parsed subcommand. Each one resolves to its exit code. */
async function dispatch(parsed, io, resolved) {
  if (parsed.subcommand === "plan") return runPlan(parsed, io);
  if (parsed.subcommand === "fingerprint") return runFingerprint(parsed, io, resolved);
  if (parsed.subcommand === "db") return runDbCommand(parsed, io, resolved);
  if (parsed.subcommand === "roles-diff") return runRolesDiffCommand(parsed, io, resolved);
  if (parsed.subcommand === "hyperdrive-verify") return runHyperdriveVerify(parsed, io);
  if (parsed.subcommand === "rotate") return runRotateCommand(parsed, io, resolved);
  io.err(`w1-s5: ${parsed.subcommand} is not available in this build`);
  return 2;
}

/**
 * The CLI's entry. Resolves to the exit code; the caller sets it. A refusal exits 2.
 * An error that no subcommand maps to an exit code prints its code only, never its
 * message, and exits 1, so no stack trace or runner text reaches the terminal.
 */
export async function main(argv, io = processIo(), runners = {}) {
  try {
    const parsed = parseArgv(argv, io.env ?? {});
    const resolved = { ...defaultRunners, ...runners };
    return await dispatch(parsed, io, resolved);
  } catch (error) {
    if (error instanceof Refusal) {
      io.err(`w1-s5: refused: ${error.message}`);
      return 2;
    }
    io.err(
      `w1-s5: FAIL internal error (${safeCode(error)}); the run stopped, so read the output above before any re-run`,
    );
    return 1;
  }
}

if (isEntryPoint(import.meta.url, process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2));
}
