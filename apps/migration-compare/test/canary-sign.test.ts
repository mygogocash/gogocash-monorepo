// K10 (#3017): `canary sign` and `canary verify`. The Ed25519 signing key is
// read from a regular 0600 file opened without following links, and never
// printed; the detached signature is base64 over the exact manifest bytes,
// and round-trips through loadCanaryManifest. Every key here is generated
// for this run only.

import assert from "node:assert/strict";
import { generateKeyPairSync, verify, type KeyObject } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  ed25519Verifier,
  loadCanaryManifest,
  ManifestError,
} from "../src/canary/manifest.ts";
import { planCanaries, seedOfHex } from "../src/canary/plan.ts";
import {
  CanarySignError,
  checkBeforeSigning,
  readSigningKey,
  signatureFileOf,
  type CanarySignErrorCode,
} from "../src/canary/sign.ts";
import { EXIT, main } from "../src/main.ts";

// A past night, so canary verify (which takes now as the run start) accepts
// the manifest's created_at.
const NIGHT = "2026-10-02";
const ARCHIVE_KEY = "mongo/gogocash-production-2026-10-02T190000Z.archive.gz";
const CREATED_MS = Date.UTC(2026, 9, 2, 19, 30, 0);
const EXPECT = { night: NIGHT, archiveKey: ARCHIVE_KEY, runStartedAtMs: CREATED_MS + 60_000, database: "gogocash" };
const PLAN = planCanaries({
  night: NIGHT,
  database: "gogocash",
  seed: seedOfHex("c0de".repeat(16))!,
  count: 3,
  manifest: { archiveKey: ARCHIVE_KEY, createdAtMs: CREATED_MS },
});
const MANIFEST = PLAN.manifestBytes!;

const pair = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
const PRIVATE_PEM = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const publicPem = (key: KeyObject) => key.export({ type: "spki", format: "pem" }).toString();
/** A line of the private key's base64 body, which output must never hold. */
const KEY_LINE = PRIVATE_PEM.split("\n")[1]!;

let dir: string;
let keyFile: string;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "canary-sign-"));
  keyFile = join(dir, "signing.pem");
  writeFileSync(keyFile, PRIVATE_PEM, { mode: 0o600 });
  chmodSync(keyFile, 0o600);
});
after(() => rmSync(dir, { recursive: true, force: true }));

function codeOf(fn: () => unknown): CanarySignErrorCode {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof CanarySignError, `expected a CanarySignError, got ${String(error)}`);
    assert.equal(error.message, error.code);
    return error.code;
  }
  assert.fail("expected the key to be refused");
}

/** A key file of `mode` holding `text`. */
function keyFileOf(name: string, text: string, mode = 0o600): string {
  const path = join(dir, name);
  writeFileSync(path, text, { mode });
  chmodSync(path, mode);
  return path;
}

test("plan, then sign, then loadCanaryManifest round-trips with the matching public key", () => {
  const signature = signatureFileOf(MANIFEST, readSigningKey(keyFile));
  const text = new TextDecoder().decode(signature);
  assert.match(text, /^[A-Za-z0-9+/]{86}==\n$/);
  const raw = Buffer.from(text.trim(), "base64");
  assert.equal(raw.length, 64);
  assert.ok(verify(null, MANIFEST, pair.publicKey, raw), "not a signature over the exact bytes");

  const loaded = loadCanaryManifest(MANIFEST, signature, ed25519Verifier(publicPem(pair.publicKey)), EXPECT);
  assert.deepEqual(loaded.entries, PLAN.entries);
});

test("the wrong public key, or one changed byte, is signature-invalid", () => {
  const signature = signatureFileOf(MANIFEST, readSigningKey(keyFile));
  const wrong = () =>
    loadCanaryManifest(MANIFEST, signature, ed25519Verifier(publicPem(other.publicKey)), EXPECT);
  assert.throws(wrong, (error: unknown) => error instanceof ManifestError && error.code === "signature-invalid");
  const changed = new Uint8Array(MANIFEST);
  changed[changed.length - 2] = 0x20;
  assert.throws(
    () => loadCanaryManifest(changed, signature, ed25519Verifier(publicPem(pair.publicKey)), EXPECT),
    (error: unknown) => error instanceof ManifestError && error.code === "signature-invalid",
  );
});

test("a key file of mode 0644, a symlink, a directory, a missing file or a non-Ed25519 key is refused", () => {
  assert.equal(codeOf(() => readSigningKey(keyFileOf("open.pem", PRIVATE_PEM, 0o644))), "key-mode");
  assert.equal(codeOf(() => readSigningKey(keyFileOf("group.pem", PRIVATE_PEM, 0o640))), "key-mode");
  const link = join(dir, "link.pem");
  symlinkSync(keyFile, link);
  assert.equal(codeOf(() => readSigningKey(link)), "key-symlink");
  const folder = join(dir, "folder.pem");
  mkdirSync(folder, { mode: 0o700 });
  assert.equal(codeOf(() => readSigningKey(folder)), "key-not-regular");
  assert.equal(codeOf(() => readSigningKey(join(dir, "absent.pem"))), "key-unreadable");
  assert.equal(codeOf(() => readSigningKey(keyFileOf("junk.pem", "not a key\n"))), "key-invalid");
  const p256 = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" });
  assert.equal(codeOf(() => readSigningKey(keyFileOf("p256.pem", p256.toString()))), "key-invalid");
  // A public key is not a signing key.
  assert.equal(codeOf(() => readSigningKey(keyFileOf("public.pem", publicPem(pair.publicKey)))), "key-invalid");
});

test("only a manifest the loader would accept is signed", () => {
  assert.equal(checkBeforeSigning(MANIFEST).entries.length, 3);
  const json = JSON.parse(new TextDecoder().decode(MANIFEST)) as Record<string, unknown>;
  for (const [bytes, code] of [
    [new TextEncoder().encode("not json"), "malformed"],
    [new TextEncoder().encode(JSON.stringify({ ...json, format: "other/v1" })), "format"],
    [new TextEncoder().encode(JSON.stringify({ ...json, night: "2026-10-01" })), "night-mismatch"],
    [new TextEncoder().encode(JSON.stringify({ ...json, entries: [] })), "empty"],
    [
      new TextEncoder().encode(
        JSON.stringify({ ...json, entries: [{ ...(json.entries as object[])[0], target: "typed" }] }),
      ),
      "entry-invalid",
    ],
  ] as const) {
    assert.throws(
      () => checkBeforeSigning(bytes),
      (error: unknown) => error instanceof ManifestError && error.code === code,
      code,
    );
  }
});

// --- The CLI ----------------------------------------------------------------

async function run(argv: readonly string[], env: Record<string, string | undefined>) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(argv, env, {
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  const text = [...stdout, ...stderr].join("\n");
  assert.ok(!text.includes(dir), "output named a path");
  assert.ok(!text.includes(KEY_LINE), "output echoed the signing key");
  assert.ok(!text.includes("PRIVATE KEY"), "output echoed the signing key");
  return { code, text };
}

test("canary sign writes a detached signature that canary verify and the night's loader accept", async () => {
  const manifestPath = join(dir, "cli.manifest.json");
  const signaturePath = join(dir, "cli.manifest.sig");
  const publicKeyPath = join(dir, "cli.pub.pem");
  writeFileSync(manifestPath, MANIFEST);
  writeFileSync(publicKeyPath, publicPem(pair.publicKey));

  const signed = await run(
    ["canary", "sign", "--manifest", manifestPath, "--signature-out", signaturePath],
    { COMPARE_CANARY_SIGNING_KEY_FILE: keyFile },
  );
  assert.equal(signed.code, 0, signed.text);
  assert.match(signed.text, /canary manifest signed: 3 entries/);
  const signature = new Uint8Array(readFileSync(signaturePath));
  const loaded = loadCanaryManifest(MANIFEST, signature, ed25519Verifier(publicPem(pair.publicKey)), EXPECT);
  assert.deepEqual(loaded.entries, PLAN.entries);

  const verifyArgv = [
    "canary",
    "verify",
    "--manifest",
    manifestPath,
    "--signature",
    signaturePath,
    "--archive-key",
    ARCHIVE_KEY,
    "--database",
    "gogocash",
  ];
  const ok = await run(verifyArgv, { COMPARE_CANARY_PUBLIC_KEY_FILE: publicKeyPath });
  assert.equal(ok.code, 0, ok.text);
  assert.match(ok.text, /canary verify PASS: 3 entries/);

  const wrongKeyPath = join(dir, "cli.other.pub.pem");
  writeFileSync(wrongKeyPath, publicPem(other.publicKey));
  const wrong = await run(verifyArgv, { COMPARE_CANARY_PUBLIC_KEY_FILE: wrongKeyPath });
  assert.equal(wrong.code, EXIT.FAIL, wrong.text);
  assert.match(wrong.text, /manifest invalid: signature-invalid/);

  const otherDb = await run(
    verifyArgv.map((arg) => (arg === "gogocash" ? "test" : arg)),
    { COMPARE_CANARY_PUBLIC_KEY_FILE: publicKeyPath },
  );
  assert.equal(otherDb.code, EXIT.FAIL, otherDb.text);
  assert.match(otherDb.text, /manifest invalid: entry-outside-canary/);
});

test("canary sign refuses an unusable key or manifest with exit 2 and writes no signature", async () => {
  const manifestPath = join(dir, "refused.manifest.json");
  writeFileSync(manifestPath, MANIFEST);
  const junkPath = join(dir, "refused.junk.json");
  writeFileSync(junkPath, "{}");
  const signaturePath = join(dir, "refused.sig");
  const argv = (manifest = manifestPath, out = signaturePath) => [
    "canary",
    "sign",
    "--manifest",
    manifest,
    "--signature-out",
    out,
  ];
  const link = join(dir, "refused.link.pem");
  symlinkSync(keyFile, link);
  for (const [env, args, rule] of [
    [{}, argv(), /COMPARE_CANARY_SIGNING_KEY_FILE is not set/],
    [{ COMPARE_CANARY_SIGNING_KEY_FILE: "" }, argv(), /COMPARE_CANARY_SIGNING_KEY_FILE is not set/],
    [{ COMPARE_CANARY_SIGNING_KEY_FILE: keyFileOf("cli-open.pem", PRIVATE_PEM, 0o644) }, argv(), /COMPARE_CANARY_SIGNING_KEY_FILE: key-mode/],
    [{ COMPARE_CANARY_SIGNING_KEY_FILE: link }, argv(), /COMPARE_CANARY_SIGNING_KEY_FILE: key-symlink/],
    [{ COMPARE_CANARY_SIGNING_KEY_FILE: keyFile }, argv(junkPath), /--manifest: manifest-invalid malformed/],
    [{ COMPARE_CANARY_SIGNING_KEY_FILE: keyFile }, argv(join(dir, "absent.json")), /--manifest cannot be read/],
    [{ COMPARE_CANARY_SIGNING_KEY_FILE: keyFile }, argv(manifestPath, manifestPath), /must differ/],
    [{ COMPARE_CANARY_SIGNING_KEY_FILE: keyFile }, argv().slice(0, -1), /--signature-out needs a value/],
  ] as const) {
    const { code, text } = await run(args, env);
    assert.equal(code, EXIT.USAGE, text);
    assert.match(text, rule);
  }
  assert.equal(existsSync(signaturePath), false);
  assert.deepEqual(new Uint8Array(readFileSync(manifestPath)), MANIFEST);
});
