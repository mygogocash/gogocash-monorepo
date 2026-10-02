// Contract for check-migration-docs.mjs (#3048).
//
// docs/migration/zero-loss-plan.md and approved-program.md are cited by section
// from every migration issue, and they were committed with sensitive passages
// moved to the private risk register. Two things must stay true on every later
// edit, and check-markdown-links.mjs guards neither: a `#fragment` must land on
// a real heading or `<a id>`, and nothing that was redacted may come back.
//
// Every test runs the real script against a throwaway git repo, because the
// gate reads git's index, like check-markdown-links.mjs. No fixture holds a
// real hostname, bucket or name: the deny-listed tokens are matched by SHA-256,
// and the token test supplies its own synthetic hash.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(
  new URL("./check-migration-docs.mjs", import.meta.url),
);

const git = (root, ...args) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });

/** Throwaway git repo holding `files` (path → body), all added to the index. */
function repo(files) {
  const root = mkdtempSync(join(tmpdir(), "migration-docs-"));
  execFileSync("git", [
    "-c",
    "init.defaultBranch=main",
    "init",
    "--quiet",
    root,
  ]);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  git(root, "add", ...Object.keys(files));
  return root;
}

function runChecker(root, env = {}) {
  return spawnSync(process.execPath, [script], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

/** README that links both plan docs, so tests about one rule see only that rule. */
const INDEX =
  "# Migration\n\n[Plan](./zero-loss-plan.md)\n[Program](./approved-program.md)\n";

test("check-migration-docs > given links to missing anchors > then it fails and names each one", () => {
  const root = repo({
    "docs/migration/README.md": "# Index\n\n[a](./a.md)\n",
    "docs/migration/a.md": [
      "# Plan A",
      "",
      "See [b](./b.md#missing) and [self](#nope).",
      "",
    ].join("\n"),
    "docs/migration/b.md": "# Plan B\n",
  });
  try {
    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout);
    assert.match(
      result.stderr,
      /docs\/migration\/a\.md:3: missing anchor "\.\/b\.md#missing"/,
    );
    assert.match(
      result.stderr,
      /docs\/migration\/a\.md:3: missing anchor "#nope"/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-migration-docs > given anchors from headings and <a id> > then they resolve", () => {
  const root = repo({
    "docs/migration/README.md": "# Index\n\n[a](./a.md)\n",
    "docs/migration/a.md": [
      "# Plan A",
      "",
      "## 2.1 Gates, executors (and `control` surfaces)",
      "",
      "## Repeat",
      "",
      "## Repeat",
      "",
      '- <a id="decision-9"></a>**9. Production D4.**',
      "",
      "[g](#21-gates-executors-and-control-surfaces) [r](#repeat) [r1](#repeat-1)",
      "[d](#decision-9) [b](./b.md#h0-step-3) [top](./b.md)",
      "",
    ].join("\n"),
    "docs/migration/b.md": '# Plan B\n\n1. <a id="h0-step-3"></a>Step three.\n',
  });
  try {
    const result = runChecker(root);

    assert.equal(result.status, 0, result.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-migration-docs > given anchor-like text in code > then it is not a link", () => {
  const root = repo({
    "docs/migration/README.md": [
      "# Index",
      "",
      "```md",
      "[fenced](#not-a-heading)",
      "```",
      "",
      "Inline `[span](#also-not)` stays text.",
      "",
    ].join("\n"),
  });
  try {
    const result = runChecker(root);

    assert.equal(result.status, 0, result.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-migration-docs > given a missing anchor in a doc outside docs/migration > then it is not this gate's to fail", () => {
  // Scoped on purpose: legacy docs keep whatever anchors they have, and the
  // repo-wide file check stays check-markdown-links.mjs's job.
  const root = repo({
    "docs/other.md": "[plan](./migration/a.md#missing)\n",
    "docs/migration/a.md": "# Plan A\n",
  });
  try {
    const result = runChecker(root);

    assert.equal(result.status, 0, result.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-migration-docs > given redacted material back in a plan doc > then every rule fires, by line, without echoing it", () => {
  const lines = [
    "# Zero-data-loss plan",
    "Every consumer shares the template user (very likely root).",
    "The TCP proxy stays as accepted risk and is open to 0.0.0.0/0.",
    "The callback fails open when unconfigured.",
    "Keys are guessable in the Public bucket.",
    "The CNAME is a takeover surface; resizing is an open proxy.",
    "The API answers on example-api.up.railway.app and example.railway.internal.",
    "Pricing is at https://vendor.example/pricing.",
    "The zone is example-shop.co and the preview host is api-staging.",
    "Services bind ${{Service.VAR}}.",
    "The source is ~/.claude/plans/local.md.",
    "Waiver W-1 (v2 appendix §3) applies.",
    "Mail ops@example.org or ping 10.0.0.1.",
    "# Plan v2: held",
    "",
  ];
  const root = repo({
    "docs/migration/README.md": INDEX,
    "docs/migration/zero-loss-plan.md": lines.join("\n"),
    "docs/migration/approved-program.md": "# Approved\n",
  });
  try {
    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout);
    const expected = [
      [2, "template-user"],
      [2, "exposure-wording"],
      [3, "exposure-wording"],
      [3, "ip-address"],
      [4, "exposure-wording"],
      [5, "exposure-wording"],
      [6, "exposure-wording"],
      [7, "railway-host"],
      [7, "hostname"],
      [8, "url"],
      [9, "hostname"],
      [9, "host-label"],
      [10, "reference-variable"],
      [11, "local-path"],
      [12, "v2-appendix"],
      [13, "email"],
      [13, "ip-address"],
      [14, "plan-v2-heading"],
    ];
    for (const [line, rule] of expected) {
      assert.match(
        result.stderr,
        new RegExp(`zero-loss-plan\\.md:${line}: redaction rule "${rule}"`),
        `line ${line} should trip ${rule}`,
      );
    }
    // The finding names the line and the rule; the value stays out of CI logs.
    assert.doesNotMatch(result.stderr, /up\.railway\.app|vendor\.example|ops@/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-migration-docs > given G3 or D3 evidence ids and host:port pairs in a plan doc > then each line fires, without echoing it", () => {
  // Synthetic shapes of what a gate's evidence would paste in: a Neon endpoint
  // host, a Thai zone, Neon project/endpoint/branch ids, a 32-hex account id
  // (built at runtime so no fixture holds one) and bare or dotted host:port.
  const hexId = "0123456789abcdef".repeat(2);
  const lines = [
    "# Zero-data-loss plan",
    "The endpoint is ep-x-a1b2c3d4.ap-southeast-1.aws.neon.tech today.",
    "The Thai zone is shop.example.co.th for now.",
    "The project is steep-forest-12345678.",
    "The endpoint id is ep-cool-darkness-a1b2c3d4.",
    "The branch id is br-wild-sun-a5x8k3l2.",
    `The account id is ${hexId}.`,
    "Mongo listens on mongo-preview:27017.",
    "The proxy forwards to db.example.co.uk:5432.",
    "",
  ];
  const root = repo({
    "docs/migration/README.md": INDEX,
    "docs/migration/zero-loss-plan.md": lines.join("\n"),
    "docs/migration/approved-program.md": "# Approved\n",
  });
  try {
    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout);
    const expected = [
      [2, "hostname"],
      [3, "hostname"],
      [4, "neon-id"],
      [5, "neon-id"],
      [6, "neon-id"],
      [7, "hex-id"],
      [8, "host-port"],
      [9, "hostname"],
      [9, "host-port"],
    ];
    for (const [line, rule] of expected) {
      assert.match(
        result.stderr,
        new RegExp(`zero-loss-plan\\.md:${line}: redaction rule "${rule}"`),
        `line ${line} should trip ${rule}`,
      );
    }
    assert.doesNotMatch(
      result.stderr,
      /neon\.tech|co\.th|steep-forest|darkness|wild-sun|0123456789|27017/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-migration-docs > given code citations, image tags, keys, times and regions > then they are not hosts, ports or ids", () => {
  // The plans cite code as file:line, pin images, quote config keys and name
  // the Neon region. None of these is a host, a port or an account id.
  const lines = [
    "# Zero-data-loss plan",
    "See `withdraw.service.ts:5615`, `.githooks/pre-push:283` and nginx.conf.template:12.",
    "Run `postgres:17` with `{minRetentionHours:72}` and `limit:200` at 03:30.",
    "Scripts: `scripts/backup/mongo-r2-backup.sh`, railway-apply-secrets.sh, tsconfig.app.json.",
    "Region `aws-ap-southeast-1`, slug activate-current-quest-20260728, sha 99f469d1f.",
    "",
  ];
  const root = repo({
    "docs/migration/README.md": INDEX,
    "docs/migration/zero-loss-plan.md": lines.join("\n"),
    "docs/migration/approved-program.md": "# Approved\n",
  });
  try {
    const result = runChecker(root);

    assert.equal(result.status, 0, result.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-migration-docs > given the reviewed control statement 'no public domain' > then it is allowed", () => {
  const root = repo({
    "docs/migration/README.md": INDEX,
    "docs/migration/zero-loss-plan.md":
      "# Plan\n\nPrivate services (digest-pinned images; no public domain).\n",
    "docs/migration/approved-program.md": "# Approved\n",
  });
  try {
    const result = runChecker(root);

    assert.equal(result.status, 0, result.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-migration-docs > given a deny-listed token > then it fails by hash, including inside a hyphenated name", () => {
  // The real deny-list (a bucket name, a project that shares a person's name)
  // lives in the script as hashes only. This synthetic token proves the path.
  const token = "quokka";
  const sha = createHash("sha256").update(token).digest("hex");
  const root = repo({
    "docs/migration/README.md": INDEX,
    "docs/migration/zero-loss-plan.md": "# Plan\n\nIt reprices Quokka.\n",
    "docs/migration/approved-program.md":
      "# Approved\n\nThe `quokka-backups` bucket.\n",
  });
  try {
    const result = runChecker(root, { MIGRATION_DOCS_DENY_SHA256: sha });

    assert.equal(result.status, 1, result.stdout);
    assert.match(
      result.stderr,
      /zero-loss-plan\.md:3: redaction rule "denied-token"/,
    );
    assert.match(
      result.stderr,
      /approved-program\.md:3: redaction rule "denied-token"/,
    );
    assert.doesNotMatch(result.stderr, /quokka/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-migration-docs > given the README drops a plan doc > then it fails", () => {
  const root = repo({
    "docs/migration/README.md": "# Migration\n\n[Plan](./zero-loss-plan.md)\n",
    "docs/migration/zero-loss-plan.md": "# Plan\n",
    "docs/migration/approved-program.md": "# Approved\n",
  });
  try {
    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout);
    assert.match(
      result.stderr,
      /README\.md does not link \.\/approved-program\.md/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-migration-docs > given redacted material in the data inventory > then its lines fire too", () => {
  // The inventory (#3028) names every store that holds personal data, so it is
  // held to the plans' redaction rules.
  const root = repo({
    "docs/migration/README.md": `${INDEX}[Inventory](./data-inventory.md)\n`,
    "docs/migration/zero-loss-plan.md": "# Plan\n",
    "docs/migration/approved-program.md": "# Approved\n",
    "docs/migration/data-inventory.md": [
      "# Migration data inventory",
      "The archives sit behind backups.example.co.",
      "Mail ops@example.org for a restore.",
      "",
    ].join("\n"),
  });
  try {
    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout);
    assert.match(
      result.stderr,
      /data-inventory\.md:2: redaction rule "hostname"/,
    );
    assert.match(result.stderr, /data-inventory\.md:3: redaction rule "email"/);
    assert.doesNotMatch(result.stderr, /example\.(?:co|org)|ops@/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-migration-docs > given the README drops the data inventory > then it fails", () => {
  const root = repo({
    "docs/migration/README.md": INDEX,
    "docs/migration/zero-loss-plan.md": "# Plan\n",
    "docs/migration/approved-program.md": "# Approved\n",
    "docs/migration/data-inventory.md": "# Migration data inventory\n",
  });
  try {
    const result = runChecker(root);

    assert.equal(result.status, 1, result.stdout);
    assert.match(
      result.stderr,
      /README\.md does not link \.\/data-inventory\.md/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
