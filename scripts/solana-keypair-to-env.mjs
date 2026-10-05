#!/usr/bin/env node

/**
 * Converts a Solana CLI keypair file into the KEY=VALUE line that
 * scripts/railway-apply-secrets.sh reads (#3122).
 *
 * Input: the JSON array of 64 bytes that solana-keygen, Anchor and keygen.ts
 * write under umask 077, the 32-byte Ed25519 seed followed by the 32-byte
 * public key.
 *
 * VALUE encoding: the same array as compact JSON text, `[n,n,...,n]` (64
 * decimal integers 0..255, no spaces), the format Solana tools read. The API
 * decodes it with JSON.parse into the 64-byte secret key, and
 * railway-apply-secrets.sh refuses any other shape. Contract v0 §7.10 and §9
 * name the two variables (secrets, loaded only on the CRON owner) but leave
 * the encoding open, so this header is where it is fixed.
 *
 * Checks before anything is written:
 * - --name is SOLANA_CLAIM_AUTHORITY_KEYPAIR or SOLANA_FEE_PAYER_KEYPAIR;
 * - the file holds exactly 64 integers from 0 to 255;
 * - the last 32 bytes equal the public key node:crypto derives from the first 32;
 * - neither --in nor --out has the shape of key text (JSON array punctuation,
 *   long mixed-case base58/base64 or long hex), so a key pasted as a path is
 *   refused without being echoed;
 * - --out is outside every git worktree, or `git check-ignore` says it is ignored.
 *
 * The file is written under umask 077 to a temp file in the same directory and
 * then moved into place, so it is mode 0600 and never half-written. An existing
 * file is refused unless --force (replace it) or --append (keep its lines and
 * add this one; a blank NAME= line, as copied from a template, is filled in
 * place, and a non-empty one is refused). --lane preview starts a new file with
 * the GOGOCASH_RAILWAY_LANE marker that railway-apply-secrets.sh requires
 * before it writes to Railway. Production is refused, as is --append to a
 * production values file: contract §9 keeps the keys on gogocash-worker there,
 * which railway-apply-secrets.sh has no service contract for, so a production
 * key file would have no consumer.
 *
 * Prints only the name, the base58 public key (public) and the output path.
 * Refusals never quote --in or --out. The secret is never printed and never
 * accepted on the command line.
 *
 * scripts/solana-preview-env.mjs (the non-secret settings) imports the
 * exported output-file helpers, so both files follow the same rules.
 *
 * Usage:
 *   node scripts/solana-keypair-to-env.mjs --name SOLANA_CLAIM_AUTHORITY_KEYPAIR \
 *     --in ~/.config/gogocash/devnet/claim-authority.json \
 *     --out .env.railway.preview --lane preview
 *   node scripts/solana-keypair-to-env.mjs --name SOLANA_FEE_PAYER_KEYPAIR \
 *     --in ~/.config/gogocash/devnet/fee-payer.json \
 *     --out .env.railway.preview --append
 *   ENV_FILE=.env.railway.preview RAILWAY_ENVIRONMENT=preview \
 *     ./scripts/railway-apply-secrets.sh --dry-run
 */

import { spawnSync } from "node:child_process";
import { createPrivateKey, createPublicKey, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const KEYPAIR_NAMES = [
  "SOLANA_CLAIM_AUTHORITY_KEYPAIR",
  "SOLANA_FEE_PAYER_KEYPAIR",
];
// Option values that look like key text rather than a path: JSON array
// punctuation, or a path segment of 40+ base58/base64 characters in mixed
// case, or of 64+ hex digits (a 32-byte seed or more in any of them).
const JSON_PUNCTUATION = /[[\]{},]/;
const ENCODED_KEY =
  /^(?=[^a-z]*[a-z])(?=[^A-Z]*[A-Z])[A-Za-z0-9+=_-]{40,}$|^[0-9A-Fa-f]{64,}$/;
export const LANE_MARKER = "GOGOCASH_RAILWAY_LANE";
const PRODUCTION_REFUSAL =
  "contract §9 keeps the signing keys on the CRON owner, which in production is gogocash-worker, and railway-apply-secrets.sh has no service contract for it.";
const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
// DER header of a PKCS#8 Ed25519 private key; the 32-byte seed follows it.
const PKCS8_ED25519_PREFIX = Buffer.from(
  "302e020100300506032b657004220420",
  "hex",
);
// Variables that would point git at some repository other than the one that
// holds --out (a git hook exports several of them).
const GIT_LOCATION_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_PREFIX",
  "GIT_IMPLICIT_WORK_TREE",
];
const USAGE = `Usage: node scripts/solana-keypair-to-env.mjs --name <NAME> --in <keypair.json> --out <file>
         [--lane preview] [--force | --append]
NAME is SOLANA_CLAIM_AUTHORITY_KEYPAIR or SOLANA_FEE_PAYER_KEYPAIR.
`;

/** A refusal whose message is safe to print: it never quotes key material. */
export class RefusalError extends Error {}

/** @param {string} value */
function looksLikeKeyText(value) {
  return (
    JSON_PUNCTUATION.test(value) ||
    value.split(/[\\/]/).some((segment) => ENCODED_KEY.test(segment))
  );
}

/**
 * The value railway-apply-secrets.sh reads from a KEY=VALUE line: a trailing
 * CR dropped, then one pair of matching quotes removed.
 *
 * @param {string} raw
 */
export function envValue(raw) {
  const value = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
  const quote = value[0];
  if ((quote === '"' || quote === "'") && value.length >= 2) {
    if (value.endsWith(quote)) return value.slice(1, -1);
  }
  return value;
}

/** @param {Uint8Array} bytes */
export function base58Encode(bytes) {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let encoded = "";
  while (value > 0n) {
    encoded = BASE58_ALPHABET[Number(value % 58n)] + encoded;
    value /= 58n;
  }
  return "1".repeat(zeros) + encoded;
}

/** @param {Buffer} seed 32 bytes */
function derivePublicKey(seed) {
  const der = Buffer.concat([PKCS8_ED25519_PREFIX, seed]);
  try {
    const privateKey = createPrivateKey({
      key: der,
      format: "der",
      type: "pkcs8",
    });
    const spki = createPublicKey(privateKey).export({
      format: "der",
      type: "spki",
    });
    return Buffer.from(spki.subarray(spki.length - 32));
  } finally {
    der.fill(0);
  }
}

/**
 * Validates the text of a Solana CLI keypair file. Refusals name positions and
 * counts only, never a value.
 *
 * @param {string} text
 * @returns {{ secretKey: Buffer, publicKey: Buffer }}
 */
export function parseSolanaKeypair(text) {
  let values;
  try {
    values = JSON.parse(text);
  } catch {
    // JSON.parse messages quote the input, so none is passed on.
    throw new RefusalError("the keypair file is not valid JSON.");
  }
  if (!Array.isArray(values)) {
    throw new RefusalError(
      "the keypair file must hold a JSON array of 64 bytes.",
    );
  }
  if (values.length !== 64) {
    throw new RefusalError(
      `the keypair file holds ${values.length} values; a Solana keypair has 64.`,
    );
  }
  const invalid = values.findIndex(
    (value) => !Number.isInteger(value) || value < 0 || value > 255,
  );
  if (invalid !== -1) {
    throw new RefusalError(
      `keypair value ${invalid} is not an integer from 0 to 255.`,
    );
  }

  const secretKey = Buffer.from(values);
  values.fill(0);
  const publicKey = derivePublicKey(secretKey.subarray(0, 32));
  if (!publicKey.equals(secretKey.subarray(32))) {
    secretKey.fill(0);
    throw new RefusalError(
      "the last 32 bytes are not the public key of the first 32, so this is not a Solana keypair file.",
    );
  }
  return { secretKey, publicKey };
}

function parseArgs(argv) {
  const options = { force: false, append: false, help: false };
  // A Map, so an argument such as "constructor" is not found on a prototype.
  const valued = new Map([
    ["--name", "name"],
    ["--in", "input"],
    ["--out", "out"],
    ["--lane", "lane"],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--force" || arg === "--append") {
      options[arg.slice(2)] = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    const key = valued.get(arg);
    if (!key) {
      // Echo only a well-formed option name; anything else may be a pasted key.
      throw new RefusalError(
        /^--[a-z][a-z-]*$/.test(arg)
          ? `unknown option ${arg}.`
          : "unexpected argument; this script never takes a key value on the command line.",
      );
    }
    if (options[key] !== undefined) {
      throw new RefusalError(`${arg} was given twice.`);
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new RefusalError(`${arg} needs a value.`);
    }
    options[key] = value;
    index += 1;
  }
  if (options.help) return options;

  for (const [flag, key] of [
    ["--name", "name"],
    ["--in", "input"],
    ["--out", "out"],
  ]) {
    if (options[key] === undefined)
      throw new RefusalError(`${flag} is required.`);
  }
  for (const [flag, key] of [
    ["--in", "input"],
    ["--out", "out"],
  ]) {
    if (looksLikeKeyText(options[key])) {
      throw new RefusalError(
        `${flag} does not look like a file path (it has the shape of key text); it was not printed. Pass the path of a file, never the key itself.`,
      );
    }
  }
  if (!KEYPAIR_NAMES.includes(options.name)) {
    throw new RefusalError(`--name must be ${KEYPAIR_NAMES.join(" or ")}.`);
  }
  if (options.lane !== undefined && options.lane !== "preview") {
    throw new RefusalError(`--lane must be preview; ${PRODUCTION_REFUSAL}`);
  }
  if (options.force && options.append) {
    throw new RefusalError("--force and --append cannot be combined.");
  }
  if (options.lane !== undefined && options.append) {
    throw new RefusalError(
      "--lane cannot be combined with --append; the existing file already names its lane.",
    );
  }
  return options;
}

/** Refuses a path git could pick up: inside a worktree and not ignored. */
export function assertNotTrackable(outPath) {
  const dir = path.dirname(outPath);
  const env = { ...process.env, LC_ALL: "C" };
  for (const name of GIT_LOCATION_VARIABLES) delete env[name];
  const git = (...args) =>
    spawnSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

  const inside = git("rev-parse", "--is-inside-work-tree");
  if (inside.error) {
    throw new RefusalError(
      "git is unavailable, so the output path cannot be proven git-ignored.",
    );
  }
  if (inside.status !== 0) {
    if (/not a git repository/i.test(inside.stderr)) return;
    throw new RefusalError(
      "git could not tell whether the output directory is in a worktree.",
    );
  }
  if (inside.stdout.trim() !== "true") {
    throw new RefusalError("the output path is inside a .git directory.");
  }
  const ignored = git("check-ignore", "-q", "--", path.basename(outPath));
  if (ignored.status === 0) return;
  if (ignored.status === 1) {
    throw new RefusalError(
      "the --out path is inside a git worktree and not git-ignored; use an ignored path such as .env.railway.preview.",
    );
  }
  throw new RefusalError("git check-ignore failed for the output path.");
}

export function readExisting(outPath) {
  const stat = fs.lstatSync(outPath, { throwIfNoEntry: false });
  if (!stat) {
    throw new RefusalError(
      "the --out file does not exist; drop --append to create it.",
    );
  }
  if (!stat.isFile()) {
    throw new RefusalError("the --out path is not a regular file.");
  }
  return fs.readFileSync(outPath, "utf8");
}

/**
 * Checks an existing values file for --append and returns how to add the line:
 * fill the one blank NAME= line in place, or add it at the end.
 *
 * @param {string} existing
 * @param {string} name
 * @returns {(line: string) => string}
 */
function appendPlan(existing, name) {
  const lines = existing.split("\n");
  const assigned = [];
  lines.forEach((line, index) => {
    if (line.startsWith(`${LANE_MARKER}=`)) {
      if (envValue(line.slice(LANE_MARKER.length + 1)) === "production") {
        throw new RefusalError(
          `the --out file is a production values file; ${PRODUCTION_REFUSAL}`,
        );
      }
    } else if (line.startsWith(`${name}=`)) {
      assigned.push(index);
    }
  });
  if (assigned.length > 1) {
    throw new RefusalError(
      `the --out file sets ${name} more than once, which railway-apply-secrets.sh refuses; nothing was changed.`,
    );
  }
  if (assigned.length === 1) {
    const index = assigned[0];
    if (envValue(lines[index].slice(name.length + 1)) !== "") {
      throw new RefusalError(
        `the --out file already sets ${name}; nothing was changed. Delete that line and run this again, or start a fresh file with --force.`,
      );
    }
    const eol = lines[index].endsWith("\r") ? "\r" : "";
    return (line) => lines.with(index, `${line}${eol}`).join("\n");
  }
  const separator = existing === "" || existing.endsWith("\n") ? "" : "\n";
  return (line) => `${existing}${separator}${line}\n`;
}

/** Temp file in the target directory, then rename (or link, which never clobbers). */
export function writeAtomically(outPath, content, replace) {
  const temp = path.join(
    path.dirname(outPath),
    `.${path.basename(outPath)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  let fd;
  try {
    fd = fs.openSync(temp, "wx", 0o600);
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    if (replace) {
      fs.renameSync(temp, outPath);
    } else {
      fs.linkSync(temp, outPath);
      fs.unlinkSync(temp);
    }
  } catch (error) {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(temp, { force: true });
    if (!replace && error?.code === "EEXIST") {
      throw new RefusalError(
        "the --out file already exists; pass --force to replace it or --append to add to it.",
      );
    }
    throw error;
  }
}

function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write(USAGE);
    return;
  }
  process.umask(0o077);

  const outPath = path.resolve(options.out);
  const outDir = path.dirname(outPath);
  if (!fs.statSync(outDir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new RefusalError("the --out directory does not exist.");
  }
  assertNotTrackable(outPath);

  let compose;
  if (options.append) {
    compose = appendPlan(readExisting(outPath), options.name);
  } else {
    const prefix =
      options.lane === undefined ? "" : `${LANE_MARKER}=${options.lane}\n`;
    compose = (line) => `${prefix}${line}\n`;
  }

  let text;
  try {
    text = fs.readFileSync(options.input, "utf8");
  } catch (error) {
    throw new RefusalError(
      `cannot read the --in keypair file (${error?.code ?? "error"}).`,
    );
  }
  const { secretKey, publicKey } = parseSolanaKeypair(text);
  try {
    writeAtomically(
      outPath,
      compose(`${options.name}=${JSON.stringify([...secretKey])}`),
      options.force || options.append,
    );
  } finally {
    secretKey.fill(0);
  }
  process.stdout.write(
    `${options.name}: public key ${base58Encode(publicKey)} written to ${outPath} (mode 0600)\n`,
  );
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(process.argv[1]) ===
      fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    // Only refusals are printed in full; anything else could be carrying key
    // material, so it is reduced to its code.
    const message =
      error instanceof RefusalError
        ? error.message
        : `unexpected ${error?.code ?? error?.name ?? "error"}; nothing was printed about the key.`;
    process.stderr.write(`ERROR: ${message}\n`);
    process.exitCode = error instanceof RefusalError ? 2 : 1;
  }
}
