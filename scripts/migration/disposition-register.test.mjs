// Contract for disposition-register.mjs (#3027, plan §3.1 D0.5).
//
// The register decides what happens to every sensitive path before any data
// moves to the target Postgres, so its lint must catch a path nobody
// classified, a row that names nothing, and a row that claims a signature it
// does not have. Every fixture below is synthetic and in memory, except the
// tests that read the committed register and the committed code contracts.
// Nothing touches a database or the network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  APPROVERS,
  DATA_CLASSES,
  DECISIONS,
  NOTICE_SECTION6_KEYS,
  NOTICE_SOURCE,
  REGISTER_COLUMNS,
  REQUIRED_LEGACY_ROWS,
  SENSITIVE_PATH_EXEMPTIONS,
  SENSITIVE_PATH_PATTERNS,
  contractPaths,
  lintRegister,
  loadContracts,
  main,
  parseNoticeSection6,
  parseRegister,
  sensitivePatternsFor,
} from "./disposition-register.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SCRIPT = fileURLToPath(
  new URL("./disposition-register.mjs", import.meta.url),
);
const REGISTER_FILE = join(ROOT, "docs/migration/disposition-register.md");
const CONTRACTS_DIR = join(ROOT, "packages/db/contracts/code");
const SECTION6_FILE = join(ROOT, "docs/migration/notice-section6.json");

const committedRegister = () =>
  parseRegister(readFileSync(REGISTER_FILE, "utf8"));
const committedContracts = () => loadContracts(CONTRACTS_DIR);
const committedSection6 = () =>
  parseNoticeSection6(readFileSync(SECTION6_FILE, "utf8"));
const committedNoticeRows = () => committedSection6().rows;
const rowFor = (register, path) =>
  register.rows.find((row) => row.path === path);
const rules = (findings) => findings.map((finding) => finding.rule);
const tagged = (path) => sensitivePatternsFor(path).length > 0;

// ---------------------------------------------------------------------------
// In-memory fixtures.

const contract = (collection, ...paths) => ({
  namespace: { db: null, collection },
  paths: paths.map((path) => ({ segments: path.split(".") })),
});

const FIXTURE_CONTRACTS = [
  contract("users", "email", "id_password", "consent", "consent.analytics"),
  contract("conversions", "raw", "amount"),
  contract("spend_import_jobs", "payload", "import_hash"),
  contract(
    "withdraws",
    "account_number",
    "payout_correction_previous_account_number",
  ),
  // A counter whose name contains "token" must not need a row.
  contract("metrics", "token_count", "lease_token"),
];

const BLANK_ROW = Object.fromEntries(REGISTER_COLUMNS.map((c) => [c, ""]));

function row(cells) {
  const merged = {
    ...BLANK_ROW,
    source: "code",
    "data class": "raw-payload",
    basis: "counsel (#3034)",
    decision: "keep-restricted",
    status: "proposed",
    ...cells,
  };
  return `| ${REGISTER_COLUMNS.map((column) => merged[column]).join(" | ")} |`;
}

function table(rows, columns = REGISTER_COLUMNS) {
  return [
    `| ${columns.join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
    ...rows,
  ].join("\n");
}

function register(rows, { columns, prose = "Prose about the register." } = {}) {
  return `# Fixture register\n\n${prose}\n\n${table(rows, columns)}\n`;
}

const BASELINE_ROWS = [
  row({
    path: "users.id_card",
    source: "legacy",
    "data class": "national-id",
    decision: "purge-before-migrate",
  }),
  row({
    path: "users.passport",
    source: "legacy",
    "data class": "national-id",
    decision: "purge-before-migrate",
  }),
  row({
    path: "conversions.raw",
    basis: "notice §6 row 2",
  }),
  row({
    path: "spend_import_jobs.payload",
    decision: "exclude-from-transform",
  }),
  row({
    path: "withdraws.account_number",
    "data class": "payout-account",
    basis: "notice §6 row 3",
  }),
  row({
    path: "withdraws.payout_correction_previous_account_number",
    "data class": "payout-account",
    basis: "notice §6 row 3",
  }),
];

const lintFixture = (rows, options) =>
  lintRegister(parseRegister(register(rows)), FIXTURE_CONTRACTS, options);

// ---------------------------------------------------------------------------
// The spec's RED cases, against the committed register and contracts.

test("users.id_card and users.passport are purge-before-migrate", () => {
  const reg = committedRegister();
  for (const path of ["users.id_card", "users.passport"]) {
    const entry = rowFor(reg, path);
    assert.ok(entry, `${path} must have a register row`);
    assert.equal(entry.decision, "purge-before-migrate");
    assert.equal(entry.source, "legacy");
    assert.equal(entry.dataClass, "national-id");
  }
});

test("spend_import_jobs.payload is exclude-from-transform", () => {
  const entry = rowFor(committedRegister(), "spend_import_jobs.payload");
  assert.ok(entry, "spend_import_jobs.payload must have a register row");
  assert.equal(entry.decision, "exclude-from-transform");
  assert.equal(entry.source, "code");
});

test("every contract path tagged sensitive has a register row", () => {
  const contracts = committedContracts();
  const sensitive = contractPaths(contracts).filter(tagged);
  // A broken pattern list must not pass by matching nothing.
  assert.ok(
    sensitive.length >= 20,
    `expected the patterns to tag many contract paths, got ${sensitive.length}`,
  );
  const unregistered = lintRegister(committedRegister(), contracts).filter(
    (finding) => finding.rule === "sensitive-path-unregistered",
  );
  assert.deepEqual(unregistered, []);
});

test("the committed register lints clean against the code contracts", () => {
  assert.deepEqual(
    lintRegister(committedRegister(), committedContracts(), {
      noticeRows: committedNoticeRows(),
    }),
    [],
  );
});

test("web-push subscriptions and the linked wallet have register rows", () => {
  // Review of #3027: `pushdevices.subscription` holds the same endpoint as
  // `pushdevices.token` plus the VAPID auth secret, and `users.address` is
  // the wallet every crypto payout is authorized to.
  const reg = committedRegister();
  const token = rowFor(reg, "pushdevices.token");
  assert.match(token.notes, /Expo token or web-push endpoint/);
  const subscription = rowFor(reg, "pushdevices.subscription");
  assert.ok(subscription, "pushdevices.subscription must have a register row");
  assert.equal(subscription.source, "code");
  assert.ok(["secret", "bearer-token"].includes(subscription.dataClass));
  assert.equal(subscription.basis, token.basis);
  assert.equal(subscription.decision, "keep-restricted");
  for (const path of ["users.address", "user_identities.external_user_id"]) {
    const entry = rowFor(reg, path);
    assert.ok(entry, `${path} must have a register row`);
    assert.equal(entry.source, "code", path);
    assert.equal(entry.dataClass, "payout-account", path);
    assert.match(entry.basis, /^notice §6 rows 1(?:, | and )3$/, path);
    assert.equal(entry.decision, "keep-restricted", path);
  }
});

// The Solana USDC rail (#2986). The member's wallet is the consent signer and
// the only payee, and its canonical USDC token account is derived from that
// wallet, so both are the payout wallet, as are the wallet bound to the
// member and the one the pilot allowlist pins. The vault's token account is
// GoGoCash's, and the FX raw value is the provider's THB per USD rate string.
const SOLANA_MEMBER_WALLET_PATHS = [
  "solana_withdraw_challenges.recipient",
  "solana_withdraw_challenges.recipient_token_account",
  "solana_ata_sponsorships.recipient",
  "solana_ata_sponsorships.recipient_token_account",
  "withdraws.solana_recipient",
  "withdraws.solana_recipient_token_account",
  "solana_wallet_bindings.recipient",
  "solana_allowlist.wallet",
];
const SOLANA_EXEMPT_PATHS = [
  "solana_withdraw_challenges.vault_token_account",
  "withdraws.solana_vault_token_account",
  "solana_rail_state.vault_token_balance_atomic",
  "solana_withdraw_challenges.fx_raw",
  "withdraws.solana_fx_raw",
];

test("the member's Solana wallet and token accounts have register rows", () => {
  const reg = committedRegister();
  for (const path of SOLANA_MEMBER_WALLET_PATHS) {
    const entry = rowFor(reg, path);
    assert.ok(entry, `${path} must have a register row`);
    assert.equal(entry.source, "code", path);
    assert.equal(entry.dataClass, "payout-account", path);
    assert.match(entry.basis, /^notice §6 rows 1(?:, | and )3$/, path);
    assert.equal(entry.decision, "keep-restricted", path);
  }
});

test("a partner chain claim's recipient is registered and kept out of the target", () => {
  // The verifier writes the claim before the partner's user id is resolved
  // to a member, so the wallet can belong to someone with no linked account,
  // whom the member notice does not cover.
  const entry = rowFor(committedRegister(), "partner_chain_claims.recipient");
  assert.ok(entry, "partner_chain_claims.recipient must have a register row");
  assert.equal(entry.source, "code");
  assert.equal(entry.dataClass, "payout-account");
  assert.equal(entry.basis, "counsel (#3034)");
  assert.ok(
    ["purge-before-migrate", "exclude-from-transform"].includes(entry.decision),
    entry.decision,
  );
  assert.match(entry.notes, /linked member/);
});

test("a partner event receipt's external user id is registered without stranding re-attribution", () => {
  // Quarantined receipts keep the partner's user id (a MiniPay wallet) until
  // the user links, so it can identify someone with no linked account.
  // Re-attribution and ingest retries match on it, so purging or excluding it
  // would leave those awards uncredited for good.
  const entry = rowFor(
    committedRegister(),
    "partner_event_receipts.external_user_id",
  );
  assert.ok(entry, "partner_event_receipts.external_user_id must have a row");
  assert.equal(entry.source, "code");
  assert.equal(entry.dataClass, "payout-account");
  assert.equal(entry.basis, "counsel (#3034)");
  assert.ok(
    ["hmac", "keep-restricted"].includes(entry.decision),
    entry.decision,
  );
  assert.match(entry.notes, /[Rr]e-attribution/);
});

test("the issue's pre-filled rows carry one of the issue's decisions", () => {
  // Open choices stay open: decision 4 (#3036) picks purge or exclude for the
  // legacy credentials, so either passes; signing a row must not break this.
  const reg = committedRegister();
  const purgeOrExclude = ["purge-before-migrate", "exclude-from-transform"];
  const allowed = {
    "usermycashbacks.withdrawalPassword": purgeOrExclude,
    "usermycashbacks.buyerToken": purgeOrExclude,
    "conversions.raw": ["keep-restricted"],
    "withdraws.account_number": ["keep-restricted"],
    "withdraws.account_name": ["keep-restricted"],
    "withdraws.bank_name": ["keep-restricted"],
    "withdraws.payout_correction_previous_account_number": ["keep-restricted"],
    "withdraws.payout_correction_previous_account_name": ["keep-restricted"],
    "withdraws.payout_correction_previous_bank_name": ["keep-restricted"],
    "gogosense_detection_events.package_name": ["keep"],
    "gogosense_detection_events.url": ["keep"],
    "gogosense_detection_events.notification_text": ["keep"],
  };
  for (const [path, decisions] of Object.entries(allowed)) {
    const entry = rowFor(reg, path);
    assert.ok(entry, `${path} must have a register row`);
    assert.ok(decisions.includes(entry.decision), path);
    if (path.startsWith("withdraws.")) {
      // The 5-year payout basis (notice §6 row 3).
      assert.equal(entry.basis, "notice §6 row 3", path);
    }
  }
});

// ---------------------------------------------------------------------------
// Parsing.

test("parseRegister reads the one pipe table and keeps line numbers", () => {
  const text = register(BASELINE_ROWS);
  const parsed = parseRegister(text);
  assert.deepEqual(parsed.problems, []);
  assert.equal(parsed.rows.length, BASELINE_ROWS.length);
  const first = parsed.rows[0];
  assert.equal(first.path, "users.id_card");
  assert.equal(first.source, "legacy");
  assert.equal(first.dataClass, "national-id");
  assert.equal(first.ledgerId, "");
  assert.equal(text.split("\n")[first.line - 1], BASELINE_ROWS[0]);
});

test("parseRegister strips code spans and ignores fenced examples", () => {
  const prose = [
    "An example row, which is not part of the register:",
    "",
    "```text",
    "| a | b |",
    "```",
  ].join("\n");
  const parsed = parseRegister(
    register(
      [
        row({
          path: "`conversions.raw`",
          decision: "`keep-restricted`",
          notes: "trim is open \\| see #3027",
        }),
      ],
      { prose },
    ),
  );
  assert.deepEqual(parsed.problems, []);
  assert.equal(parsed.rows[0].path, "conversions.raw");
  assert.equal(parsed.rows[0].decision, "keep-restricted");
  assert.equal(parsed.rows[0].notes, "trim is open | see #3027");
});

// ---------------------------------------------------------------------------
// Mutation cases: each one breaks a clean in-memory register in one way.

test("the baseline fixture register lints clean", () => {
  // Also proves the patterns skip `token_count`, `lease_token`,
  // `users.id_password` and `users.email`, none of which has a row.
  assert.deepEqual(lintFixture(BASELINE_ROWS), []);
});

test("a missing row for a sensitive contract path is a finding", () => {
  const rows = BASELINE_ROWS.filter((r) => !r.includes("spend_import_jobs"));
  const findings = lintFixture(rows);
  assert.deepEqual(rules(findings), ["sensitive-path-unregistered"]);
  assert.equal(findings[0].path, "spend_import_jobs.payload");
});

test("a row covers every path below it", () => {
  const contracts = [
    ...FIXTURE_CONTRACTS,
    contract("conversions", "raw.network", "raw.payload"),
  ];
  const findings = lintRegister(
    parseRegister(register(BASELINE_ROWS)),
    contracts,
  );
  assert.deepEqual(findings, []);
});

test("a bad enum is a finding that never echoes the cell", () => {
  const canary = "canary-decision-7f3a";
  const findings = lintFixture([
    ...BASELINE_ROWS.slice(1),
    row({
      path: "users.id_card",
      source: "legacy",
      "data class": "national-id",
      decision: canary,
    }),
  ]);
  assert.deepEqual(rules(findings), ["decision-enum"]);
  assert.equal(findings[0].path, "users.id_card");
  assert.ok(!JSON.stringify(findings).includes(canary));
});

test("source, status and data class enums are checked too", () => {
  const findings = lintFixture([
    ...BASELINE_ROWS.slice(1),
    row({
      path: "users.id_card",
      source: "archive",
      "data class": "secretish",
      decision: "purge-before-migrate",
      status: "approved",
    }),
  ]);
  // A users.id_card row that is not `legacy` also leaves the required
  // legacy row missing.
  assert.deepEqual(rules(findings).sort(), [
    "data-class-enum",
    "legacy-row-missing",
    "source-enum",
    "status-enum",
  ]);
});

test("a basis that is neither a notice row nor counsel is a finding", () => {
  const findings = lintFixture([
    ...BASELINE_ROWS.slice(1),
    row({
      path: "users.id_card",
      source: "legacy",
      "data class": "national-id",
      decision: "purge-before-migrate",
      basis: "probably fine",
    }),
  ]);
  assert.deepEqual(rules(findings), ["basis-format"]);
});

test("a signed row without an approver is a finding", () => {
  const findings = lintFixture(
    [
      ...BASELINE_ROWS.slice(1),
      row({
        path: "users.id_card",
        source: "legacy",
        "data class": "national-id",
        decision: "purge-before-migrate",
        basis: "notice §6 row 4",
        status: "signed",
        counts: "carrying=0",
        "ledger id": "2026-10-05-purge-identity-documents",
      }),
    ],
    { ledgerIds: new Set(["2026-10-05-purge-identity-documents"]) },
  );
  assert.deepEqual(rules(findings), ["signed-missing-approver"]);
});

test("a signed row needs a ledger id that names a real ledger entry", () => {
  const signed = (ledgerId) =>
    row({
      path: "users.id_card",
      source: "legacy",
      "data class": "national-id",
      decision: "purge-before-migrate",
      basis: "notice §6 row 4",
      status: "signed",
      approver: "counsel",
      "ledger id": ledgerId,
    });
  const ledgerIds = new Set(["2026-10-05-purge-identity-documents"]);
  assert.deepEqual(
    rules(lintFixture([...BASELINE_ROWS.slice(1), signed("")], { ledgerIds })),
    ["signed-missing-ledger-id"],
  );
  assert.deepEqual(
    rules(
      lintFixture([...BASELINE_ROWS.slice(1), signed("PR 3027")], {
        ledgerIds,
      }),
    ),
    ["ledger-id-format"],
  );
  assert.deepEqual(
    rules(
      lintFixture(
        [...BASELINE_ROWS.slice(1), signed("2026-10-06-purge-other")],
        { ledgerIds },
      ),
    ),
    ["ledger-entry-missing"],
  );
  assert.deepEqual(
    lintFixture(
      [
        ...BASELINE_ROWS.slice(1),
        signed("2026-10-05-purge-identity-documents"),
      ],
      { ledgerIds },
    ),
    [],
  );
});

test("a signed row's approver and counts are checked", () => {
  const findings = lintFixture(
    [
      ...BASELINE_ROWS.slice(1),
      row({
        path: "users.id_card",
        source: "legacy",
        "data class": "national-id",
        decision: "purge-before-migrate",
        basis: "notice §6 row 4",
        status: "signed",
        approver: "somebody",
        counts: "about a thousand",
        "ledger id": "2026-10-05-purge-identity-documents",
      }),
    ],
    { ledgerIds: new Set(["2026-10-05-purge-identity-documents"]) },
  );
  assert.deepEqual(rules(findings).sort(), ["approver-enum", "counts-format"]);
});

test("a signed national-ID or legacy MyCashback credential row needs counsel", () => {
  // Plan §3.1: Counsel signs the national IDs and the legacy credentials.
  const LEDGER = "2026-10-05-purge-identity-documents";
  const contracts = [
    ...FIXTURE_CONTRACTS,
    contract("usermycashbacks", "buyerToken", "withdrawalPassword"),
  ];
  const credentialRows = (approver) => [
    row({
      path: "usermycashbacks.buyerToken",
      "data class": "bearer-token",
      decision: "purge-before-migrate",
      basis: "notice §6 row 1",
      status: "signed",
      approver,
      "ledger id": LEDGER,
    }),
    row({
      path: "usermycashbacks.withdrawalPassword",
      "data class": "password",
      decision: "purge-before-migrate",
      basis: "notice §6 row 1",
      status: "signed",
      approver,
      "ledger id": LEDGER,
    }),
  ];
  const nationalId = (approver) =>
    row({
      path: "users.id_card",
      source: "legacy",
      "data class": "national-id",
      decision: "purge-before-migrate",
      basis: "notice §6 row 4",
      status: "signed",
      approver,
      "ledger id": LEDGER,
    });
  const lint = (rows) =>
    lintRegister(parseRegister(register(rows)), contracts, {
      ledgerIds: new Set([LEDGER]),
    });
  const founder = lint([
    ...BASELINE_ROWS.slice(1),
    nationalId("founder"),
    ...credentialRows("founder"),
  ]);
  assert.deepEqual(rules(founder), [
    "signed-needs-counsel",
    "signed-needs-counsel",
    "signed-needs-counsel",
  ]);
  assert.deepEqual(founder.map((f) => f.path).sort(), [
    "usermycashbacks.buyerToken",
    "usermycashbacks.withdrawalPassword",
    "users.id_card",
  ]);
  assert.deepEqual(
    lint([
      ...BASELINE_ROWS.slice(1),
      nationalId("counsel"),
      ...credentialRows("counsel"),
    ]),
    [],
  );
});

test("a signed row whose basis is still counsel (#3034) is a finding", () => {
  // The basis is what counsel decides; a signature over an open basis is not
  // a decision.
  const findings = lintFixture(
    [
      ...BASELINE_ROWS.slice(1),
      row({
        path: "users.id_card",
        source: "legacy",
        "data class": "national-id",
        decision: "purge-before-migrate",
        basis: "counsel (#3034)",
        status: "signed",
        approver: "counsel",
        "ledger id": "2026-10-05-purge-identity-documents",
      }),
    ],
    { ledgerIds: new Set(["2026-10-05-purge-identity-documents"]) },
  );
  assert.deepEqual(rules(findings), ["signed-basis-open"]);
  assert.equal(findings[0].column, "basis");
});

// The app test privacy-notice-section6-register.test.ts proves the committed
// file equals the rendered live notice; these tests prove the lint reads it
// strictly.
test("the live notice's §6 rows are read from notice-section6.json", () => {
  const { version, rows } = committedSection6();
  assert.match(version, /^\d+\.\d+$/);
  assert.ok(rows instanceof Set);
  // Numbered 1..N with no gap, and the live notice has at least row 14.
  const numbers = [...rows];
  assert.deepEqual(
    numbers,
    numbers.map((_, index) => index + 1),
  );
  assert.ok(numbers.at(-1) >= 14, `expected at least 14 §6 rows`);
});

test("notice-section6.json is read strictly, never echoing its content", () => {
  const valid = {
    notice: "privacy",
    source: NOTICE_SOURCE,
    version: "3.2",
    section: 6,
    rows: [1, 2, 3],
  };
  assert.deepEqual(NOTICE_SECTION6_KEYS, Object.keys(valid));
  const parsed = parseNoticeSection6(JSON.stringify(valid));
  assert.equal(parsed.version, "3.2");
  assert.deepEqual([...parsed.rows], [1, 2, 3]);
  const without = (key) => {
    const copy = { ...valid };
    delete copy[key];
    return copy;
  };
  const canary = "canary-notice-7f1e";
  for (const [label, text] of [
    ["not JSON", `{ "notice": "${canary}"`],
    ["an array", JSON.stringify([valid])],
    ["null", "null"],
    ["missing rows", JSON.stringify(without("rows"))],
    ["missing version", JSON.stringify(without("version"))],
    ["an extra key", JSON.stringify({ ...valid, [canary]: 1 })],
    ["another notice", JSON.stringify({ ...valid, notice: canary })],
    ["another source", JSON.stringify({ ...valid, source: canary })],
    ["a numeric version", JSON.stringify({ ...valid, version: 3.2 })],
    ["a one-part version", JSON.stringify({ ...valid, version: "3" })],
    ["another section", JSON.stringify({ ...valid, section: 7 })],
    ["no rows", JSON.stringify({ ...valid, rows: [] })],
    ["rows not an array", JSON.stringify({ ...valid, rows: "1-3" })],
    ["a row of 0", JSON.stringify({ ...valid, rows: [0, 1] })],
    ["a three-digit row", JSON.stringify({ ...valid, rows: [1, 100] })],
    ["a fractional row", JSON.stringify({ ...valid, rows: [1, 1.5] })],
    ["a string row", JSON.stringify({ ...valid, rows: [1, "2"] })],
    ["a duplicate row", JSON.stringify({ ...valid, rows: [1, 2, 2] })],
    ["descending rows", JSON.stringify({ ...valid, rows: [2, 1] })],
  ]) {
    assert.throws(
      () => parseNoticeSection6(text),
      (error) => {
        assert.match(error.message, /notice-section6\.json/, label);
        assert.ok(!error.message.includes(canary), label);
        return true;
      },
      label,
    );
  }
});

test("a basis citing a §6 row the notice does not have is a finding", () => {
  const noticeRows = new Set([1, 2, 3, 4]);
  const withBasis = (basis) =>
    lintFixture(
      [
        ...BASELINE_ROWS.filter((r) => !r.includes("| conversions.raw |")),
        row({ path: "conversions.raw", basis }),
      ],
      { noticeRows },
    );
  assert.deepEqual(rules(withBasis("notice §6 row 14")), ["basis-row-unknown"]);
  assert.deepEqual(rules(withBasis("notice §6 rows 1, 99")), [
    "basis-row-unknown",
  ]);
  assert.deepEqual(rules(withBasis("notice §6 row 0")), ["basis-row-unknown"]);
  assert.deepEqual(withBasis("notice §6 rows 1 and 3"), []);
});

test("the committed register cites only §6 rows the notice has", () => {
  const unknown = lintRegister(committedRegister(), committedContracts(), {
    noticeRows: committedNoticeRows(),
  }).filter((finding) => finding.rule === "basis-row-unknown");
  assert.deepEqual(unknown, []);
});

// Members read the live notice (currentPrivacyNoticeMarkdown, 3.2), which
// adds §6 row 14 for legacy MyCashBack to the 3.0 base. A basis citing it is
// valid, so the lint must take its rows from the live notice, not the base.
test("a basis citing the live notice's §6 row 14 is accepted", () => {
  const findings = lintFixture(
    [
      ...BASELINE_ROWS.filter((r) => !r.includes("| conversions.raw |")),
      row({ path: "conversions.raw", basis: "notice §6 row 14" }),
    ],
    { noticeRows: committedNoticeRows() },
  );
  assert.deepEqual(rules(findings), []);
});

test("the legacy national-ID rows are required", () => {
  assert.deepEqual(REQUIRED_LEGACY_ROWS, ["users.id_card", "users.passport"]);
  const without = BASELINE_ROWS.filter((r) => !r.includes("users.passport"));
  const findings = lintFixture(without);
  assert.deepEqual(rules(findings), ["legacy-row-missing"]);
  assert.equal(findings[0].path, "users.passport");
  // A row of that path that is not a legacy row does not count.
  const asCode = lintFixture([
    ...without,
    row({
      path: "users.passport",
      "data class": "national-id",
      decision: "purge-before-migrate",
    }),
  ]);
  assert.ok(rules(asCode).includes("legacy-row-missing"));
});

test("a line directly after the table is a table-structure finding", () => {
  // GitHub renders a line directly after a table as one more row, so a row
  // without its leading pipe would show in the register but escape the lint.
  const unpiped =
    "conversions.amount | code | raw-payload | counsel (#3034) | keep | proposed |  |  |  |  |";
  const text = `${register(BASELINE_ROWS)}${unpiped}\n`;
  const findings = lintRegister(parseRegister(text), FIXTURE_CONTRACTS);
  assert.deepEqual(rules(findings), ["table-structure"]);
  assert.equal(findings[0].line, text.split("\n").indexOf(unpiped) + 1);
  // After a blank line it is prose, not a row.
  assert.deepEqual(
    lintRegister(
      parseRegister(`${register(BASELINE_ROWS)}\nA note | with a pipe.\n`),
      FIXTURE_CONTRACTS,
    ),
    [],
  );
});

test("a proposed row with sign-off columns filled is a finding", () => {
  const canary = "canary-approver-91c2";
  const findings = lintFixture([
    ...BASELINE_ROWS.slice(1),
    row({
      path: "users.id_card",
      source: "legacy",
      "data class": "national-id",
      decision: "purge-before-migrate",
      approver: canary,
      counts: "carrying=3",
      "ledger id": "2026-10-05-purge-identity-documents",
    }),
  ]);
  assert.deepEqual(rules(findings), [
    "proposed-has-signoff",
    "proposed-has-signoff",
    "proposed-has-signoff",
  ]);
  assert.deepEqual(findings.map((f) => f.column).sort(), [
    "approver",
    "counts",
    "ledger id",
  ]);
  assert.ok(!JSON.stringify(findings).includes(canary));
});

test("a legacy row that is in the code contracts is a finding", () => {
  for (const path of ["users.email", "users.consent", "users.consent.extra"]) {
    const findings = lintFixture([
      ...BASELINE_ROWS,
      row({ path, source: "legacy", "data class": "national-id" }),
    ]);
    assert.deepEqual(rules(findings), ["legacy-row-in-code"], path);
  }
});

test("a legacy row for a collection no contract knows is a finding", () => {
  const findings = lintFixture([
    ...BASELINE_ROWS,
    row({
      path: "user.passport",
      source: "legacy",
      "data class": "national-id",
    }),
  ]);
  assert.deepEqual(rules(findings), ["legacy-row-unknown-collection"]);
});

test("a code row that matches no contract path is a finding", () => {
  const findings = lintFixture([
    ...BASELINE_ROWS,
    row({ path: "conversions.rawx" }),
  ]);
  assert.deepEqual(rules(findings), ["code-row-unmatched"]);
  assert.equal(findings[0].path, "conversions.rawx");
});

test("a code row may name a prefix of contract paths", () => {
  const contracts = [
    ...FIXTURE_CONTRACTS,
    contract("partner_credentials", "secrets.hmac", "secrets.salt"),
  ];
  const findings = lintRegister(
    parseRegister(
      register([
        ...BASELINE_ROWS,
        row({
          path: "partner_credentials.secrets",
          "data class": "secret",
          basis: "not personal data",
        }),
      ]),
    ),
    contracts,
  );
  assert.deepEqual(findings, []);
});

test("a duplicate row is a finding", () => {
  const raw = BASELINE_ROWS.find((r) => r.includes("| conversions.raw |"));
  const findings = lintFixture([...BASELINE_ROWS, raw]);
  assert.deepEqual(rules(findings), ["duplicate-row"]);
  assert.equal(findings[0].path, "conversions.raw");
});

test("an overlapping row is a finding", () => {
  const contracts = [
    ...FIXTURE_CONTRACTS,
    contract("conversions", "raw.network"),
  ];
  const findings = lintRegister(
    parseRegister(
      register([...BASELINE_ROWS, row({ path: "conversions.raw.network" })]),
    ),
    contracts,
  );
  assert.deepEqual(rules(findings), ["overlapping-rows"]);
  assert.equal(findings[0].path, "conversions.raw.network");
});

test("an invalid path is a finding that never echoes the cell", () => {
  const canary = "1234567890123";
  const findings = lintFixture([
    ...BASELINE_ROWS,
    row({ path: `users.id_card=${canary}`, source: "legacy" }),
  ]);
  assert.deepEqual(rules(findings), ["path-syntax"]);
  assert.equal(findings[0].path, undefined);
  assert.ok(!JSON.stringify(findings).includes(canary));
});

test("the table must have exactly the register columns", () => {
  const columns = REGISTER_COLUMNS.filter((c) => c !== "ledger id");
  const findings = lintRegister(
    parseRegister(register([], { columns })),
    FIXTURE_CONTRACTS,
  );
  assert.equal(findings[0].rule, "table-columns");
});

test("a register with no table or two tables is a finding", () => {
  assert.deepEqual(
    rules(lintRegister(parseRegister("# Empty\n\nNo table.\n"), [])),
    // With no rows, the required legacy rows are missing too.
    ["table-missing", "legacy-row-missing", "legacy-row-missing"],
  );
  const two = `${register(BASELINE_ROWS)}\n${table([])}\n`;
  assert.ok(
    rules(lintRegister(parseRegister(two), FIXTURE_CONTRACTS)).includes(
      "table-multiple",
    ),
  );
});

test("a row with the wrong number of cells is a finding", () => {
  const findings = lintFixture([
    ...BASELINE_ROWS,
    "| conversions.amount | code | raw-payload |",
  ]);
  assert.deepEqual(rules(findings), ["row-cells"]);
});

// ---------------------------------------------------------------------------
// The sensitive patterns: each one justified, none matching known counters.

test("every sensitive pattern has an id, a data class and a one-line reason", () => {
  assert.ok(SENSITIVE_PATH_PATTERNS.length >= 6);
  const ids = new Set();
  for (const entry of SENSITIVE_PATH_PATTERNS) {
    assert.match(entry.id, /^[a-z][a-z-]*$/);
    assert.ok(!ids.has(entry.id), `duplicate pattern id ${entry.id}`);
    ids.add(entry.id);
    assert.ok(DATA_CLASSES.includes(entry.dataClass), entry.id);
    assert.ok(entry.pattern instanceof RegExp, entry.id);
    assert.ok(!entry.pattern.global && !entry.pattern.sticky, entry.id);
    assert.equal(typeof entry.reason, "string");
    assert.ok(entry.reason.length > 20, entry.id);
    assert.ok(!entry.reason.includes("\n"), entry.id);
  }
});

const SENSITIVE = [
  "users.id_card",
  "users.passport",
  "sponsor_accounts.tax_id",
  "useradmins.password",
  "usermycashbacks.withdrawalPassword",
  "partner_credentials.secret_hash",
  "partner_credentials.hmac_secret_encrypted",
  "emailotpverifications.otpHash",
  "admintokens.tokenHash",
  "admin_invite_states.activeTokenHash",
  "mobileauthhandoffs.code_hash",
  "usermycashbacks.buyerToken",
  "pushdevices.token",
  "withdraws.account_number",
  "withdraws.payout_correction_previous_bank_name",
  "withdrawmethods.account_no",
  "withdrawmethods.bank_code",
  "withdraws.address",
  "users.address",
  "user_identities.external_user_id",
  "pushdevices.subscription",
  "admin_money_operations.preview_token",
  "withdraws.slip_file",
  "conversions.raw",
  "spend_import_jobs.payload",
  "quest_conversion_quarantine.authoritative_payload",
  "gogosense_detection_events.notification_text",
  "gogosense_screenshot_jobs.extracted_text",
];

const NOT_SENSITIVE = [
  "metrics.token_count",
  "analytics_outbox.lease_token",
  "brands.logo_asset.owner_attempt_token",
  "usermycashbacks.flags.hasRequestTNGDToken",
  "partner_apps.chain_config.token_allowlist",
  "partner_chain_claims.token_address",
  "users.id_password",
  "users.session_version",
  "admin_money_operation_previews.state_hash",
  "affiliate_product_imports.partner_payload_hash",
  "involve_shops.commissionRateRaw",
  "analytics_outbox.payload",
  "push_outbox.payload",
  "sponsor_invoices.promptpay_ref",
  "conversions.provider_account",
  "usermycashbacks.address",
  "users.legal_address",
  "commerce_orders.shipping_address",
  "siwenonces.address",
  "user_identities.provider",
  "brands.logo_asset.url",
  "gogosense_activation_events.deeplink",
  "play_integrity_challenges.nonce_hash",
  "admin_refresh_chains.current_jti",
  "telegramauthreplays.signature_digest",
  "withdraws.authorization_signature",
  "mobileauthhandoffs.code_challenge",
];

test("the sensitive patterns tag the paths they are meant to", () => {
  for (const path of SENSITIVE) {
    assert.ok(tagged(path), `${path} should be tagged sensitive`);
  }
});

test("the sensitive patterns skip counters, fencing tokens and hashes", () => {
  for (const path of NOT_SENSITIVE) {
    const [hit] = sensitivePatternsFor(path);
    assert.equal(hit, undefined, `${path} should not be tagged (${hit?.id})`);
  }
});

test("a member's Solana recipient wallet and token account are tagged payout-account", () => {
  for (const path of SOLANA_MEMBER_WALLET_PATHS) {
    const hits = sensitivePatternsFor(path);
    assert.ok(
      hits.some(
        ({ id, dataClass }) =>
          id === "payout-wallet" && dataClass === "payout-account",
      ),
      `${path} should be tagged payout-account (got ${hits.map(({ id }) => id)})`,
    );
  }
  // The wallet a partner claims a chain transfer was sent to, and the
  // partner's user id a receipt keeps, which for MiniPay is the wallet.
  for (const path of [
    "partner_chain_claims.recipient",
    "partner_event_receipts.external_user_id",
  ]) {
    assert.deepEqual(
      sensitivePatternsFor(path).map(
        ({ id, dataClass }) => `${id}/${dataClass}`,
      ),
      ["payout-wallet/payout-account"],
      path,
    );
  }
  // The pattern names the member's fields in those collections only: the
  // vault, its token account and the receipt PDA are GoGoCash's, and a
  // recipient elsewhere is not the Solana payee.
  for (const path of [
    "solana_withdraw_challenges.vault",
    "solana_withdraw_challenges.vault_token_account",
    "withdraws.solana_vault",
    "withdraws.solana_vault_token_account",
    "withdraws.solana_receipt_address",
    "opsalertdeliveries.recipient",
    "solana_allowlist.added_by",
    "partner_chain_claims.token_address",
  ]) {
    const ids = sensitivePatternsFor(path, { exemptions: [] }).map(
      ({ id }) => id,
    );
    assert.ok(!ids.includes("payout-wallet"), `${path} is not a payout wallet`);
  }
});

test("GoGoCash's Solana vault token account and the FX rate string are exempt", () => {
  for (const path of SOLANA_EXEMPT_PATHS) {
    // Tagged without the exemptions, so each entry is load-bearing.
    assert.ok(
      sensitivePatternsFor(path, { exemptions: [] }).length > 0,
      `${path} should be tagged before exemptions`,
    );
    const [hit] = sensitivePatternsFor(path);
    assert.equal(hit, undefined, `${path} should be exempt (${hit?.id})`);
  }
  // The exemptions name exact paths: the same field elsewhere is still tagged.
  assert.ok(tagged("fixture.vault_token_account"));
  assert.ok(tagged("fixture.solana_fx_raw"));
});

test("a camelCase or kebab-case spelling of a tagged name is tagged too", () => {
  // Review of #3027: exact-name patterns failed open for a new spelling.
  for (const path of [
    "usermycashbacks.buyer_token",
    "usermycashbacks.BuyerToken",
    "usermycashbacks.withdrawal_password",
    "users.idCard",
    "users.IdCard",
    "users.passportNo",
    "sponsor_accounts.taxId",
    "partner_credentials.secretHash",
    "admintokens.token_hash",
    "emailotpverifications.otp_hash",
    "withdraws.accountNumber",
    "withdraws.bank-account",
    "withdrawmethods.accountNo",
    "withdraws.slipFile",
    "conversions.rawBody",
    "spend_import_jobs.uploadPayload",
    "partners.apiKey",
    "partners.API-KEY",
  ]) {
    assert.ok(tagged(path), `${path} should be tagged sensitive`);
  }
});

test("a new snake_case credential or identity name is tagged", () => {
  for (const path of [
    "line_channels.channel_access_token",
    "partners.provider_api_key",
    "partners.webhook_signing_secret",
    "users.refresh_token_value",
    "treasury_wallets.wallet_private_key",
    "treasury_wallets.seed_phrase",
    "treasury_wallets.mnemonic",
    "kyc_checks.national_id_number",
    "kyc_checks.citizen_id",
    "kyc_checks.id_card_image",
    "payout_accounts.bank_account_no",
    "payout_accounts.iban",
    "webhook_receipts.raw_body",
    "webhook_receipts.request_payload",
    "useradmins.new_password",
  ]) {
    assert.ok(tagged(path), `${path} should be tagged sensitive`);
  }
});

test("every exemption names its patterns, its names and a one-line reason", () => {
  const exemptions = SENSITIVE_PATH_EXEMPTIONS;
  assert.ok(Array.isArray(exemptions) && exemptions.length > 0);
  const patternIds = new Set(SENSITIVE_PATH_PATTERNS.map(({ id }) => id));
  const ids = new Set();
  for (const entry of exemptions) {
    assert.match(entry.id, /^[a-z][a-z-]*$/);
    assert.ok(!ids.has(entry.id), `duplicate exemption id ${entry.id}`);
    ids.add(entry.id);
    assert.ok(entry.patterns.length > 0, entry.id);
    for (const id of entry.patterns) assert.ok(patternIds.has(id), entry.id);
    const names = [...(entry.segments ?? []), ...(entry.paths ?? [])];
    assert.ok(names.length > 0, entry.id);
    assert.ok(!(entry.segments && entry.paths), `${entry.id}: one kind only`);
    for (const segment of entry.segments ?? []) {
      // Exemptions name normalised segments: lowercase, no `_` or `-`.
      assert.match(segment, /^[a-z0-9]+$/, entry.id);
    }
    assert.equal(typeof entry.reason, "string");
    assert.ok(entry.reason.length > 20, entry.id);
    assert.ok(!entry.reason.includes("\n"), entry.id);
  }
});

test("each exemption is honoured, and only for its own patterns", () => {
  const none = { exemptions: [] };
  for (const entry of SENSITIVE_PATH_EXEMPTIONS) {
    const paths = [
      ...(entry.paths ?? []),
      ...(entry.segments ?? []).map((segment) => `fixture.${segment}`),
    ];
    for (const path of paths) {
      // Without the list the name is tagged, so the entry is not dead weight.
      const unexempted = sensitivePatternsFor(path, none).map(({ id }) => id);
      assert.ok(
        entry.patterns.some((id) => unexempted.includes(id)),
        `${entry.id}: ${path} would not be tagged by ${entry.patterns}`,
      );
      // With it, none of the exempted patterns tags the name.
      const hits = sensitivePatternsFor(path).map(({ id }) => id);
      for (const id of entry.patterns) {
        assert.ok(!hits.includes(id), `${entry.id}: ${path} still ${id}`);
      }
    }
  }
  // An exemption lifts only the patterns it names.
  const fencing = [
    {
      id: "fixture",
      patterns: ["bearer-token"],
      segments: ["secrettoken"],
      reason: "a fixture exemption for the bearer-token pattern only",
    },
  ];
  assert.deepEqual(
    sensitivePatternsFor("fixture.secret_token", {
      exemptions: fencing,
    }).map(({ id }) => id),
    ["secret"],
  );
  // A segment exemption is per segment: a sensitive child is still tagged.
  assert.ok(tagged("fixture.lease_token.api_key"));
});

test("the enums are the plan's", () => {
  assert.deepEqual(DECISIONS, [
    "keep",
    "keep-restricted",
    "purge-before-migrate",
    "exclude-from-transform",
    "hmac",
  ]);
  assert.deepEqual(APPROVERS, ["founder", "counsel"]);
  assert.deepEqual(REGISTER_COLUMNS, [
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
  ]);
});

// ---------------------------------------------------------------------------
// The CLI.

test("the CLI passes on the committed register and contracts", () => {
  const run = spawnSync(process.execPath, [SCRIPT], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /\d+ rows, \d+ contract paths, \d+ sensitive/);
});

// notice-section6.json's shape. Its notice has §6 rows 1 to 3, so a register
// citing row 4 fails.
const FIXTURE_SECTION6 = `${JSON.stringify({
  notice: "privacy",
  source: NOTICE_SOURCE,
  version: "9.9",
  section: 6,
  rows: [1, 2, 3],
})}\n`;

function fixtureRoot({
  registerText,
  contracts = FIXTURE_CONTRACTS,
  section6 = FIXTURE_SECTION6,
}) {
  const dir = mkdtempSync(join(tmpdir(), "disposition-register-"));
  mkdirSync(join(dir, "docs/migration/ledger/entries"), { recursive: true });
  mkdirSync(join(dir, "packages/db/contracts/code"), { recursive: true });
  if (section6 !== null) {
    writeFileSync(join(dir, "docs/migration/notice-section6.json"), section6);
  }
  if (registerText !== undefined) {
    writeFileSync(
      join(dir, "docs/migration/disposition-register.md"),
      registerText,
    );
  }
  for (const item of contracts) {
    writeFileSync(
      join(dir, `packages/db/contracts/code/${item.namespace.collection}.json`),
      JSON.stringify(item),
    );
  }
  return dir;
}

function capture() {
  const lines = { out: [], err: [] };
  return {
    lines,
    out: (text) => lines.out.push(text),
    err: (text) => lines.err.push(text),
  };
}

test("the CLI exits 1 on a finding and never prints a cell value", async () => {
  const canary = "canary-note-55d0";
  const dir = fixtureRoot({
    registerText: register([
      ...BASELINE_ROWS.slice(1),
      row({
        path: "users.id_card",
        source: "legacy",
        "data class": "national-id",
        decision: "shred",
        approver: canary,
        notes: canary,
      }),
    ]),
  });
  try {
    const io = capture();
    const code = await main({ argv: [], root: dir, ...io });
    assert.equal(code, 1);
    const printed = [...io.lines.out, ...io.lines.err].join("\n");
    assert.match(printed, /decision-enum/);
    assert.match(printed, /proposed-has-signoff/);
    assert.ok(!printed.includes(canary));
    assert.ok(!printed.includes("shred"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the CLI checks a cited §6 row against notice-section6.json", async () => {
  const withBasis = (basis) =>
    register([
      ...BASELINE_ROWS.filter((r) => !r.includes("| conversions.raw |")),
      row({ path: "conversions.raw", basis }),
    ]);
  for (const [basis, expected] of [
    ["notice §6 row 3", 0],
    ["notice §6 row 4", 1],
  ]) {
    const dir = fixtureRoot({ registerText: withBasis(basis) });
    try {
      const io = capture();
      assert.equal(await main({ argv: [], root: dir, ...io }), expected, basis);
      if (expected === 0) {
        assert.match(
          io.lines.out.join("\n"),
          /3 §6 rows of privacy notice 9\.9/,
        );
      } else {
        assert.match(io.lines.err.join("\n"), /basis-row-unknown/);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("the CLI exits 2 when it cannot read its inputs", async () => {
  for (const missing of [
    { registerText: undefined },
    { registerText: register(BASELINE_ROWS), section6: null },
    { registerText: register(BASELINE_ROWS), section6: "{}\n" },
    { registerText: register(BASELINE_ROWS), section6: "not json\n" },
    {
      registerText: register(BASELINE_ROWS),
      section6: JSON.stringify({ notice: "privacy", rows: [1, 2, 3] }),
    },
  ]) {
    const dir = fixtureRoot(missing);
    try {
      const io = capture();
      assert.equal(await main({ argv: [], root: dir, ...io }), 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const io = capture();
  assert.equal(await main({ argv: ["--bogus"], root: ROOT, ...io }), 2);
});
