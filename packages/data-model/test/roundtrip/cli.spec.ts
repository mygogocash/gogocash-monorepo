import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import {
  plantCanary,
  readCanaryToken,
} from "../../../../scripts/migration/lib/canary-scan.mjs";
import { main } from "../../bin/roundtrip.ts";
import { walkDocument } from "../../src/bson-walk.ts";
import type { RoundtripTransform } from "../../src/roundtrip/run.ts";
import type { SelfTestResult } from "../../src/transform/self-test.ts";
import { archiveBytes, gzip } from "../fixtures/archive-writer.ts";
import {
  bool,
  double,
  doc,
  int32,
  objectId,
  str,
  sub,
} from "../fixtures/raw-bson-writer.ts";

const CLI = fileURLToPath(new URL("../../bin/roundtrip.ts", import.meta.url));
const CANARIES = [
  "canary-cli-value-4e2a",
  "canary-cli-nested-77b0",
  "canary.cli@example.invalid",
  "c0ffeec0ffeec0ffeec0ffee",
];

const dir = mkdtempSync(join(tmpdir(), "roundtrip-cli-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function archiveFile(name: string, bytes: Uint8Array): string {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
}

const CANARY_OID = Uint8Array.from(Buffer.from(CANARIES[3]!, "hex"));
const DOCS = [
  doc(
    objectId("_id", CANARY_OID),
    str("email", CANARIES[2]!),
    sub("profile", str("nickname", CANARIES[0]!), double("score", 0.1)),
    int32("n", 1),
  ),
  doc(
    objectId(
      "_id",
      Uint8Array.from({ length: 12 }, () => 0x65),
    ),
    str("note", CANARIES[1]!),
  ),
];
const MALFORMED = doc(objectId("_id", CANARY_OID), bool("flag", 2));

const planted = archiveBytes({
  namespaces: [
    { db: "gogocash", collection: "users" },
    { db: "scratch", collection: "tmp" },
  ],
  blocks: [
    { db: "gogocash", collection: "users", docs: [DOCS[0]!, MALFORMED] },
    { db: "scratch", collection: "tmp", docs: [DOCS[1]!] },
    { db: "gogocash", collection: "users", eof: true },
    { db: "scratch", collection: "tmp", eof: true },
  ],
});
const PLANTED = archiveFile("planted.archive.gz", gzip(planted));

const run = (...args: string[]) =>
  spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });

function expectNoCanary(...outputs: string[]) {
  for (const output of outputs) {
    for (const canary of CANARIES) expect(output).not.toContain(canary);
  }
}

// Each case spawns Node, which loads the CLI through type stripping; under
// machine load that alone can pass vitest's 5 s default.
describe("roundtrip CLI (spawned)", { timeout: 60_000 }, () => {
  it("exits 2 on a usage error, with nothing on stdout", () => {
    for (const args of [
      [],
      ["--snapshot", PLANTED],
      ["--relation", "v1"],
      ["--snapshot", PLANTED, "--relation", "v1", "--extra"],
      ["--snapshot", PLANTED, "--snapshot", PLANTED, "--relation", "v1"],
      ["--snapshot", "--relation", "v1"],
    ]) {
      const result = run(...args);
      expect(result.status, args.join(" ")).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toMatch(/^usage: roundtrip --snapshot/);
    }
  });

  it("exits 2 for any relation but v1", () => {
    const result = run("--snapshot", PLANTED, "--relation", "v2");
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/relation/);
  });

  it("exits 2 when the snapshot cannot be read", () => {
    const result = run(
      "--snapshot",
      join(dir, "absent.gz"),
      "--relation",
      "v1",
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/cannot read input \(ENOENT\)/);
  });

  it("exits 4 on an invalid archive, by code and offset only", () => {
    const cut = archiveFile(
      "cut.gz",
      gzip(planted.subarray(0, planted.length - 30)),
    );
    const result = run("--snapshot", cut, "--relation", "v1");
    expect(result.status).toBe(4);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim()).toMatch(
      /^roundtrip: invalid archive: [a-z-]+ at \d+$/,
    );
    expectNoCanary(result.stderr);
  });

  it("prints one line of roundtrip/v1 with no document value, for a file or stdin", () => {
    const fromFile = run("--snapshot", PLANTED, "--relation", "v1");
    const fromStdin = spawnSync(
      process.execPath,
      [CLI, "--snapshot", "-", "--relation", "v1"],
      { input: gzip(planted) },
    );
    for (const result of [
      fromFile,
      {
        ...fromStdin,
        stdout: String(fromStdin.stdout),
        stderr: String(fromStdin.stderr),
      },
    ]) {
      expectNoCanary(result.stdout, result.stderr);
      // The planted malformed document is the only failure.
      expect(result.status, result.stderr).toBe(1);
      const lines = result.stdout.trim().split("\n");
      expect(lines).toHaveLength(1);
      const report = JSON.parse(lines[0]!);
      expect(report).toMatchObject({
        schema: "roundtrip/v1",
        self_test: { ok: true },
        relation: "v1",
        documents: 3,
        failures: 1,
        failure_kinds: { "malformed-source": 1 },
      });
    }
  });
});

describe("roundtrip CLI main()", () => {
  const out: string[] = [];
  const err: string[] = [];
  const capture = () => {
    vi.spyOn(console, "log").mockImplementation((line: string) => {
      out.push(line);
    });
    vi.spyOn(console, "error").mockImplementation((line: string) => {
      err.push(line);
    });
  };
  afterEach(() => {
    vi.restoreAllMocks();
    out.length = 0;
    err.length = 0;
  });

  const identity: RoundtripTransform<null, Uint8Array> = {
    model: () => null,
    toPg: (raw) => raw.slice(),
    toMongo: (row) => row,
  };
  const valid = archiveFile(
    "valid.archive",
    archiveBytes({
      namespaces: [{ db: "gogocash", collection: "users" }],
      blocks: [
        { db: "gogocash", collection: "users", docs: DOCS },
        { db: "gogocash", collection: "users", eof: true },
      ],
    }),
  );
  const ARGS = ["--snapshot", valid, "--relation", "v1"];

  it("exits 3 when the self-test fails, before reading the snapshot", async () => {
    capture();
    const transform = { ...identity, toPg: vi.fn(identity.toPg) };
    const code = await main(ARGS, {
      selfTest: () => ({ ok: false, types: ["number"] }),
      transform,
    });
    expect(code).toBe(3);
    expect(out).toEqual([]);
    expect(err.join("\n")).toMatch(/^roundtrip: self-test failed/);
    expect(transform.toPg).not.toHaveBeenCalled();
  });

  it("exits 0 when every document round-trips", async () => {
    capture();
    expect(await main(ARGS, { transform: identity })).toBe(0);
    expect(JSON.parse(out[0]!)).toMatchObject({ failures: 0, checked: 2 });
    expect(err).toEqual([]);
  });

  it("names key-check rejects on stderr, by count only, without failing the relation", async () => {
    capture();
    const code = await main(ARGS, {
      transform: { ...identity, keyCheck: () => false },
    });
    expect(code).toBe(0);
    expect(JSON.parse(out[0]!)).toMatchObject({
      failures: 0,
      key_check_rejects: 2,
    });
    expect(err).toEqual([
      "roundtrip: key_check_rejects 2: documents that round-trip but whose row key the D1 key CHECK refuses",
    ]);
  });

  it("exits 1 with exactly one value-free failure for a planted mutation", async () => {
    capture();
    const code = await main(ARGS, {
      transform: {
        ...identity,
        toMongo: (row) => {
          const n = walkDocument(row).find(
            (el) => el.type === 0x10 && row[el.nameStart] === 0x6e,
          );
          if (n === undefined) return row;
          const out = row.slice();
          out[n.valueStart] = out[n.valueStart]! ^ 0x01;
          return out;
        },
      },
    });
    expect(code).toBe(1);
    expect(out).toHaveLength(1);
    expectNoCanary(out[0]!, err.join("\n"));
    const report = JSON.parse(out[0]!);
    expect(report.failures).toBe(1);
    expect(report.sample).toEqual([
      {
        kind: "not-equivalent",
        ns: "gogocash.users",
        id: expect.stringMatching(/^hmac:[0-9a-f]{64}$/),
        offset: expect.any(Number),
        code: null,
        // users has a code contract and it does not declare `n`.
        diffs: [{ path: "<key:undeclared>", kind: "value" }],
        diff_count: 1,
      },
    ]);
  });
});

// The archive rule (plan section 3.1, #3027): a full-snapshot run names its
// archive's final R2 key, whose stamp must be later than every ledgered purge
// or backfill (scripts/migration/lib/archive-age.mjs). Each case gets its own
// ledger through deps.ledgerEntriesDir; the spawned case reads the real one.
const KEY = "mongo/railway-2026-10-01T044029Z.archive.gz";

/** A ledger entries directory holding one purge applied at `appliedAt`, or none. */
function ledger(name: string, appliedAt?: string | null): string {
  const entries = join(dir, `ledger-${name}`, "entries");
  mkdirSync(entries, { recursive: true });
  if (appliedAt === undefined) return entries;
  writeFileSync(
    join(entries, "2026-10-01-purge-identity-documents.md"),
    [
      "---",
      "step_id: purge-identity-documents",
      "environment: production",
      "plan_digest: 0123456789abcdef",
      "operator: founder",
      "approver: founder",
      'approval_quote: "approved"',
      "approved_at: 2026-09-30T00:00:00Z",
      ...(appliedAt === null ? [] : [`applied_at: ${appliedAt}`]),
      "pre_counts: none",
      "post_counts: none",
      "run_id: dashboard",
      "result: PASS",
      "---",
      "",
      "Recorded.",
      "",
    ].join("\n"),
  );
  return entries;
}

describe("roundtrip CLI archive rule, --check-args and --canary-file", () => {
  const out: string[] = [];
  const err: string[] = [];
  const capture = () => {
    vi.spyOn(console, "log").mockImplementation((line: string) => {
      out.push(line);
    });
    vi.spyOn(console, "error").mockImplementation((line: string) => {
      err.push(line);
    });
  };
  afterEach(() => {
    vi.restoreAllMocks();
    out.length = 0;
    err.length = 0;
  });

  const valid = archiveFile(
    "rule.archive",
    archiveBytes({
      namespaces: [{ db: "gogocash", collection: "users" }],
      blocks: [
        { db: "gogocash", collection: "users", docs: DOCS },
        { db: "gogocash", collection: "users", eof: true },
      ],
    }),
  );
  // Reading this path fails with ENOENT, so a refusal that names anything
  // else came before the snapshot was opened.
  const absent = join(dir, "never-fetched.archive.gz");
  const empty = ledger("empty");
  const fresh = ledger("fresh", "2026-10-01T04:40:28Z");
  const spies = () => ({
    selfTest: vi.fn((): SelfTestResult => ({ ok: true, types: [] })),
    transform: {
      model: () => null,
      toPg: vi.fn((raw: Uint8Array) => raw.slice()),
      toMongo: (row: Uint8Array) => row,
    },
  });

  it("refuses an archive not newer than the last ledgered apply, before the self-test and the snapshot", async () => {
    for (const appliedAt of ["2026-10-01T04:40:29Z", "2026-10-02T00:00:00Z"]) {
      for (const checkArgs of [[], ["--check-args"]]) {
        capture();
        const deps = {
          ...spies(),
          ledgerEntriesDir: ledger(appliedAt.replaceAll(":", ""), appliedAt),
        };
        const code = await main(
          [
            ...checkArgs,
            "--snapshot",
            absent,
            "--relation",
            "v1",
            "--archive-key",
            KEY,
          ],
          deps,
        );
        expect(code, `${appliedAt} ${checkArgs.join(" ")}`).toBe(2);
        expect(out).toEqual([]);
        expect(err).toHaveLength(1);
        expect(err[0]).toMatch(
          /^roundtrip: ARCHIVE_NOT_NEWER_THAN_LAST_APPLY the archive is stamped 2026-10-01T04:40:29Z, not after purge-identity-documents/,
        );
        // Never the key or a path: a time, a step id and an entry name.
        expect(err[0]).not.toContain(KEY);
        expect(err[0]).not.toContain(dir);
        expect(deps.selfTest).not.toHaveBeenCalled();
        expect(deps.transform.toPg).not.toHaveBeenCalled();
        vi.restoreAllMocks();
        out.length = 0;
        err.length = 0;
      }
    }
  });

  it("refuses a key that is not an exact final backup key, without echoing it", async () => {
    for (const key of [
      "mongo/.incoming/railway-2026-10-01T044029Z.archive.gz",
      "mongo/railway-2026-02-30T044029Z.archive.gz",
      `s3://bucket/${KEY}`,
      `${KEY}.sha256`,
      "",
    ]) {
      capture();
      const deps = { ...spies(), ledgerEntriesDir: empty };
      const code = await main(
        ["--snapshot", valid, "--relation", "v1", "--archive-key", key],
        deps,
      );
      expect(code, key).toBe(2);
      expect(out).toEqual([]);
      expect(err).toHaveLength(1);
      expect(err[0]).toMatch(/^roundtrip: ARCHIVE_KEY_INVALID /);
      if (key !== "") expect(err[0]).not.toContain(key);
      expect(deps.selfTest).not.toHaveBeenCalled();
      expect(deps.transform.toPg).not.toHaveBeenCalled();
      vi.restoreAllMocks();
      out.length = 0;
      err.length = 0;
    }
  });

  it("fails closed on a ledger the rule cannot read", async () => {
    for (const [ledgerEntriesDir, codePattern] of [
      [
        join(dir, "no-such-ledger", "entries"),
        /^roundtrip: LEDGER_UNREADABLE /,
      ],
      [ledger("no-applied-at", null), /^roundtrip: LEDGER_APPLY_TIME_MISSING /],
    ] as const) {
      capture();
      const deps = { ...spies(), ledgerEntriesDir };
      const code = await main(
        ["--snapshot", valid, "--relation", "v1", "--archive-key", KEY],
        deps,
      );
      expect(code).toBe(2);
      expect(out).toEqual([]);
      expect(err).toHaveLength(1);
      expect(err[0]).toMatch(codePattern);
      expect(deps.selfTest).not.toHaveBeenCalled();
      vi.restoreAllMocks();
      out.length = 0;
      err.length = 0;
    }
  });

  it("runs when the archive is stamped after the last apply", async () => {
    capture();
    const deps = { ...spies(), ledgerEntriesDir: fresh };
    const code = await main(
      ["--snapshot", valid, "--relation", "v1", "--archive-key", KEY],
      deps,
    );
    expect(code).toBe(0);
    expect(JSON.parse(out[0]!)).toMatchObject({ failures: 0, checked: 2 });
    expect(err).toEqual([]);
  });

  it("--check-args checks everything a run checks before its first snapshot byte, then stops", async () => {
    capture();
    let deps = { ...spies(), ledgerEntriesDir: fresh };
    let code = await main(
      [
        "--check-args",
        "--snapshot",
        absent,
        "--relation",
        "v1",
        "--archive-key",
        KEY,
      ],
      deps,
    );
    expect(code).toBe(0);
    expect(out).toEqual(["roundtrip: arguments ok"]);
    expect(err).toEqual([]);
    expect(deps.selfTest).toHaveBeenCalledTimes(1);
    expect(deps.transform.toPg).not.toHaveBeenCalled();

    // A failing self-test stops the check, as it would the run.
    out.length = 0;
    deps = { ...spies(), ledgerEntriesDir: fresh };
    deps.selfTest.mockReturnValue({ ok: false, types: ["number"] });
    code = await main(
      [
        "--snapshot",
        absent,
        "--relation",
        "v1",
        "--archive-key",
        KEY,
        "--check-args",
      ],
      deps,
    );
    expect(code).toBe(3);
    expect(out).toEqual([]);
    expect(err.join("\n")).toMatch(/^roundtrip: self-test failed/);
  });

  it("refuses --check-args without --archive-key, and a repeated or valueless new flag", async () => {
    for (const args of [
      ["--check-args", "--snapshot", absent, "--relation", "v1"],
      [
        "--check-args",
        "--check-args",
        "--snapshot",
        absent,
        "--relation",
        "v1",
        "--archive-key",
        KEY,
      ],
      [
        "--snapshot",
        valid,
        "--relation",
        "v1",
        "--archive-key",
        KEY,
        "--archive-key",
        KEY,
      ],
      ["--snapshot", valid, "--relation", "v1", "--archive-key"],
      [
        "--snapshot",
        valid,
        "--relation",
        "v1",
        "--archive-key",
        "--check-args",
      ],
      ["--snapshot", valid, "--relation", "v1", "--canary-file"],
      [
        "--snapshot",
        valid,
        "--relation",
        "v1",
        "--canary-file",
        "a",
        "--canary-file",
        "a",
      ],
    ]) {
      capture();
      const deps = { ...spies(), ledgerEntriesDir: empty };
      expect(await main(args, deps), args.join(" ")).toBe(2);
      expect(out).toEqual([]);
      expect(err).toHaveLength(1);
      expect(err[0]).toMatch(/^usage: roundtrip --snapshot/);
      expect(deps.selfTest).not.toHaveBeenCalled();
      vi.restoreAllMocks();
      out.length = 0;
      err.length = 0;
    }
  });

  // The W0 canary (#3029; lib/canary-scan.mjs): its synthetic documents ride
  // through the D2 transforms after the archive, in their own namespace, so
  // the workflow's canary scan of every sink proves something.
  const canaryDir = join(dir, "canary");
  plantCanary(canaryDir);
  const canaryFile = join(canaryDir, "canary.bson");
  const token = readCanaryToken(canaryDir);

  it("checks the canary documents under the D2 transforms after the archive and counts them", async () => {
    capture();
    const code = await main([
      "--snapshot",
      valid,
      "--relation",
      "v1",
      "--canary-file",
      canaryFile,
    ]);
    expect(code, err.join("\n")).toBe(0);
    expect(out).toHaveLength(1);
    expect(out[0]!.includes(token) || err.join("\n").includes(token)).toBe(
      false,
    );
    const report = JSON.parse(out[0]!);
    expect(report).toMatchObject({
      documents: 5,
      checked: 5,
      equal: 5,
      failures: 0,
      canary_documents: 3,
    });
    // No code contract names the collection, so it is checked raw-only.
    expect(report.namespaces).toEqual([
      {
        ns: "gogocash.users",
        model: "contract",
        documents: 2,
        failures: 0,
        key_check_rejects: 0,
      },
      {
        ns: "sync_canary.roundtrip_w0",
        model: "raw-only",
        documents: 3,
        failures: 0,
        key_check_rejects: 0,
      },
    ]);
  });

  it("counts no canary document without --canary-file", async () => {
    capture();
    expect(await main(["--snapshot", valid, "--relation", "v1"])).toBe(0);
    expect(JSON.parse(out[0]!)).toMatchObject({
      documents: 2,
      canary_documents: 0,
    });
  });

  it("refuses an archive that already holds the canary namespace", async () => {
    const holding = [
      archiveBytes({
        namespaces: [{ db: "sync_canary", collection: "roundtrip_w0" }],
        blocks: [
          { db: "sync_canary", collection: "roundtrip_w0", docs: [DOCS[1]!] },
          { db: "sync_canary", collection: "roundtrip_w0", eof: true },
        ],
      }),
      archiveBytes({
        namespaces: [{ db: "sync_canary", collection: "roundtrip_w0" }],
        blocks: [{ db: "sync_canary", collection: "roundtrip_w0", eof: true }],
      }),
    ];
    for (const [i, bytes] of holding.entries()) {
      capture();
      const path = archiveFile(`holding-${i}.archive`, bytes);
      const code = await main([
        "--snapshot",
        path,
        "--relation",
        "v1",
        "--canary-file",
        canaryFile,
      ]);
      expect(code, String(i)).toBe(2);
      expect(out).toEqual([]);
      expect(err).toEqual([
        "roundtrip: input error: canary-namespace-in-archive",
      ]);
      vi.restoreAllMocks();
      out.length = 0;
      err.length = 0;
    }
  });

  it("refuses an unusable canary file before the self-test and the snapshot, in --check-args too", async () => {
    const notBson = join(dir, "not-canary.bson");
    writeFileSync(notBson, `${token}\n`);
    for (const [file, pattern] of [
      [join(dir, "no-canary.bson"), /^roundtrip: CANARY_FILE_UNREADABLE: /],
      [notBson, /^roundtrip: CANARY_FILE_INVALID: /],
      [canaryDir, /^roundtrip: CANARY_FILE_INVALID: /],
    ] as const) {
      for (const checkArgs of [[], ["--check-args"]]) {
        capture();
        const deps = { ...spies(), ledgerEntriesDir: fresh };
        const code = await main(
          [
            ...checkArgs,
            "--snapshot",
            absent,
            "--relation",
            "v1",
            "--archive-key",
            KEY,
            "--canary-file",
            file,
          ],
          deps,
        );
        expect(code, file).toBe(2);
        expect(out).toEqual([]);
        expect(err).toHaveLength(1);
        expect(err[0]).toMatch(pattern);
        expect(err[0]).not.toContain(token);
        expect(err[0]).not.toContain(file);
        expect(deps.selfTest).not.toHaveBeenCalled();
        vi.restoreAllMocks();
        out.length = 0;
        err.length = 0;
      }
    }
  });
});

describe("roundtrip CLI archive rule (spawned)", { timeout: 60_000 }, () => {
  it("reads the checkout's ledger by default and prints no canary token", () => {
    const canaryDir = join(dir, "canary-spawned");
    plantCanary(canaryDir);
    const token = readCanaryToken(canaryDir);
    const args = [
      "--snapshot",
      PLANTED,
      "--relation",
      "v1",
      "--archive-key",
      "mongo/railway-2099-01-01T000000Z.archive.gz",
      "--canary-file",
      join(canaryDir, "canary.bson"),
    ];
    const check = run("--check-args", ...args);
    expect(check.status, check.stderr).toBe(0);
    expect(check.stdout).toBe("roundtrip: arguments ok\n");
    expect(check.stderr).toBe("");

    const result = run(...args);
    expect(result.stdout.includes(token) || result.stderr.includes(token)).toBe(
      false,
    );
    expectNoCanary(result.stdout, result.stderr);
    // The planted malformed document is still the only failure.
    expect(result.status, result.stderr).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      documents: 6,
      failures: 1,
      canary_documents: 3,
    });
  });
});
