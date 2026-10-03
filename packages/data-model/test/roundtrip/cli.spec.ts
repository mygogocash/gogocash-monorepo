import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { main } from "../../bin/roundtrip.ts";
import { walkDocument } from "../../src/bson-walk.ts";
import type { RoundtripTransform } from "../../src/roundtrip/run.ts";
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
