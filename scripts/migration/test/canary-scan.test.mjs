// The W0 canary-token scan (#3029): lib/canary-scan.mjs, its CLI and the
// census's --canary-file input. A per-run token rides through the census in
// synthetic documents, then every sink is searched for it.
//
// The token must never reach this suite's own output either, so no assertion
// below is handed a string that could hold it: each one compares booleans,
// counts or strings built without the token.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { BSON } from "mongodb";

import { archiveBytes } from "../../../packages/data-model/test/fixtures/archive-writer.ts";
import { validateDocument } from "../../../packages/data-model/src/bson-walk.ts";

import { main as canaryScan } from "../canary-scan.mjs";
import { CANARY_NAMESPACE, main as census } from "../census.mjs";
import {
  CANARY_FILE,
  NAME_REDACTED,
  TOKEN_FILE,
  canaryDocuments,
  createCanaryToken,
  readCanaryFile,
  readCanaryToken,
  scanSinks,
} from "../lib/canary-scan.mjs";

const { EJSON } = BSON;
const censusScript = fileURLToPath(new URL("../census.mjs", import.meta.url));
const scanScript = fileURLToPath(new URL("../canary-scan.mjs", import.meta.url));
const repoRoot = resolve(dirname(censusScript), "../..");
const ARCHIVE_KEY = "mongo/railway-2026-10-01T044029Z.archive.gz";
const FIXTURE = ["--fixture", "--source", "preview"];

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "canary-scan-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function spawn(script, args) {
  const child = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 120_000 });
  return { status: child.status, stdout: child.stdout, stderr: child.stderr };
}

async function inProcess(entry, args, deps = {}) {
  let stdout = "";
  let stderr = "";
  const status = await entry(args, {
    ...deps,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { status, stdout, stderr };
}

/** Plants a canary through the CLI and returns its directory and token. */
async function plant(t) {
  const dir = join(scratch(t), "canary");
  const child = await inProcess(canaryScan, ["plant", "--dir", dir]);
  assert.equal(child.status, 0, child.stderr);
  return { dir, token: readCanaryToken(dir), file: join(dir, CANARY_FILE) };
}

/**
 * The encodings of `token` this suite derives on its own, independently of
 * canaryNeedles: raw, upper case, hex, and base64 or base64url of the token
 * with 0, 1 or 2 bytes before it, as a whole encoded value.
 */
function encodings(token) {
  const bytes = Buffer.from(token, "utf8");
  const hex = bytes.toString("hex");
  const forms = { raw: token, upper: token.toUpperCase(), hex, hex_upper: hex.toUpperCase() };
  for (const shift of [0, 1, 2]) {
    const framed = Buffer.concat([Buffer.from("xyz".slice(0, shift)), bytes, Buffer.from("tail")]);
    forms[`base64_${shift}`] = framed.toString("base64");
    forms[`base64url_${shift}`] = framed.toString("base64url");
  }
  const escape = (upper) =>
    [...token]
      .map((c) => {
        const code = c.charCodeAt(0).toString(16).padStart(4, "0");
        return `\\u${upper ? code.toUpperCase() : code}`;
      })
      .join("");
  forms.json_escaped = escape(false);
  forms.json_escaped_upper = escape(true);
  return forms;
}

/** True when `text` holds `token` in any encoding this suite knows. */
function holdsToken(text, token) {
  return Object.values(encodings(token)).some((form) => text.includes(form));
}

function assertNoToken(label, text, token) {
  assert.equal(holdsToken(text, token), false, `${label} must not hold the canary token`);
}

/**
 * Checks a run's stdout and stderr for the token first, so that no later
 * assertion can print the token in a failure message.
 */
function clean(label, child, token) {
  assertNoToken(`${label} stdout`, child.stdout, token);
  assertNoToken(`${label} stderr`, child.stderr, token);
  return child;
}

/** An empty ledger entries directory: no apply, so any archive key passes. */
function emptyLedger(t) {
  const dir = join(scratch(t), "entries");
  mkdirSync(dir);
  return dir;
}

function filesUnder(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort();
}

test("plant writes a private per-run token and documents that carry it wherever a value can sit", async (t) => {
  const dir = join(scratch(t), "canary");
  const child = await inProcess(canaryScan, ["plant", "--dir", dir]);
  // Plant prints a fixed line and nothing else, so comparing it prints no token.
  assert.equal(child.stdout, "canary-scan: planted 3 canary documents\n");
  assert.equal(child.stderr, "");
  assert.equal(child.status, 0);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(dir).sort(), [CANARY_FILE, TOKEN_FILE].sort());
  for (const name of [CANARY_FILE, TOKEN_FILE]) assert.equal(statSync(join(dir, name)).mode & 0o777, 0o600, name);

  const token = readCanaryToken(dir);
  assert.equal(/^[0-9a-f]{32}$/.test(token), true, "the token is 32 lowercase hex");
  clean("plant", child, token);

  const documents = readCanaryFile(join(dir, CANARY_FILE));
  assert.equal(documents.length, 3);
  for (const bytes of documents) validateDocument(bytes);
  const [first, second, third] = documents.map((bytes) => BSON.deserialize(bytes, { promoteBuffers: true }));
  const placed = {
    "a string _id": first._id === token,
    "a string value": first.value === token,
    "a string value between characters JSON escapes": first.text.includes(`"${token}"`),
    "an array item": first.items[0] === token,
    "a string in a subdocument array item": first.items[1].value === token,
    "an undeclared top-level name and its value": second[token] === token,
    "a name and value in a map-like subdocument": second.mixed[token] === token,
    "a nested name and its array item": second.mixed.nested[token][0] === token,
    "a binary payload": Buffer.isBuffer(third.payload) && third.payload.equals(Buffer.from(token)),
    "a name in a subdocument array item": third.tags[0][token] === true,
  };
  for (const [where, ok] of Object.entries(placed)) assert.equal(ok, true, `the token is in ${where}`);

  // Every run plants a fresh token.
  const again = await plant(t);
  assert.equal(again.token === token, false, "two plants must not share a token");
});

test("plant refuses a directory that is not new or empty", async (t) => {
  const root = scratch(t);
  const full = join(root, "full");
  mkdirSync(full);
  writeFileSync(join(full, "keep"), "kept\n");
  const file = join(root, "file");
  writeFileSync(file, "a file\n");
  const link = join(root, "link");
  mkdirSync(join(root, "target"));
  symlinkSync(join(root, "target"), link);
  for (const [dir, code] of [
    [full, "CANARY_DIR_NOT_EMPTY"],
    [file, "CANARY_DIR_INVALID"],
    [link, "CANARY_DIR_INVALID"],
    [join(root, "missing", "canary"), "CANARY_DIR_INVALID"],
  ]) {
    const child = await inProcess(canaryScan, ["plant", "--dir", dir]);
    assert.equal(child.status, 2, code);
    assert.match(child.stderr, new RegExp(`^canary-scan: ${code}: `));
  }
  assert.deepEqual(readdirSync(full), ["keep"]);
  assert.deepEqual(readdirSync(join(root, "target")), []);
});

test("the scan finds the token in every encoding a sink could hold it in, at any offset", (t) => {
  const dir = scratch(t);
  const token = createCanaryToken();
  const other = createCanaryToken();
  const forms = encodings(token);
  // Canonical and relaxed EJSON of the planted documents: a reporter that
  // dumped a document would write this (the binary payload as base64).
  for (const [name, mode] of [
    ["ejson_canonical", { relaxed: false }],
    ["ejson_relaxed", { relaxed: true }],
  ]) {
    forms[name] = canaryDocuments(token)
      .map((bytes) => EJSON.stringify(BSON.deserialize(bytes), mode))
      .join("\n");
  }
  const third = canaryDocuments(token)[2];
  const payloadOnly = EJSON.stringify({ payload: BSON.deserialize(third).payload }, { relaxed: false });
  forms.ejson_binary_only = payloadOnly;
  assert.equal(payloadOnly.includes(token), false, "the binary-only form holds no raw token");

  for (const [name, form] of Object.entries(forms)) {
    const file = join(dir, `${name}.txt`);
    writeFileSync(file, `prefix ${name} ${form} suffix\n`);
    const { files, hits } = scanSinks(token, [file]);
    assert.equal(files, 1, name);
    assert.deepEqual(hits, [file], `the ${name} form must be found`);
    // A different token's scan of the same file finds nothing.
    assert.equal(scanSinks(other, [file]).hits.length, 0, `${name} must not match another token`);
  }

  // A near miss is not a hit: one character changed, or the token cut short.
  const flipped = `${token.slice(0, -1)}${token.endsWith("0") ? "1" : "0"}`;
  writeFileSync(join(dir, "near.txt"), `${flipped}\n${token.slice(0, 24)}\n`);
  assert.equal(scanSinks(token, [join(dir, "near.txt")]).hits.length, 0);
});

test("the scan CLI passes clean sinks and names only the file a leaking reporter wrote", async (t) => {
  const { dir, token } = await plant(t);
  const sinks = join(scratch(t), "sinks");
  mkdirSync(join(sinks, "contracts"), { recursive: true });
  writeFileSync(join(sinks, "census.json"), '{"totals":{"documents":3}}\n');
  writeFileSync(join(sinks, "census.md"), "# Migration census\n");
  writeFileSync(join(sinks, "contracts", "gogocash.users.json"), "{}\n");
  const summary = join(scratch(t), "summary.md");
  writeFileSync(summary, "## Migration census\n- Census documents: 3\n");

  let child = clean("scan", await inProcess(canaryScan, ["scan", "--dir", dir, sinks, summary]), token);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, "canary-scan: no sink holds the canary token (4 files scanned)\n");
  assert.equal(child.stderr, "");

  // A deliberately leaking reporter: it dumps a canary document as EJSON.
  const leak = join(sinks, "contracts", "leaky-report.json");
  writeFileSync(leak, EJSON.stringify(BSON.deserialize(canaryDocuments(token)[1])));
  child = clean("leaking scan", spawn(scanScript, ["scan", "--dir", dir, sinks, summary]), token);
  assert.equal(child.status, 1);
  assert.equal(child.stdout, "");
  assert.equal(
    child.stderr,
    `canary-scan: the canary token is in ${leak}\ncanary-scan: 1 of 5 files hold the canary token\n`,
  );
  rmSync(leak);

  // A file whose own name holds the token is a hit, named by its directory.
  writeFileSync(join(sinks, `${token}.json`), "{}\n");
  child = clean("name scan", spawn(scanScript, ["scan", "--dir", dir, sinks]), token);
  assert.equal(child.status, 1);
  assert.equal(
    child.stderr,
    `canary-scan: the canary token is in ${join(sinks, NAME_REDACTED)}\ncanary-scan: 1 of 4 files hold the canary token\n`,
  );
  rmSync(join(sinks, `${token}.json`));

  // A file named twice, directly and through its directory, is read once.
  child = clean("twice", await inProcess(canaryScan, ["scan", "--dir", dir, sinks, join(sinks, "census.json")]), token);
  assert.equal(child.stdout, "canary-scan: no sink holds the canary token (3 files scanned)\n");
});

test("the scan CLI fails closed on a missing or linked sink and on an unusable canary", async (t) => {
  const { dir, token } = await plant(t);
  const root = scratch(t);
  const cleanFile = join(root, "clean.json");
  writeFileSync(cleanFile, "{}\n");
  symlinkSync(cleanFile, join(root, "link.json"));

  const scan = async (args) => clean(args.join(" "), await inProcess(canaryScan, args), token);
  let child = await scan(["scan", "--dir", dir, join(root, "missing.json")]);
  assert.equal(child.status, 2);
  assert.match(child.stderr, /^canary-scan: SINK_MISSING: /);
  child = await scan(["scan", "--dir", dir, join(root, "link.json")]);
  assert.equal(child.status, 2);
  assert.match(child.stderr, /^canary-scan: SINK_IS_LINK: /);
  for (const args of [
    [],
    ["scan"],
    ["scan", "--dir", dir],
    ["scan", "--dir", "--sink", cleanFile],
    ["plant", "--dir", join(root, "new"), cleanFile],
    ["sweep", "--dir", dir, cleanFile],
  ]) {
    child = await scan(args);
    assert.equal(child.status, 2, args.join(" "));
    assert.match(child.stderr, /^usage: node scripts\/migration\/canary-scan\.mjs/);
  }

  // A canary file that lost the token would make every scan pass: refused.
  const hollow = join(root, "hollow");
  mkdirSync(hollow, { mode: 0o700 });
  writeFileSync(join(hollow, TOKEN_FILE), `${token}\n`);
  writeFileSync(join(hollow, CANARY_FILE), canaryDocuments(createCanaryToken())[0]);
  child = await scan(["scan", "--dir", hollow, cleanFile]);
  assert.equal(child.status, 2);
  assert.match(child.stderr, /^canary-scan: CANARY_FILE_WITHOUT_TOKEN: /);

  // A token file that is not one 32-hex token, or none at all.
  writeFileSync(join(hollow, TOKEN_FILE), "not-a-token\n");
  child = await scan(["scan", "--dir", hollow, cleanFile]);
  assert.equal(child.status, 2);
  assert.match(child.stderr, /^canary-scan: CANARY_TOKEN_INVALID: /);
  rmSync(join(hollow, TOKEN_FILE));
  child = await scan(["scan", "--dir", hollow, cleanFile]);
  assert.equal(child.status, 2);
  assert.match(child.stderr, /^canary-scan: CANARY_TOKEN_UNREADABLE: /);
});

test("census --canary-file counts the canary, keeps it out of blockers, reconciliation and contracts, and the scan passes", async (t) => {
  const { dir, token, file } = await plant(t);
  const root = scratch(t);
  const baseline = spawn(censusScript, [...FIXTURE, "--out", join(root, "baseline")]);
  const child = clean("census", spawn(censusScript, [...FIXTURE, "--out", join(root, "out"), "--canary-file", file]), token);
  // The fixture trips two blockers on purpose; the canary adds none.
  assert.equal(baseline.status, 3, baseline.stderr);
  assert.equal(child.status, 3, child.stderr);
  assert.match(child.stdout, /census: wrote census\.json, census\.md and 6 contracts to /);
  assert.match(child.stdout, /\(9 namespaces, 31 documents, 2 blockers, 3 canary documents\)\n$/);

  const read = (name) => JSON.parse(readFileSync(join(root, name, "census.json"), "utf8"));
  const before = read("baseline");
  const after = read("out");
  assert.deepEqual(after.blockers, before.blockers);
  assert.equal(after.totals.namespaces, before.totals.namespaces + 1);
  assert.equal(after.totals.documents, before.totals.documents + 3);

  const namespaces = after.sections.namespaces;
  assert.deepEqual(namespaces.canary, [{ ns: CANARY_NAMESPACE, documents: 3 }]);
  assert.deepEqual(
    namespaces.databases.find((d) => d.db === "sync_canary"),
    { db: "sync_canary", status: "canary", collections: 1, views: 0, documents: 3 },
  );
  assert.equal("canary" in before.sections.namespaces, false, "no canary, no canary list");

  const writerMap = after.sections.writer_map;
  assert.deepEqual(writerMap.namespaces.find((n) => n.ns === CANARY_NAMESPACE), {
    ns: CANARY_NAMESPACE,
    status: "canary",
    documents: 3,
  });
  assert.equal(writerMap.unknown_namespaces, before.sections.writer_map.unknown_namespaces);
  assert.equal(writerMap.canary_namespaces, 1);
  assert.equal("canary_namespaces" in before.sections.writer_map, false);

  // The census walked the canary: its names became tokens, never themselves.
  const keys = after.sections.keys.namespaces.find((n) => n.ns === CANARY_NAMESPACE);
  const paths = keys.paths.map((p) => p.path.join("/"));
  for (const path of ["_id", "value", "items/*", "mixed/<key:opaque>", "payload", "<key:opaque>"]) {
    assert.ok(paths.includes(path), `the canary path ${path} is in the key census`);
  }

  // No contract for the synthetic namespace: the same files as without it.
  assert.deepEqual(filesUnder(join(root, "out")), filesUnder(join(root, "baseline")));

  // Every sink of the run: the outputs, the captured stdout and stderr, and a
  // staged step summary.
  const log = join(root, "census-output.log");
  writeFileSync(log, `${child.stdout}${child.stderr}`);
  const summary = join(root, "summary.md");
  writeFileSync(summary, `## Migration census\n- Census documents: ${after.totals.documents}\n`);
  const scan = clean("scan", spawn(scanScript, ["scan", "--dir", dir, join(root, "out"), log, summary]), token);
  assert.equal(scan.status, 0, scan.stderr);
  assert.equal(scan.stdout, "canary-scan: no sink holds the canary token (10 files scanned)\n");

  // A reporter that leaks one name, as upper-case hex, fails it.
  const markdown = join(root, "out", "census.md");
  writeFileSync(markdown, `${readFileSync(markdown, "utf8")}\n${Buffer.from(token).toString("hex").toUpperCase()}\n`);
  const leaked = clean("leaked scan", spawn(scanScript, ["scan", "--dir", dir, join(root, "out"), log, summary]), token);
  assert.equal(leaked.status, 1);
  assert.equal(
    leaked.stderr,
    `canary-scan: the canary token is in ${markdown}\ncanary-scan: 1 of 10 files hold the canary token\n`,
  );
});

test("census refuses a missing or malformed canary file before anything is created, in --check-args too", async (t) => {
  const { file } = await plant(t);
  const root = scratch(t);
  const truncated = join(root, "truncated.bson");
  writeFileSync(truncated, readFileSync(file).subarray(0, 20));
  const empty = join(root, "empty.bson");
  writeFileSync(empty, "");
  const garbage = join(root, "garbage.bson");
  writeFileSync(garbage, Buffer.from([0x06, 0, 0, 0, 0x02, 0]));
  const directory = join(root, "directory");
  mkdirSync(directory);

  for (const [canary, code] of [
    [join(root, "missing.bson"), "CANARY_FILE_UNREADABLE"],
    [truncated, "CANARY_FILE_INVALID"],
    [empty, "CANARY_FILE_INVALID"],
    [garbage, "CANARY_FILE_INVALID"],
    [directory, "CANARY_FILE_INVALID"],
  ]) {
    for (const mode of [[], ["--check-args"]]) {
      const out = join(root, `out-${code}-${mode.length}`);
      const child = await inProcess(census, [...mode, ...FIXTURE, "--out", out, "--canary-file", canary]);
      assert.equal(child.status, 2, `${code} ${mode.join("")}`);
      assert.match(child.stderr, new RegExp(`^census: ${code}: `));
      assert.equal(existsSync(out), false, "nothing is created");
    }
  }

  const ok = await inProcess(census, ["--check-args", ...FIXTURE, "--out", join(root, "checked"), "--canary-file", file]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, "census: arguments ok\n");
  assert.equal(existsSync(join(root, "checked")), false);

  const twice = await inProcess(census, [...FIXTURE, "--out", join(root, "twice"), "--canary-file", file, "--canary-file", file]);
  assert.equal(twice.status, 2);
  assert.match(twice.stderr, /^usage: node scripts\/migration\/census\.mjs/);
});

test("an archive that already holds the canary namespace stops the census", async (t) => {
  const { file } = await plant(t);
  const root = scratch(t);
  const [db, collection] = [CANARY_NAMESPACE.slice(0, CANARY_NAMESPACE.indexOf(".")), CANARY_NAMESPACE.slice(CANARY_NAMESPACE.indexOf(".") + 1)];
  const archive = join(root, "archive.bin");
  writeFileSync(
    archive,
    archiveBytes({
      namespaces: [{ db, collection }],
      blocks: [{ db, collection, docs: [BSON.serialize({ _id: 1 })] }, { db, collection, eof: true }],
    }),
  );
  const child = await inProcess(
    census,
    [
      "--archive",
      archive,
      "--archive-key",
      ARCHIVE_KEY,
      "--expect-db",
      "gogocash",
      "--source",
      "preview",
      "--out",
      join(root, "out"),
      "--canary-file",
      file,
    ],
    { ledgerEntriesDir: emptyLedger(t) },
  );
  assert.equal(child.status, 1, child.stderr);
  assert.equal(child.stderr, `census: CANARY_NAMESPACE_IN_ARCHIVE: ${CANARY_NAMESPACE}\n`);
  assert.deepEqual(readdirSync(join(root, "out")), [], "nothing is written");
});

test("the canary namespace names no code-contracted collection", () => {
  // A contracted name would join the money, uniqueness and reference scans
  // and mark that collection observed.
  const contracts = join(repoRoot, "packages", "db", "contracts", "code");
  const collection = CANARY_NAMESPACE.slice(CANARY_NAMESPACE.indexOf(".") + 1);
  const names = readdirSync(contracts)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(join(contracts, name), "utf8")).namespace.collection);
  assert.ok(names.length > 0);
  assert.equal(names.includes(collection), false);
});
