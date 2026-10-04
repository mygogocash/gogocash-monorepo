#!/usr/bin/env node
/**
 * disposition-register — the lint for docs/migration/disposition-register.md
 * (#3027, plan §3.1 D0.5).
 *
 * WHY. Before any full snapshot moves to the target Postgres, every sensitive
 * path needs a decision: keep, keep it restricted, purge it in Mongo first,
 * exclude it from the transform, or replace it with an HMAC. The zero-loss
 * invariants copy everything they are not told to drop, so a sensitive path
 * with no row would be carried into every new store by default. This lint
 * makes that a failing check instead of a review comment.
 *
 * WHAT IT READS. The register's one markdown pipe table, the code-derived
 * contracts in packages/db/contracts/code/*.json (#3044), the names of the
 * migration ledger entries, and docs/migration/notice-section6.json, the
 * version and §6 row numbers of the live privacy notice members see
 * (currentPrivacyNoticeMarkdown, not the 3.0 base it patches). An app test,
 * apps/app/src/__tests__/privacy-notice-section6-register.test.ts, renders
 * that notice and fails when the file no longer matches it, so a notice
 * change forces this file, and the register's bases, to be revisited. It
 * never reads a database and makes no network calls.
 *
 * WHAT IT CHECKS.
 *   - The document has exactly one pipe table, with exactly REGISTER_COLUMNS,
 *     and a blank line after it.
 *   - Every row has a valid path, and valid source, data class, decision,
 *     status and basis values; a `notice §6 row N` basis names a row
 *     notice-section6.json lists.
 *   - A proposed row has blank approver, counts and ledger id. A signed row
 *     names an approver and a ledger id that exists under the ledger's
 *     entries/, its counts, if any, are `name=N` pairs, its basis is no
 *     longer `counsel (#3034)`, and Counsel signs it where plan §3.1 says so.
 *   - No two rows are equal or overlap (a row covers every path below it),
 *     and no exclude-from-transform row names an array element (`*`).
 *   - A `code` row names a contract path or a prefix of one; a `legacy` row
 *     names a known collection and no code path; REQUIRED_LEGACY_ROWS exist,
 *     and a row covers each REQUIRED_CODE_ROWS path a contract has.
 *   - Every contract path that a SENSITIVE_PATH_PATTERNS entry tags, and no
 *     SENSITIVE_PATH_EXEMPTIONS entry lifts, is covered by a row.
 *
 * FAIL CLOSED. The patterns match broad substrings of each normalised field
 * segment (lowercase, `_` and `-` removed), so `buyer_token`, `buyerToken`
 * and a new `provider_api_key` are all tagged. A tagged name that is not
 * sensitive gets an exemption with a reason, never a narrower pattern.
 *
 * VALUE-FREE. The register must never hold a value, but a lint cannot prove
 * that for free text, so findings never echo a cell. They name the line, the
 * rule, the column and the path, and the path only when it is a well-formed
 * schema path (plan §14.1 allows namespaces and paths).
 *
 * THE EXPORT. packages/data-model's applyDisposition (#3027 S4) cannot import
 * this script or parse markdown, so it reads EXPORT_FILE, a committed JSON
 * copy of each row's path, source, data class, decision and status, and of
 * the patterns and exemptions below without their reasons (buildExport).
 * Basis, approver, counts, ledger id and notes are never exported. After a
 * clean lint the check parses the rendered export with that package's
 * parseDispositionRegister, so this always-on check proves the transform can
 * load it, and requires the committed file to equal it, so the two cannot
 * drift; `--write-export` regenerates it, and only from a register that
 * passes both.
 *
 * USAGE.
 *   node scripts/migration/disposition-register.mjs
 *   node scripts/migration/disposition-register.mjs --write-export
 *
 * Exit 0 clean, 1 a finding (a stale or unparseable export included), 2
 * could not verify (unreadable input, an unwritable export or a usage
 * error), so the check fails closed like check-migration-ledger.
 */
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The transform's own parser, run here by Node's type stripping, as census.mjs
// runs the archive reader. It reads no files and imports nothing but the
// raw-BSON walker and node:crypto.
import {
  DispositionRegisterError,
  parseDispositionRegister,
} from "../../packages/data-model/src/apply-disposition.ts";

export const REGISTER_FILE = "docs/migration/disposition-register.md";
/**
 * The register as packages/data-model reads it: value-free JSON written by
 * `--write-export` and kept equal to renderExport by the check.
 */
export const EXPORT_FILE = "docs/migration/disposition-register.json";
const WRITE_EXPORT_COMMAND =
  "node scripts/migration/disposition-register.mjs --write-export";
export const CONTRACTS_DIR = "packages/db/contracts/code";
export const LEDGER_ENTRIES_DIR = "docs/migration/ledger/entries";
/**
 * The §6 rows a `notice §6 row N` basis may cite: the live privacy notice's
 * version and row numbers, value-free, kept equal to the rendered notice by
 * an app test.
 */
export const NOTICE_SECTION6_FILE = "docs/migration/notice-section6.json";
/** The module that renders the live notice notice-section6.json records. */
export const NOTICE_SOURCE =
  "apps/app/src/legal/currentPrivacyNoticeMarkdown.ts";
/** notice-section6.json has exactly these keys. */
export const NOTICE_SECTION6_KEYS = [
  "notice",
  "source",
  "version",
  "section",
  "rows",
];

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const TAG = "[disposition-register]";

/** Input the lint could not read or verify: the CLI exits 2. */
class InputError extends Error {}

export const REGISTER_COLUMNS = [
  "path",
  "source",
  "data class",
  "basis",
  "decision",
  "status",
  "approver",
  "counts",
  "ledger id",
  "notes",
];

/** `code`: the path is in a code contract. `legacy`: removed from the schema, possibly still stored. */
export const SOURCES = ["code", "legacy"];

/** Plan §3.1. */
export const DECISIONS = [
  "keep",
  "keep-restricted",
  "purge-before-migrate",
  "exclude-from-transform",
  "hmac",
];

export const STATUSES = ["proposed", "signed"];

/** The ledger's `approver` values: the founder, or Counsel where plan §3.1 names Counsel. */
export const APPROVERS = ["founder", "counsel"];

/**
 * Plan §3.1: Counsel approves the national IDs, the legacy credentials and
 * the 1.41M legacy MyCashback rows, so a signed row of this data class, or in
 * one of these collections, must name `counsel`. The legacy credentials,
 * `withdrawalPassword` and `buyerToken`, are usermycashbacks paths.
 */
export const COUNSEL_DATA_CLASSES = ["national-id"];
export const COUNSEL_COLLECTIONS = ["usermycashbacks"];

/**
 * Legacy rows the register must always have. Both fields were removed from
 * the users schema (user.schema.ts) while stored values may remain, so no
 * contract path tags them: without this list, deleting either row would lint
 * clean.
 */
export const REQUIRED_LEGACY_ROWS = ["users.id_card", "users.passport"];

/**
 * Code paths a review (#3027) registered although no pattern tags them, so a
 * row must cover each one while a contract has it: without this list,
 * deleting one of their rows would lint clean. The Solana fields hold the
 * member's wallet inside a larger value (the consent message, the signature
 * over it and each attempt's signed transaction); the rest are personal data
 * under names too ordinary for a pattern. Paths the same review left without
 * a row are listed, with their reasons, in the register's "Reviewed without a
 * row" section.
 */
export const REQUIRED_CODE_ROWS = [
  "withdraws.solana_consent_message",
  "withdraws.solana_consent_signature",
  "withdraws.solana_attempts.*.wire_base64",
  "solana_withdraw_challenges.message",
  "support_messages.body",
  "missionorders.customer_snapshot.email",
  "missionorders.customer_snapshot.phone",
  "missionorders.note",
  "missionorders.remarks",
  "missionorders.notes",
  "missionorders.resolution_note",
  "missionorders.rejection_reason",
  "usermycashbacks.email",
  "usermycashbacks.gender",
  "usermycashbacks.note",
  "users.gender",
  "coupon_activities.user_email",
  "sponsor_accounts.billing_email",
  "sponsor_accounts.billing_phone",
];

/**
 * One data class per kind of sensitive path the patterns below tag, then the
 * classes of personal data no pattern can tag by name, because the names are
 * ordinary: `contact` (an email address or phone number), `free-text` (text a
 * member or staff member typed) and `demographic` (gender).
 */
export const DATA_CLASSES = [
  "national-id",
  "password",
  "secret",
  "credential-verifier",
  "bearer-token",
  "payout-account",
  "payout-evidence",
  "raw-payload",
  "detection-observation",
  "contact",
  "free-text",
  "demographic",
];

/**
 * Which contract paths need a row. A `segment` pattern is tested against each
 * field segment of the path after normalizeSegment (lowercase, `_` and `-`
 * removed), so it matches every spelling of a name: `buyer_token`,
 * `buyerToken` and `BUYER-TOKEN` are all `buyertoken`. A `path` pattern is
 * tested against `<collection>.<normalised segments>` and is for the few
 * classes whose names are not distinctive (`address`, `url`).
 *
 * The substrings are deliberately broad, so a new credential name is tagged
 * the day it lands instead of passing silently. A tagged name that is not
 * sensitive is lifted by SENSITIVE_PATH_EXEMPTIONS, each entry with its
 * reason; a pattern is never narrowed to make a finding go away.
 *
 * Reviewed and matched by no substring, so they need no exemption: the
 * replay and idempotency digests `state_hash`, `nonce_hash` and
 * `signature_digest`; `admin_refresh_chains.current_jti`, the id of a refresh
 * token whose value is never stored; and `withdraws.authorization_signature`,
 * a server-issued claim authorization the member submits on-chain, where it
 * becomes public, and which the server never verifies as a credential.
 */
export const SENSITIVE_PATH_PATTERNS = [
  {
    id: "national-id",
    dataClass: "national-id",
    scope: "segment",
    pattern: /idcard|nationalid|citizenid|passport|taxid|idnumber/,
    reason:
      "National identity document numbers in any spelling (id card, national or citizen id, passport, tax id); a Thai sole proprietor's tax id is the 13-digit citizen id.",
  },
  {
    id: "password",
    dataClass: "password",
    scope: "segment",
    pattern: /password|passwd|passcode/,
    reason:
      "A password or passcode or its hash, including the legacy MyCashback withdrawal password.",
  },
  {
    id: "secret",
    dataClass: "secret",
    scope: "segment",
    pattern: /secret/,
    reason:
      "A shared secret, its hash or salt, or encrypted secret material, such as partner HMAC credentials.",
  },
  {
    id: "private-key",
    dataClass: "secret",
    scope: "segment",
    pattern: /privatekey|privkey|signingkey|mnemonic|seedphrase|recoveryphrase/,
    reason:
      "Key material that signs for or recovers a wallet or service: a private or signing key, a mnemonic or a seed phrase.",
  },
  {
    id: "credential-verifier",
    dataClass: "credential-verifier",
    scope: "segment",
    pattern: /otp|(?:token|code)hash/,
    reason:
      "A one-time code, or a stored hash that verifies a code or login token; a 6-digit code's hash can be brute-forced while it is valid.",
  },
  {
    id: "bearer-token",
    dataClass: "bearer-token",
    scope: "segment",
    // A token's hash is credential-verifier's, so `tokenhash` is left to it.
    pattern: /token(?!hash)|apikey|accesskey/,
    reason:
      "A value that authenticates whoever holds it: an access, refresh, session, device, confirmation or buyer token, or an API or access key.",
  },
  {
    id: "web-push-subscription",
    dataClass: "secret",
    scope: "path",
    pattern:
      /^pushdevices\.subscription$|\.[^.]*(?:pushsubscription|vapid|p256dh)/,
    reason:
      "A web-push subscription: the endpoint that addresses one browser, the same value its push token holds, and the VAPID keys including the auth secret a payload is encrypted to.",
  },
  {
    id: "payout-account",
    dataClass: "payout-account",
    scope: "segment",
    pattern:
      /accountno|accountnumber|accountname|bankaccount|bankname|bankcode|iban|swift|promptpay|routingnumber|sortcode/,
    reason:
      "Where a payout goes: account name and number, bank name or code, IBAN, SWIFT, routing or sort code, or PromptPay id (notice §4.1 withdrawal details).",
  },
  {
    id: "payout-wallet",
    dataClass: "payout-account",
    scope: "path",
    pattern:
      /^(?:users|withdraws)\.address$|^(?:user_identities|partner_event_receipts)\.externaluserid$|^solana_(?:withdraw_challenges|ata_sponsorships)\.recipient(?:tokenaccount)?$|^withdraws\.solanarecipient(?:tokenaccount)?$|^solana_wallet_bindings\.recipient$|^solana_allowlist\.wallet$|^partner_chain_claims\.recipient$/,
    reason:
      "The member's wallet, the only crypto payout destination: users.address, the withdraws.address a payout is authorized to, user_identities.external_user_id, which holds that wallet for the minipay provider, and partner_event_receipts.external_user_id, the same partner user id a receipt keeps, possibly before any member links it, on the Solana USDC rail the recipient that signs the consent and is the only payee, with its canonical USDC token account, on the challenge, the ATA sponsorship and the withdraws row, the wallet bound to the member and the one the pilot allowlist pins, and partner_chain_claims.recipient, the Transfer recipient a partner claims as its user's wallet, which may have no linked member; address elsewhere is postal, a 5-minute SIWE nonce's subject or a token contract, and the Solana vault and its token account are GoGoCash's.",
  },
  {
    id: "payout-evidence",
    dataClass: "payout-evidence",
    scope: "segment",
    pattern: /slip(?!page)/,
    reason:
      "A transfer slip, which shows the payee's name and bank account; slippage is a price tolerance, not a slip.",
  },
  {
    id: "raw-payload",
    dataClass: "raw-payload",
    scope: "segment",
    // `raw` after `d` is the verb draw (withdraw, drawdown), not raw data.
    pattern: /(?<!d)raw|payload/,
    reason:
      "Provider or member input stored as received (raw, raw body, any payload), such as postbacks and uploaded files; withdraw is not raw.",
  },
  {
    id: "detection-observation",
    dataClass: "detection-observation",
    scope: "path",
    pattern:
      /^gogosense_[a-z_]+\.(?:packagename|url|notificationtext|extractedtext|uploadurl)$/,
    reason:
      "What GoGoTrack observed on a member's device: the foreground app, a URL, notification text, or screenshot OCR text and upload URL.",
  },
];

/**
 * Tagged names that are not sensitive. Each entry lifts only the patterns it
 * lists, and only for the normalised `segments` (anywhere in any collection)
 * or the exact `paths` it names. A path entry lifts them for that field's
 * segment below it too, since the transform walks into Mixed fields such as
 * the outbox payloads. Either way a sensitive child of an exempted name is
 * still tagged by its own segment. A segment entry must name a whole
 * normalised segment: a new `foo_lease_token` is tagged until someone adds it
 * here with a reason.
 */
export const SENSITIVE_PATH_EXEMPTIONS = [
  {
    id: "fencing-token",
    patterns: ["bearer-token"],
    segments: [
      "attempttoken",
      "compensationtoken",
      "deletetoken",
      "leasetoken",
      "mediaattempttoken",
      "migrationattempttoken",
      "ownerattempttoken",
      "ownertoken",
      "scheduleleasetoken",
      "sendtoken",
      "workertoken",
    ],
    reason:
      "Random fencing nonces for leases, delivery attempts, campaign sends, cleanup workers, compensations and media deletes: they prove which attempt owns a row and authenticate nobody.",
  },
  {
    id: "token-not-a-credential",
    patterns: ["bearer-token"],
    segments: [
      "hasrequesttngdtoken",
      "tokenaddress",
      "tokenallowlist",
      "tokencount",
    ],
    reason:
      "Token-named fields that hold no credential: a boolean flag, an on-chain token contract address, the list of accepted token contracts, and a counter.",
  },
  {
    id: "payload-digest",
    patterns: ["raw-payload"],
    segments: [
      "lifecyclepayloadhash",
      "partnerpayloadhash",
      "payloadhash",
      "publishpayloadhash",
      "revisionpayloadhash",
      "sourcepayloadhash",
    ],
    reason:
      "SHA-256 digests of a canonical structured payload for idempotency and change detection, not verifiers of a short secret; a sensitive payload is registered at its own path.",
  },
  {
    id: "outbox-projection",
    patterns: ["raw-payload"],
    paths: [
      "analytics_outbox.payload",
      "push_outbox.payload",
      "quest_outbox.payload",
    ],
    reason:
      "Outbox payloads the application built from its own records, not input stored as received: the PDPA-safe PostHog projection, the rendered push copy (no token or subscription), and quest transition events.",
  },
  {
    id: "firebase-password-uid",
    patterns: ["password"],
    paths: ["users.id_password"],
    reason:
      "The Firebase uid of the member's password sign-in, an account identifier; the password itself is held by Firebase, never here.",
  },
  {
    id: "provider-rate-string",
    patterns: ["raw-payload"],
    paths: [
      "involve_shops.commissionRateRaw",
      "solana_withdraw_challenges.fx_raw",
      "withdraws.solana_fx_raw",
    ],
    reason:
      "Provider rate strings kept for audit beside the parsed rate: the Involve commission_rate, and the exchangerate-api THB per USD rate a Solana withdrawal challenge locks and its withdraws row copies; a public rate, not a provider payload or personal data.",
  },
  {
    id: "solana-vault-token-account",
    patterns: ["bearer-token"],
    paths: [
      "solana_withdraw_challenges.vault_token_account",
      "withdraws.solana_vault_token_account",
    ],
    reason:
      "The USDC token account of GoGoCash's Solana payout vault: a company-owned public on-chain address, not personal data and not a credential; the member's recipient token account is a payout wallet.",
  },
  {
    id: "transfer-reference",
    patterns: ["payout-account"],
    paths: ["sponsor_invoices.promptpay_ref"],
    reason:
      "The PromptPay or bank transfer reference an operator records for a sponsor's slot payment: it names a transfer, not an account.",
  },
];

// `<collection>.<segment>[.<segment>...]`, `*` for an array element, as the
// contracts write it. Anything else is not echoed in a finding.
const PATH_SYNTAX = /^[A-Za-z0-9_-]+(?:\.(?:[A-Za-z0-9_$-]+|\*))+$/;
// A ledger entry's file name without `.md`: `<YYYY-MM-DD>-<step-id>`.
const LEDGER_ID = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
// Value-free counts only: `name=N` pairs, for example `carrying=0, populated=0`.
const COUNTS = /^[a-z][a-z0-9_]*=\d+(?:[,;] ?[a-z][a-z0-9_]*=\d+)*$/;
const NOTICE_BASIS = /^notice §6 rows? \d{1,2}(?:(?:, | and )\d{1,2})*$/;
const OPEN_BASIS = "counsel (#3034)";
const BASIS_FORMS = [
  NOTICE_BASIS,
  /^counsel \(#3034\)$/,
  /^not personal data$/,
];
// A notice version as the notice prints it: `**Version:** 3.2`.
const NOTICE_VERSION = /^\d+\.\d+$/;
// The largest row NOTICE_BASIS can cite (two digits).
const MAX_NOTICE_ROW = 99;
const SEPARATOR_CELL = /^:?-{3,}:?$/;
const SIGNOFF_COLUMNS = [
  ["approver", "approver"],
  ["counts", "counts"],
  ["ledgerId", "ledger id"],
];
const FIELD_BY_COLUMN = {
  path: "path",
  source: "source",
  "data class": "dataClass",
  basis: "basis",
  decision: "decision",
  status: "status",
  approver: "approver",
  counts: "counts",
  "ledger id": "ledgerId",
  notes: "notes",
};

function finding(rule, where, message) {
  const out = { rule };
  if (where.line !== undefined) out.line = where.line;
  if (where.path !== undefined) out.path = where.path;
  if (where.column !== undefined) out.column = where.column;
  out.message = message;
  return out;
}

const oneOf = (values) => values.join(", ");

/** True when `path` is `ancestor` or below it. */
function covers(ancestor, path) {
  return path === ancestor || path.startsWith(`${ancestor}.`);
}

function normalizeCell(cell) {
  let value = cell.trim().replace(/\\\|/g, "|");
  const code = /^`([^`]*)`$/.exec(value);
  if (code) value = code[1].trim();
  return value;
}

function splitRow(text) {
  let body = text.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|") && !body.endsWith("\\|")) body = body.slice(0, -1);
  return body.split(/(?<!\\)\|/).map(normalizeCell);
}

/** Groups of consecutive `|` lines outside fenced code blocks. */
function findTables(lines) {
  const tables = [];
  let fence = null;
  let current = null;
  lines.forEach((text, index) => {
    const trimmed = text.trim();
    if (fence) {
      if (trimmed.startsWith(fence)) fence = null;
      current = null;
      return;
    }
    const opening = /^(`{3,}|~{3,})/.exec(trimmed);
    if (opening) {
      fence = opening[1];
      current = null;
      return;
    }
    if (trimmed.startsWith("|")) {
      if (!current) {
        current = { start: index + 1, lines: [] };
        tables.push(current);
      }
      current.lines.push({ line: index + 1, text: trimmed });
    } else {
      current = null;
    }
  });
  return tables;
}

/**
 * Reads the register's one pipe table. Returns the header cells, one object
 * per data row (with its 1-based line), and value-free parse problems that
 * lintRegister reports as findings.
 */
export function parseRegister(markdown) {
  const lines = String(markdown).split(/\r?\n/);
  const problems = [];
  const tables = findTables(lines);
  if (tables.length === 0) {
    problems.push(
      finding(
        "table-missing",
        {},
        `no pipe table found; expected one with the columns ${oneOf(REGISTER_COLUMNS)}`,
      ),
    );
    return { columns: [], rows: [], problems };
  }
  if (tables.length > 1) {
    problems.push(
      finding(
        "table-multiple",
        { line: tables[1].start },
        "a second pipe table; the register is exactly one table, so use lists for other prose",
      ),
    );
  }
  // GitHub renders a non-blank line directly after a table as one more row,
  // pipes or not, so a row missing its leading `|` would show in the register
  // while this parser skipped it. `lines` is 0-based, `line` 1-based.
  const after = tables[0].lines.at(-1).line;
  if (after < lines.length && lines[after].trim() !== "") {
    problems.push(
      finding(
        "table-structure",
        { line: after + 1 },
        "a line directly after the table renders as one more row; start every row with | and leave a blank line after the table",
      ),
    );
  }
  const [header, separator, ...body] = tables[0].lines;
  const columns = splitRow(header.text);
  const sameColumns =
    columns.length === REGISTER_COLUMNS.length &&
    columns.every((column, index) => column === REGISTER_COLUMNS[index]);
  if (!sameColumns) {
    problems.push(
      finding(
        "table-columns",
        { line: header.line },
        `the header must be exactly: ${oneOf(REGISTER_COLUMNS)}`,
      ),
    );
    return { columns, rows: [], problems };
  }
  const separatorCells = separator ? splitRow(separator.text) : [];
  if (
    separatorCells.length !== REGISTER_COLUMNS.length ||
    !separatorCells.every((cell) => SEPARATOR_CELL.test(cell))
  ) {
    problems.push(
      finding(
        "table-separator",
        { line: separator?.line ?? header.line },
        "the line after the header must be the --- separator row",
      ),
    );
    return { columns, rows: [], problems };
  }
  const rows = [];
  for (const { line, text } of body) {
    const cells = splitRow(text);
    if (cells.length !== REGISTER_COLUMNS.length) {
      problems.push(
        finding(
          "row-cells",
          { line },
          `a row has exactly ${REGISTER_COLUMNS.length} cells; escape a literal pipe as \\|`,
        ),
      );
      continue;
    }
    const row = { line };
    REGISTER_COLUMNS.forEach((column, index) => {
      row[FIELD_BY_COLUMN[column]] = cells[index];
    });
    rows.push(row);
  }
  return { columns, rows, problems };
}

/** Every contract path as `<collection>.<segments joined by .>`, in contract order. */
export function contractPaths(contracts) {
  return contracts.flatMap((contract) =>
    contract.paths.map((path) =>
      [contract.namespace.collection, ...path.segments].join("."),
    ),
  );
}

/** A field segment as the patterns see it: lowercase, without `_` or `-`. */
export function normalizeSegment(segment) {
  return segment.toLowerCase().replace(/[_-]/g, "");
}

/**
 * The sensitive patterns that tag `path`, after `exemptions`. A `segment`
 * pattern tags the path when any field segment matches it and no exemption
 * lifts that pattern for that segment: a segment exemption naming it, or a
 * path exemption naming the path that ends at it, so the children of an
 * exempted Mixed field are not tagged through it. A path exemption also lifts
 * a `path` pattern, for its exact path only.
 */
export function sensitivePatternsFor(
  path,
  { exemptions = SENSITIVE_PATH_EXEMPTIONS } = {},
) {
  const [collection, ...segments] = path.split(".");
  const normalized = segments.map(normalizeSegment);
  const normalizedPath = [collection, ...normalized].join(".");
  const lifts = (entry, id) => entry.patterns.includes(id);
  return SENSITIVE_PATH_PATTERNS.filter(({ id, scope, pattern }) => {
    if (
      exemptions.some(
        (entry) => lifts(entry, id) && entry.paths?.includes(path),
      )
    ) {
      return false;
    }
    if (scope === "path") return pattern.test(normalizedPath);
    return normalized.some(
      (segment, index) =>
        pattern.test(segment) &&
        !exemptions.some(
          (entry) =>
            lifts(entry, id) &&
            (entry.segments?.includes(segment) ||
              entry.paths?.includes(
                [collection, ...segments.slice(0, index + 1)].join("."),
              )),
        ),
    );
  });
}

/**
 * Reads notice-section6.json: `{ notice: "privacy", source: NOTICE_SOURCE,
 * version: "<major>.<minor>", section: 6, rows: [1, 2, ...] }`, with exactly
 * those keys and the rows strictly ascending integers from 1 to
 * MAX_NOTICE_ROW. Returns `{ version, rows }`, `rows` a Set. Throws on any
 * other shape, without echoing the file's content, so the CLI fails closed.
 */
export function parseNoticeSection6(text) {
  const bad = (what) =>
    new InputError(`${NOTICE_SECTION6_FILE} ${what} (values not echoed)`);
  let data;
  try {
    data = JSON.parse(String(text));
  } catch {
    throw bad("is not valid JSON");
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw bad("is not a JSON object");
  }
  const sortedKeys = (keys) => JSON.stringify([...keys].sort());
  if (sortedKeys(Object.keys(data)) !== sortedKeys(NOTICE_SECTION6_KEYS)) {
    throw bad(`does not have exactly the keys ${oneOf(NOTICE_SECTION6_KEYS)}`);
  }
  if (data.notice !== "privacy") throw bad('has a notice other than "privacy"');
  if (data.source !== NOTICE_SOURCE) {
    throw bad(`has a source other than ${NOTICE_SOURCE}`);
  }
  if (typeof data.version !== "string" || !NOTICE_VERSION.test(data.version)) {
    throw bad('has a version that is not a "<major>.<minor>" string');
  }
  if (data.section !== 6) throw bad("has a section other than 6");
  const { rows } = data;
  const ascending =
    Array.isArray(rows) &&
    rows.length > 0 &&
    rows.every(
      (number, index) =>
        Number.isInteger(number) &&
        number >= 1 &&
        number <= MAX_NOTICE_ROW &&
        (index === 0 || number > rows[index - 1]),
    );
  if (!ascending) {
    throw bad(
      `has rows that are not strictly ascending integers from 1 to ${MAX_NOTICE_ROW}`,
    );
  }
  return { version: data.version, rows: new Set(rows) };
}

/** Plan §3.1: the rows only Counsel may sign. */
function needsCounsel(row) {
  return (
    COUNSEL_DATA_CLASSES.includes(row.dataClass) ||
    COUNSEL_COLLECTIONS.includes(row.path.split(".")[0])
  );
}

function checkRowValues(row, where, { ledgerIds, noticeRows }, findings) {
  const push = (rule, message, extra = {}) =>
    findings.push(finding(rule, { ...where, ...extra }, message));
  if (!SOURCES.includes(row.source)) {
    push("source-enum", `source is not one of ${oneOf(SOURCES)}`, {
      column: "source",
    });
  }
  if (!DATA_CLASSES.includes(row.dataClass)) {
    push("data-class-enum", `data class is not one of ${oneOf(DATA_CLASSES)}`, {
      column: "data class",
    });
  }
  if (!BASIS_FORMS.some((form) => form.test(row.basis))) {
    push(
      "basis-format",
      'basis is not "notice §6 row N", "counsel (#3034)" or "not personal data"',
      { column: "basis" },
    );
  } else if (noticeRows && NOTICE_BASIS.test(row.basis)) {
    const cited = row.basis.match(/\d+/g).slice(1).map(Number);
    if (cited.some((number) => !noticeRows.has(number))) {
      push(
        "basis-row-unknown",
        `basis cites a row the live notice's §6 table does not have (${NOTICE_SECTION6_FILE})`,
        { column: "basis" },
      );
    }
  }
  if (!DECISIONS.includes(row.decision)) {
    push("decision-enum", `decision is not one of ${oneOf(DECISIONS)}`, {
      column: "decision",
    });
  }
  if (!STATUSES.includes(row.status)) {
    push("status-enum", `status is not one of ${oneOf(STATUSES)}`, {
      column: "status",
    });
    return;
  }
  if (row.status === "proposed") {
    for (const [field, column] of SIGNOFF_COLUMNS) {
      if (row[field] !== "") {
        push(
          "proposed-has-signoff",
          `a proposed row leaves ${column} blank until it is signed`,
          { column },
        );
      }
    }
    return;
  }
  if (row.approver === "") {
    push("signed-missing-approver", "a signed row names its approver", {
      column: "approver",
    });
  } else if (!APPROVERS.includes(row.approver)) {
    push("approver-enum", `approver is not one of ${oneOf(APPROVERS)}`, {
      column: "approver",
    });
  } else if (row.approver !== "counsel" && needsCounsel(row)) {
    push(
      "signed-needs-counsel",
      "Counsel signs the national IDs and every legacy MyCashback row, credentials included (plan §3.1)",
      { column: "approver" },
    );
  }
  if (row.basis === OPEN_BASIS) {
    push(
      "signed-basis-open",
      "a signed row's basis is decided: cite the notice row or not personal data, not counsel (#3034)",
      { column: "basis" },
    );
  }
  if (row.ledgerId === "") {
    push(
      "signed-missing-ledger-id",
      "a signed row names the ledger entry that records the approval",
      { column: "ledger id" },
    );
  } else if (!LEDGER_ID.test(row.ledgerId)) {
    push(
      "ledger-id-format",
      "ledger id is an entry name without .md: <YYYY-MM-DD>-<step-id>",
      { column: "ledger id" },
    );
  } else if (ledgerIds && !ledgerIds.has(row.ledgerId)) {
    push(
      "ledger-entry-missing",
      `ledger id names no entry under ${LEDGER_ENTRIES_DIR}`,
      { column: "ledger id" },
    );
  }
  if (row.counts !== "" && !COUNTS.test(row.counts)) {
    push(
      "counts-format",
      "counts are value-free name=N pairs, for example carrying=0, populated=0",
      { column: "counts" },
    );
  }
}

/**
 * Lints a parsed register against the code contracts. `ledgerIds`, when
 * given, is the set of ledger entry names a signed row may cite, and
 * `noticeRows` the set of §6 row numbers a basis may cite (the `rows` of
 * parseNoticeSection6);
 * the CLI always passes both. Returns value-free findings, in register order,
 * then missing required legacy and code rows, then uncovered sensitive paths.
 */
export function lintRegister(
  register,
  contracts,
  { ledgerIds, noticeRows } = {},
) {
  const findings = [...register.problems];
  const paths = [...new Set(contractPaths(contracts))];
  const collections = new Set(
    contracts.map((contract) => contract.namespace.collection),
  );
  const wellFormed = [];
  for (const row of register.rows) {
    const where = { line: row.line };
    if (PATH_SYNTAX.test(row.path)) {
      where.path = row.path;
    } else {
      findings.push(
        finding(
          "path-syntax",
          { ...where, column: "path" },
          "path is <collection>.<segment>[.<segment>...], with * for an array element",
        ),
      );
    }
    checkRowValues(row, where, { ledgerIds, noticeRows }, findings);
    if (where.path === undefined) continue;
    wellFormed.push(row);
    // The same rule as parseDispositionRegister in packages/data-model, so a
    // register that lints clean always exports one the transform can load.
    if (row.decision === "exclude-from-transform" && row.path.endsWith(".*")) {
      findings.push(
        finding(
          "exclude-array-element",
          { ...where, column: "decision" },
          "an exclude-from-transform row cannot name an array element (*): dropping one element would leave a gap in the array's indexes, so exclude the whole array or choose another decision",
        ),
      );
    }
  }

  const kept = [];
  for (const row of wellFormed) {
    const where = { line: row.line, path: row.path };
    const duplicate = kept.find((other) => other.path === row.path);
    if (duplicate) {
      findings.push(
        finding(
          "duplicate-row",
          where,
          `duplicates the row on line ${duplicate.line}`,
        ),
      );
      continue;
    }
    const overlap = kept.find(
      (other) => covers(other.path, row.path) || covers(row.path, other.path),
    );
    if (overlap) {
      findings.push(
        finding(
          "overlapping-rows",
          where,
          `overlaps the row on line ${overlap.line}; a row already covers every path below it`,
        ),
      );
    }
    kept.push(row);

    if (
      row.source === "code" &&
      !paths.some((path) => covers(row.path, path))
    ) {
      findings.push(
        finding(
          "code-row-unmatched",
          where,
          "a code row names a contract path or a prefix of one",
        ),
      );
    }
    if (row.source === "legacy") {
      const [collection] = row.path.split(".");
      if (!collections.has(collection)) {
        findings.push(
          finding(
            "legacy-row-unknown-collection",
            where,
            "a legacy row names a collection that a code contract knows",
          ),
        );
      } else if (
        paths.some((path) => covers(row.path, path) || covers(path, row.path))
      ) {
        findings.push(
          finding(
            "legacy-row-in-code",
            where,
            "a legacy row names a path that no code contract has; this one is in code, so make it a code row",
          ),
        );
      }
    }
  }

  for (const path of REQUIRED_LEGACY_ROWS) {
    if (
      register.rows.some((row) => row.path === path && row.source === "legacy")
    ) {
      continue;
    }
    findings.push(
      finding(
        "legacy-row-missing",
        { path },
        "a required legacy row is missing; no contract path tags it, so only this check keeps it",
      ),
    );
  }

  // Required only while a contract has the path: once the field leaves the
  // schema, code-row-unmatched asks for its row to become a legacy row.
  for (const path of REQUIRED_CODE_ROWS) {
    if (!paths.includes(path)) continue;
    if (wellFormed.some((row) => covers(row.path, path))) continue;
    findings.push(
      finding(
        "code-row-missing",
        { path },
        "a required code row is missing; no pattern tags this path, so only this check keeps its row",
      ),
    );
  }

  for (const path of paths) {
    const hits = sensitivePatternsFor(path);
    if (hits.length === 0) continue;
    if (wellFormed.some((row) => covers(row.path, path))) continue;
    findings.push(
      finding(
        "sensitive-path-unregistered",
        { path },
        `tagged ${hits.map((hit) => hit.id).join(", ")} but no register row covers it`,
      ),
    );
  }
  return findings;
}

/** Reads every `*.json` contract in `dir`, checking only the shape the lint needs. */
export function loadContracts(dir) {
  let files;
  try {
    files = readdirSync(dir)
      .filter((file) => file.endsWith(".json"))
      .sort();
  } catch {
    throw new InputError(
      `cannot read the contracts directory ${CONTRACTS_DIR}`,
    );
  }
  if (files.length === 0) {
    throw new InputError(`no contracts under ${CONTRACTS_DIR}`);
  }
  return files.map((file) => {
    let contract;
    try {
      contract = JSON.parse(readFileSync(join(dir, file), "utf8"));
    } catch {
      throw new InputError(`contract ${file} is not readable JSON`);
    }
    const shaped =
      typeof contract?.namespace?.collection === "string" &&
      contract.namespace.collection !== "" &&
      Array.isArray(contract.paths) &&
      contract.paths.every(
        (path) =>
          Array.isArray(path?.segments) &&
          path.segments.length > 0 &&
          path.segments.every((segment) => typeof segment === "string"),
      );
    if (!shaped) {
      throw new InputError(
        `contract ${file} has no namespace.collection or paths[].segments`,
      );
    }
    return contract;
  });
}

function loadLedgerIds(dir) {
  if (!existsSync(dir)) return new Set();
  return new Set(
    readdirSync(dir)
      .filter((file) => file.endsWith(".md"))
      .map((file) => file.slice(0, -".md".length)),
  );
}

/**
 * The value-free export of a parsed register: each row's path, source, data
 * class, decision and status in register order, and the sensitive patterns
 * (regex source and flags) and exemptions, without their reasons. Basis,
 * approver, counts, ledger id and notes are left out, so nothing a person
 * types into a free-text cell reaches the export.
 */
export function buildExport(register) {
  return {
    version: 1,
    register: REGISTER_FILE,
    rows: register.rows.map(
      ({ path, source, dataClass, decision, status }) => ({
        path,
        source,
        dataClass,
        decision,
        status,
      }),
    ),
    sensitive: {
      patterns: SENSITIVE_PATH_PATTERNS.map(
        ({ id, dataClass, scope, pattern }) => ({
          id,
          dataClass,
          scope,
          regex: pattern.source,
          flags: pattern.flags,
        }),
      ),
      exemptions: SENSITIVE_PATH_EXEMPTIONS.map(
        ({ id, patterns, segments, paths }) => ({
          id,
          patterns: [...patterns],
          ...(segments === undefined ? {} : { segments: [...segments] }),
          ...(paths === undefined ? {} : { paths: [...paths] }),
        }),
      ),
    },
  };
}

/** buildExport as the committed file holds it: 2-space JSON and a newline. */
export function renderExport(register) {
  return `${JSON.stringify(buildExport(register), null, 2)}\n`;
}

/** The committed export's text, or null when there is none. */
function readExport(root) {
  try {
    return readFileSync(join(root, EXPORT_FILE), "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw new InputError(`cannot read the export ${EXPORT_FILE}`);
  }
}

/**
 * Replaces the export in one rename, so a reader never sees half a file. The
 * temporary file sits beside it, on the same filesystem, and is removed if
 * anything fails.
 */
function writeExport(root, text) {
  const target = join(root, EXPORT_FILE);
  const temporary = join(
    dirname(target),
    `.disposition-register.json.${process.pid}.${Date.now()}.tmp`,
  );
  try {
    writeFileSync(temporary, text, { flag: "wx" });
    renameSync(temporary, target);
  } catch {
    rmSync(temporary, { force: true });
    throw new InputError(`cannot write the export ${EXPORT_FILE}`);
  }
}

export function formatFinding(item) {
  const where = [
    item.line === undefined ? null : `line ${item.line}`,
    item.path ?? null,
    item.column === undefined ? null : `(${item.column})`,
  ]
    .filter(Boolean)
    .join(" ");
  return `${TAG} ${where ? `${where}: ` : ""}${item.rule}: ${item.message}`;
}

const USAGE = `Usage: node scripts/migration/disposition-register.mjs [--write-export]

Lints ${REGISTER_FILE} against ${CONTRACTS_DIR}/*.json,
the ledger entries and the live privacy notice's §6 rows in
${NOTICE_SECTION6_FILE}, then checks that ${EXPORT_FILE}
matches the register. --write-export regenerates that file after a clean lint.
Exit 0 clean, 1 a finding, an export the data-model parser refuses or a
stale export, 2 could not verify.
`;

/**
 * The CLI. `parseExport` replaces the data-model parser for tests, so one can
 * prove a refused export stops the check.
 */
export async function main({
  argv = process.argv.slice(2),
  root = REPO_ROOT,
  out = (text) => process.stdout.write(`${text}\n`),
  err = (text) => process.stderr.write(`${text}\n`),
  parseExport = parseDispositionRegister,
} = {}) {
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    out(USAGE.trimEnd());
    return 0;
  }
  const writeExportRequested =
    argv.length === 1 && argv[0] === "--write-export";
  if (argv.length > 0 && !writeExportRequested) {
    err(`${TAG} unknown arguments (values not echoed)`);
    err(USAGE.trimEnd());
    return 2;
  }
  try {
    let text;
    try {
      text = readFileSync(join(root, REGISTER_FILE), "utf8");
    } catch {
      throw new InputError(`cannot read the register ${REGISTER_FILE}`);
    }
    const register = parseRegister(text);
    const contracts = loadContracts(join(root, CONTRACTS_DIR));
    const ledgerIds = loadLedgerIds(join(root, LEDGER_ENTRIES_DIR));
    let section6;
    try {
      section6 = readFileSync(join(root, NOTICE_SECTION6_FILE), "utf8");
    } catch {
      throw new InputError(
        `cannot read the notice §6 rows ${NOTICE_SECTION6_FILE}`,
      );
    }
    const notice = parseNoticeSection6(section6);
    const noticeRows = notice.rows;
    const findings = lintRegister(register, contracts, {
      ledgerIds,
      noticeRows,
    });
    const paths = [...new Set(contractPaths(contracts))];
    const sensitive = paths.filter(
      (path) => sensitivePatternsFor(path).length > 0,
    );
    const exempted = paths.filter(
      (path) =>
        sensitivePatternsFor(path).length === 0 &&
        sensitivePatternsFor(path, { exemptions: [] }).length > 0,
    );
    if (findings.length > 0) {
      for (const item of findings) err(formatFinding(item));
      err(
        `${TAG} ${findings.length} finding(s); every sensitive contract path needs one register row (plan §3.1)`,
      );
      return 1;
    }
    const expected = renderExport(register);
    try {
      parseExport(JSON.parse(expected));
    } catch (error) {
      if (!(error instanceof DispositionRegisterError)) throw error;
      // The parser's message is a code and a list index, never input.
      err(
        formatFinding(
          finding(
            "export-unparseable",
            {},
            `packages/data-model's parseDispositionRegister refuses the export (${error.message}); the lint and the parser disagree, so fix whichever is wrong before regenerating ${EXPORT_FILE}`,
          ),
        ),
      );
      return 1;
    }
    if (writeExportRequested) {
      writeExport(root, expected);
      out(`${TAG} wrote ${EXPORT_FILE}`);
    } else if (readExport(root) !== expected) {
      // The file is never echoed: it could have been edited by hand.
      err(
        formatFinding(
          finding(
            "export-stale",
            {},
            `${EXPORT_FILE} is missing or does not match the register; regenerate it with: ${WRITE_EXPORT_COMMAND}`,
          ),
        ),
      );
      return 1;
    }
    out(
      `${TAG} ${register.rows.length} rows, ${paths.length} contract paths, ${sensitive.length} sensitive paths covered, ${exempted.length} exempted, ${noticeRows.size} §6 rows of privacy notice ${notice.version}`,
    );
    return 0;
  } catch (error) {
    if (error instanceof InputError) {
      err(`${TAG} ${error.message}`);
      return 2;
    }
    // An unexpected error's message could quote input, so only its type is shown.
    err(`${TAG} unexpected ${error?.name ?? "error"} (details not echoed)`);
    return 2;
  }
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
  process.exitCode = await main();
}
