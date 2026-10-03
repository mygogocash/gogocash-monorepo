#!/usr/bin/env node
/**
 * check-migration-ledger — the migration ledger's tripwire (#3043, plan §2.2).
 *
 * WHY. Every Gate-2 approval and every "signed" item of the Mongo -> Neon
 * migration is an entry under docs/migration/ledger/entries/. Squash merges
 * replace commit signatures, so an entry counts only when it carries its own
 * detached signature (founder decision D5):
 *
 *   ssh-keygen -Y sign -f <founder key> -n gogocash-migration-ledger entries/<name>.md
 *
 * which writes entries/<name>.md.sig next to the entry.
 *
 * WHAT IT CHECKS.
 *   - Only README.md, TEMPLATE.md, allowed_signers and entries/*.md (+ .sig)
 *     live under the ledger.
 *   - allowed_signers holds at most one key, restricted to the ledger
 *     namespace, and README.md names that key's fingerprint
 *     ("Fingerprint: SHA256:..."), or "Fingerprint: PENDING-FOUNDER" when
 *     there is no key yet.
 *   - Every entry has the required front-matter fields, each on one line
 *     only, a lowercase kebab-case step_id, no personal data or connection
 *     details, and a signature that verifies against that key.
 *
 * Output names a path and a rule, never a value. Exit 0 clean, 1 a violation,
 * 2 could not verify (ssh-keygen missing while entries need it), so the check
 * fails closed like check-commit-provenance.
 *
 * This is a tripwire, not a lock, until branch protection exists (#2785):
 * automerge refuses ledger PRs, and the founder merges them interactively.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const NAMESPACE = "gogocash-migration-ledger";

/** The entries directory, relative to the repository root. */
export const LEDGER_ENTRIES_DIR = "docs/migration/ledger/entries";

/**
 * A step id as ops-run writes it: lowercase kebab-case. The archive rule
 * (scripts/migration/lib/archive-age.mjs) finds applies by the `purge-` and
 * `backfill-` prefixes, so an id spelled any other way could hide one.
 */
export const STEP_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const REQUIRED_FIELDS = [
  "step_id",
  "environment",
  "plan_digest",
  "operator",
  "approver",
  "approval_quote",
  "approved_at",
  "pre_counts",
  "post_counts",
  "run_id",
  "result",
];
// Fields a duplicate rule may name. Any other repeated key is reported
// without its name, since a key the ledger does not define may hold anything.
const NAMED_FIELDS = new Set([...REQUIRED_FIELDS, "applied_at"]);

// Raw evidence belongs in the private evidence bucket, never in git.
const VALUE_RULES = [
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ["phone number", /\+\d{8,15}\b/],
  // A Mongo ObjectId. Plan digests (16-hex) and image digests (64-hex) never
  // match: there is no word boundary inside a longer hex run.
  ["24-hex id", /\b[0-9a-fA-F]{24}\b/],
  [
    "connection URI",
    /\b(?:mongodb(?:\+srv)?|postgres(?:ql)?|redis|amqps?):\/\//i,
  ],
  ["internal hostname", /\.(?:railway\.internal|up\.railway\.app)\b/i],
];

const FIXED_FILES = new Set([
  "README.md",
  "TEMPLATE.md",
  "allowed_signers",
  "entries/.gitkeep",
]);
const ENTRY = /^entries\/[^/]+\.md$/;
const SIGNATURE = /^entries\/[^/]+\.md\.sig$/;

const FRONT_MATTER = /^---\n([\s\S]*?)\n---\n/;
// The `s` flag lets a value hold a stray carriage return, so such a line
// still parses, as it did before this parser was shared.
const FIELD_LINE = /^([a-z_]+):[ \t]*(.*?)[ \t]*$/s;

/** [key, value trimmed of spaces and tabs] per field line, or null. */
function frontMatterPairs(text) {
  const match = FRONT_MATTER.exec(text);
  if (match === null) return null;
  return match[1].split("\n").flatMap((line) => {
    const field = FIELD_LINE.exec(line);
    return field === null ? [] : [[field[1], field[2]]];
  });
}

/**
 * The front matter as `key -> value`, or null when there is none. Values are
 * trimmed and lose one pair of surrounding double quotes. A repeated key
 * keeps its first value, as the census workflow's ledger gate reads it;
 * validateEntry refuses the repeat (repeatedFrontMatterKeys). The object has
 * no prototype, so a `__proto__` key is an ordinary field.
 */
export function frontMatterFields(text) {
  const pairs = frontMatterPairs(text);
  if (pairs === null) return null;
  const fields = Object.create(null);
  for (const [key, value] of pairs) {
    if (Object.hasOwn(fields, key)) continue;
    const quoted =
      value.length >= 2 && value.startsWith('"') && value.endsWith('"');
    fields[key] = quoted ? value.slice(1, -1) : value;
  }
  return fields;
}

/**
 * The keys that appear on more than one front-matter line, each once, in the
 * order of their first line, or null when there is no front matter. A blank
 * repeat counts: readers disagree on which line wins (frontMatterFields and
 * the census workflow gate keep the first, a YAML parser the last), so the
 * archive rule refuses an entry that repeats step_id or applied_at, and
 * validateEntry refuses any repeat.
 */
export function repeatedFrontMatterKeys(text) {
  const pairs = frontMatterPairs(text);
  if (pairs === null) return null;
  const seen = new Set();
  const repeated = new Set();
  for (const [key] of pairs) {
    if (seen.has(key)) repeated.add(key);
    seen.add(key);
  }
  return [...repeated];
}

/** Rules an entry breaks, by name only. */
export function validateEntry(text) {
  const violations = [];
  const pairs = frontMatterPairs(text);
  if (pairs === null) {
    violations.push("missing front matter");
  } else {
    // A field counts when any line of it has a value before quotes are
    // stripped, so `approval_quote: ""` is present and `run_id:` is not.
    const keys = new Set(
      pairs.filter(([, value]) => /\S/.test(value)).map(([key]) => key),
    );
    for (const field of REQUIRED_FIELDS) {
      if (!keys.has(field)) violations.push(`missing ${field}`);
    }
    // Checked as frontMatterFields reads it: the first step_id line, unquoted.
    if (
      keys.has("step_id") &&
      !STEP_ID_PATTERN.test(frontMatterFields(text).step_id)
    ) {
      violations.push("invalid step_id");
    }
    for (const key of repeatedFrontMatterKeys(text)) {
      const rule = NAMED_FIELDS.has(key)
        ? `duplicate ${key}`
        : "duplicate front-matter field";
      if (!violations.includes(rule)) violations.push(rule);
    }
  }
  for (const [rule, pattern] of VALUE_RULES) {
    if (pattern.test(text)) violations.push(rule);
  }
  return violations;
}

function listFiles(root, dir = root) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(root, path);
    return [relative(root, path).split("\\").join("/")];
  });
}

/** The one registered key, or null; violations go to `report`. */
function readSigners(root, report) {
  const path = join(root, "allowed_signers");
  if (!existsSync(path)) {
    report("allowed_signers", "missing");
    return null;
  }
  const lines = readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  if (lines.length === 0) return null;
  if (lines.length > 1) report("allowed_signers", "more than one key");
  const fields = lines[0].split(/\s+/);
  const principal = fields[0];
  const keyAt = fields.findIndex((field) => /^(?:ssh-|ecdsa-|sk-)/.test(field));
  const options = fields.slice(1, keyAt === -1 ? undefined : keyAt).join(" ");
  if (!new RegExp(`(?:^|,)namespaces="${NAMESPACE}"(?:,|$)`).test(options)) {
    report("allowed_signers", `key not restricted to ${NAMESPACE}`);
  }
  if (keyAt === -1 || fields[keyAt + 1] === undefined) {
    report("allowed_signers", "unreadable key");
    return null;
  }
  return { principal, publicKey: `${fields[keyAt]} ${fields[keyAt + 1]}` };
}

function readmeFingerprint(root) {
  const path = join(root, "README.md");
  if (!existsSync(path)) return undefined;
  return /^Fingerprint:\s*(\S+)/m.exec(readFileSync(path, "utf8"))?.[1];
}

/** ssh-keygen, or null when it cannot run at all. */
function sshKeygenRun(sshKeygen, args, input) {
  const result = spawnSync(sshKeygen, args, { input, encoding: "utf8" });
  if (result.error) return null;
  return result;
}

export function verifyLedgerTree({ root, sshKeygen = "ssh-keygen" }) {
  const violations = [];
  const report = (path, rule) => violations.push({ path, rule });
  let cannotVerify = false;

  const files = listFiles(root);
  for (const file of files) {
    if (!FIXED_FILES.has(file) && !ENTRY.test(file) && !SIGNATURE.test(file)) {
      report(file, "unexpected file");
    }
  }
  const entries = files.filter((file) => ENTRY.test(file)).sort();
  for (const sig of files.filter((file) => SIGNATURE.test(file))) {
    if (!files.includes(sig.slice(0, -".sig".length)))
      report(sig, "signature without an entry");
  }

  const signer = readSigners(root, report);
  const named = readmeFingerprint(root);
  if (signer === null) {
    if (named !== undefined && named !== "PENDING-FOUNDER") {
      report("README.md", "fingerprint without a registered key");
    }
  } else {
    const scratch = mkdtempSync(join(tmpdir(), "migration-ledger-key-"));
    try {
      writeFileSync(join(scratch, "key.pub"), `${signer.publicKey}\n`);
      const listed = sshKeygenRun(sshKeygen, ["-lf", join(scratch, "key.pub")]);
      if (listed === null) {
        cannotVerify = true;
      } else if (listed.status !== 0) {
        report("allowed_signers", "unreadable key");
      } else if (named !== listed.stdout.trim().split(/\s+/)[1]) {
        report("README.md", "fingerprint does not match allowed_signers");
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  for (const entry of entries) {
    const text = readFileSync(join(root, entry), "utf8");
    for (const rule of validateEntry(text)) report(entry, rule);
    if (signer === null) {
      report(entry, "no registered signer");
      continue;
    }
    if (!files.includes(`${entry}.sig`)) {
      report(entry, "unsigned");
      continue;
    }
    const verified = sshKeygenRun(
      sshKeygen,
      [
        "-Y",
        "verify",
        "-f",
        join(root, "allowed_signers"),
        "-I",
        signer.principal,
        "-n",
        NAMESPACE,
        "-s",
        join(root, `${entry}.sig`),
      ],
      readFileSync(join(root, entry)),
    );
    if (verified === null) cannotVerify = true;
    else if (verified.status !== 0) report(entry, "bad signature");
  }
  return { entries: entries.length, violations, cannotVerify };
}

export function main({
  argv = process.argv.slice(2),
  out = console.log,
  err = console.error,
} = {}) {
  let root = fileURLToPath(
    new URL("../docs/migration/ledger", import.meta.url),
  );
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--root" && argv[i + 1] !== undefined) {
      root = argv[i + 1];
      i += 1;
    } else {
      err("check-migration-ledger: unknown argument (value not echoed)");
      return 2;
    }
  }
  if (!existsSync(root)) {
    err("check-migration-ledger: ledger directory not found");
    return 2;
  }
  const { entries, violations, cannotVerify } = verifyLedgerTree({ root });
  for (const { path, rule } of violations)
    err(`check-migration-ledger: ${path}: ${rule}`);
  if (violations.length > 0) return 1;
  if (cannotVerify) {
    err(
      "check-migration-ledger: ssh-keygen could not run; refusing to report signatures it could not check",
    );
    return 2;
  }
  out(`check-migration-ledger: ${entries} entries, clean`);
  return 0;
}

// Real paths: Node resolves symlinks in import.meta.url but not in argv[1].
function startedAsScript() {
  try {
    return (
      realpathSync(process.argv[1] ?? "") ===
      realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (startedAsScript()) {
  process.exitCode = main();
}
