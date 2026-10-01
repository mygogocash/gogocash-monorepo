// Contract for check-migration-ledger.mjs (#3043, plan §2.2).
//
// A ledger entry is the only record that the founder approved a Gate-2 step,
// so the check must (1) keep entries PII-free, (2) accept only entries signed
// by the one registered founder key, and (3) never pass silently when it
// cannot verify. Keys are generated per test with ssh-keygen; nothing touches
// the network or a real key.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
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
  NAMESPACE,
  main,
  validateEntry,
  verifyLedgerTree,
} from "./check-migration-ledger.mjs";

const script = fileURLToPath(
  new URL("./check-migration-ledger.mjs", import.meta.url),
);
const repoLedger = fileURLToPath(
  new URL("../docs/migration/ledger", import.meta.url),
);
const hasSshKeygen =
  spawnSync("ssh-keygen", ["-?"], { encoding: "utf8" }).error === undefined;

const ENTRY = `---
step_id: g7-railway-spend-limit
environment: production
plan_digest: 0123456789abcdef
operator: founder
approver: founder
approval_quote: "Record the hard limit and raise it to twice the projection."
approved_at: 2026-10-01T09:00:00Z
pre_counts: none
post_counts: none
run_id: dashboard
result: PASS
---

Hard limit recorded; value kept in the private evidence bucket.
`;

function ledgerDir(t) {
  const root = mkdtempSync(join(tmpdir(), "migration-ledger-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "entries"));
  writeFileSync(join(root, "entries", ".gitkeep"), "");
  writeFileSync(
    join(root, "README.md"),
    "# Ledger\n\nFingerprint: PENDING-FOUNDER\n",
  );
  writeFileSync(
    join(root, "TEMPLATE.md"),
    readFileSync(join(repoLedger, "TEMPLATE.md"), "utf8"),
  );
  writeFileSync(
    join(root, "allowed_signers"),
    "# one founder key, added by the founder\n",
  );
  return root;
}

function keyPair(dir, name) {
  const path = join(dir, name);
  execFileSync("ssh-keygen", [
    "-q",
    "-t",
    "ed25519",
    "-N",
    "",
    "-C",
    name,
    "-f",
    path,
  ]);
  const fingerprint = execFileSync("ssh-keygen", ["-lf", `${path}.pub`], {
    encoding: "utf8",
  })
    .trim()
    .split(/\s+/)[1];
  return { path, pub: readFileSync(`${path}.pub`, "utf8").trim(), fingerprint };
}

function register(root, key, { namespaces = NAMESPACE } = {}) {
  const [type, body] = key.pub.split(/\s+/);
  const options = namespaces === null ? "" : `namespaces="${namespaces}" `;
  writeFileSync(
    join(root, "allowed_signers"),
    `founder ${options}${type} ${body}\n`,
  );
  writeFileSync(
    join(root, "README.md"),
    `# Ledger\n\nFingerprint: ${key.fingerprint}\n`,
  );
}

function sign(root, key, name) {
  execFileSync("ssh-keygen", [
    "-q",
    "-Y",
    "sign",
    "-f",
    key.path,
    "-n",
    NAMESPACE,
    join(root, "entries", name),
  ]);
}

const rules = (result) =>
  result.violations.map(({ path, rule }) => `${path}: ${rule}`);

test("validateEntry > a complete entry is clean", () => {
  assert.deepEqual(validateEntry(ENTRY), []);
});

test("validateEntry > every required field must be present", () => {
  for (const field of [
    "plan_digest",
    "approval_quote",
    "run_id",
    "approver",
    "result",
  ]) {
    const text = ENTRY.replace(new RegExp(`^${field}:.*\\n`, "m"), "");
    assert.ok(validateEntry(text).includes(`missing ${field}`), field);
  }
  assert.ok(
    validateEntry("no front matter at all\n").includes("missing front matter"),
  );
});

test("validateEntry > entries never hold personal data or connection details", () => {
  for (const [value, rule] of [
    ["alice@example.test", "email"],
    ["+66812345678", "phone number"],
    ["5f1d7c3e9b1e8a0012345678", "24-hex id"],
    ["mongodb://user:pw@host/db", "connection URI"],
    ["postgresql://u@h/d", "connection URI"],
    ["mongo.railway.internal", "internal hostname"],
  ]) {
    assert.ok(validateEntry(`${ENTRY}\n${value}\n`).includes(rule), value);
  }
  // A 16-hex plan digest and a 64-hex image digest are not ObjectIds.
  assert.deepEqual(
    validateEntry(ENTRY.replace("dashboard", `sha256:${"ab".repeat(32)}`)),
    [],
  );
});

test("verifyLedgerTree > an empty ledger with no key is clean", (t) => {
  assert.deepEqual(rules(verifyLedgerTree({ root: ledgerDir(t) })), []);
});

test("verifyLedgerTree > an entry with no registered key fails", (t) => {
  const root = ledgerDir(t);
  writeFileSync(join(root, "entries", "2026-10-01-g7.md"), ENTRY);
  assert.ok(
    rules(verifyLedgerTree({ root })).includes(
      "entries/2026-10-01-g7.md: no registered signer",
    ),
  );
});

test("verifyLedgerTree > only the ledger's own files may live under it", (t) => {
  const root = ledgerDir(t);
  writeFileSync(join(root, "notes.txt"), "x");
  writeFileSync(join(root, "entries", "draft.txt"), "x");
  const found = rules(verifyLedgerTree({ root }));
  assert.ok(found.includes("notes.txt: unexpected file"), found.join("\n"));
  assert.ok(
    found.includes("entries/draft.txt: unexpected file"),
    found.join("\n"),
  );
});

test("verifyLedgerTree > a README fingerprint with no key fails", (t) => {
  const root = ledgerDir(t);
  writeFileSync(join(root, "README.md"), "Fingerprint: SHA256:abc\n");
  assert.ok(
    rules(verifyLedgerTree({ root })).includes(
      "README.md: fingerprint without a registered key",
    ),
  );
});

test(
  "verifyLedgerTree > signatures",
  { skip: !hasSshKeygen && "ssh-keygen not installed" },
  async (t) => {
    const keys = mkdtempSync(join(tmpdir(), "migration-ledger-keys-"));
    t.after(() => rmSync(keys, { recursive: true, force: true }));
    const founder = keyPair(keys, "founder");
    const other = keyPair(keys, "other");

    await t.test("an entry signed by the registered key is clean", (t) => {
      const root = ledgerDir(t);
      register(root, founder);
      writeFileSync(join(root, "entries", "a.md"), ENTRY);
      sign(root, founder, "a.md");
      assert.deepEqual(rules(verifyLedgerTree({ root })), []);
    });

    await t.test("an unsigned entry fails", (t) => {
      const root = ledgerDir(t);
      register(root, founder);
      writeFileSync(join(root, "entries", "a.md"), ENTRY);
      assert.ok(
        rules(verifyLedgerTree({ root })).includes("entries/a.md: unsigned"),
      );
    });

    await t.test("an entry signed by another key fails", (t) => {
      const root = ledgerDir(t);
      register(root, founder);
      writeFileSync(join(root, "entries", "a.md"), ENTRY);
      sign(root, other, "a.md");
      assert.ok(
        rules(verifyLedgerTree({ root })).includes(
          "entries/a.md: bad signature",
        ),
      );
    });

    await t.test("an entry changed after signing fails", (t) => {
      const root = ledgerDir(t);
      register(root, founder);
      writeFileSync(join(root, "entries", "a.md"), ENTRY);
      sign(root, founder, "a.md");
      appendFileSync(join(root, "entries", "a.md"), "edited\n");
      assert.ok(
        rules(verifyLedgerTree({ root })).includes(
          "entries/a.md: bad signature",
        ),
      );
    });

    await t.test("a signature with no entry fails", (t) => {
      const root = ledgerDir(t);
      register(root, founder);
      writeFileSync(join(root, "entries", "a.md"), ENTRY);
      sign(root, founder, "a.md");
      rmSync(join(root, "entries", "a.md"));
      assert.ok(
        rules(verifyLedgerTree({ root })).includes(
          "entries/a.md.sig: signature without an entry",
        ),
      );
    });

    await t.test(
      "the README must carry the registered key's fingerprint",
      (t) => {
        const root = ledgerDir(t);
        register(root, founder);
        writeFileSync(
          join(root, "README.md"),
          `Fingerprint: ${other.fingerprint}\n`,
        );
        assert.ok(
          rules(verifyLedgerTree({ root })).includes(
            "README.md: fingerprint does not match allowed_signers",
          ),
        );
      },
    );

    await t.test("exactly one key, restricted to the ledger namespace", (t) => {
      const two = ledgerDir(t);
      register(two, founder);
      appendFileSync(join(two, "allowed_signers"), `second ${other.pub}\n`);
      assert.ok(
        rules(verifyLedgerTree({ root: two })).includes(
          "allowed_signers: more than one key",
        ),
      );

      const open = ledgerDir(t);
      register(open, founder, { namespaces: null });
      assert.ok(
        rules(verifyLedgerTree({ root: open })).includes(
          `allowed_signers: key not restricted to ${NAMESPACE}`,
        ),
      );
    });
  },
);

test("verifyLedgerTree > fails closed when ssh-keygen cannot run", (t) => {
  const root = ledgerDir(t);
  writeFileSync(
    join(root, "allowed_signers"),
    `founder namespaces="${NAMESPACE}" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFixtureFixtureFixtureFixtureFixtureFixture00\n`,
  );
  writeFileSync(join(root, "entries", "a.md"), ENTRY);
  const result = verifyLedgerTree({
    root,
    sshKeygen: "ssh-keygen-not-installed-anywhere",
  });
  assert.equal(result.cannotVerify, true);
});

test("CLI > exit codes, and values are never printed", (t) => {
  const clean = ledgerDir(t);
  const ok = spawnSync(process.execPath, [script, "--root", clean], {
    encoding: "utf8",
  });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /check-migration-ledger: 0 entries, clean/);

  const dirty = ledgerDir(t);
  writeFileSync(
    join(dirty, "entries", "a.md"),
    `${ENTRY}\nalice@example.test\n`,
  );
  const bad = spawnSync(process.execPath, [script, "--root", dirty], {
    encoding: "utf8",
  });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /entries\/a\.md: email/);
  assert.ok(
    !`${bad.stdout}${bad.stderr}`.includes("alice@example.test"),
    "a value was printed",
  );
});

test("CLI > refuses unknown arguments", () => {
  let err = "";
  const code = main({ argv: ["--fix"], err: (line) => (err += line) });
  assert.equal(code, 2);
  assert.match(err, /unknown argument/);
});

test("this repository's ledger passes", () => {
  const result = verifyLedgerTree({ root: repoLedger });
  assert.equal(result.cannotVerify, false);
  assert.deepEqual(rules(result), []);
});
