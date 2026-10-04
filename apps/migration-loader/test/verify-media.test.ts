// The non-gating media-reference report in the D3 verify suite (#3022, plan
// section 6 step 3), on PGlite, under the founder decision of 2026-10-04:
// per (namespace, field) of the api's stored-media fields, archive against
// target, it fails only when the target holds more dangling values (any
// value that is neither empty nor a canonical R2 ref) than the archive, or
// with --previous-verify than the previous report's target. It is
// gating:false: it never fails the verify's result and is never SKIPPED.
// The base load is the clean #3029 synthetic archive plus synthetic banners
// and offers with gcs, local, drive_id, R2 and other values. No report or
// output line carries a planted value or a fixture canary.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { PGlite } from "@electric-sql/pglite";

import { archiveBytes, type ArchiveBlock } from "../../../packages/data-model/test/fixtures/archive-writer.ts";
import { arr, doc, int32, nul, objectId, str } from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";
import { main } from "../src/cli.ts";
import { loadInputs } from "../src/inputs.ts";
import { loadArchive, type LoadReport } from "../src/load.ts";
import {
  classifyStoredMediaValue,
  mediaKindOf,
  R2_MEDIA_ORIGIN,
  STORED_MEDIA_KINDS,
  STORED_MEDIA_TARGET_SPECS,
} from "../src/media-targets.ts";
import { pglitePort } from "../src/ports/pglite.ts";
import { MediaCheck, previousMedia } from "../src/verify-media.ts";
import { verifyLoad, type VerifyOptions, type VerifyReport } from "../src/verify.ts";
import {
  assertNoCanary,
  chunks,
  cleanDocs,
  EXPECT_DB,
  namespaces,
  REPO_ROOT,
  type FixtureDoc,
} from "./support/loader-archive.ts";

const inputs = loadInputs({ registerStatus: "any" });
const scratch = mkdtempSync(join(tmpdir(), "loader-verify-media-"));

// Synthetic stored-media values, one of each kind; none may reach a report.
const GCS = "https://storage.googleapis.com/synthetic-bucket/banner-home/b1.png";
const GCS_2 = "https://storage.googleapis.com/synthetic-bucket/banner-home/b3.png";
const LOCAL = "local-media:banner-home/synthetic-b1.png";
const DRIVE = "1SyntheticDriveFileIdAbc";
const R2 = "https://media.gogocash.co/banner-home/synthetic-b1.webp";
const R2_DOT = "https://media.gogocash.co/brands/../synthetic-o1.webp";
const STAGING = "https://media-staging.gogocash.co/banner-home/synthetic-b2.webp";
const OTHER = "https://example.invalid/synthetic-b2.png";
const PLANTED = [GCS, GCS_2, LOCAL, DRIVE, R2, R2_DOT, STAGING, OTHER, "synthetic-bucket", "synthetic-b"];

const ID_META = JSON.stringify({
  options: {},
  indexes: [{ v: { $numberInt: "2" }, key: { _id: { $numberInt: "1" } }, name: "_id_" }],
});

const idBytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

function mediaDocs(): FixtureDoc[] {
  const of = (collection: string, ...elements: Uint8Array[]): FixtureDoc => ({ db: EXPECT_DB, collection, raw: doc(...elements) });
  return [
    ...cleanDocs(),
    of(
      "banners",
      objectId("_id", idBytes("5f00000000000000000000c1")),
      str("image_1", GCS),
      str("image_2", LOCAL),
      str("image_3", DRIVE),
      str("image_4", R2),
    ),
    of(
      "banners",
      objectId("_id", idBytes("5f00000000000000000000c2")),
      str("image_1", R2),
      str("image_2", ""),
      nul("image_3"),
      str("image_4", OTHER),
      str("image_5", STAGING),
    ),
    of("banners", objectId("_id", idBytes("5f00000000000000000000c3"))),
    of(
      "offers",
      objectId("_id", idBytes("5f00000000000000000000d1")),
      // Distinct (source, offer_id): the code unique source_1_offer_id_1 holds a missing pair as one value.
      str("source", "synthetic"),
      int32("offer_id", 1),
      str("logo", GCS),
      str("logo_desktop", DRIVE),
      str("logo_mobile", LOCAL),
      str("banner", R2),
      str("logo_circle", R2_DOT),
    ),
    of(
      "offers",
      objectId("_id", idBytes("5f00000000000000000000d2")),
      str("source", "synthetic"),
      int32("offer_id", 2),
      str("logo", R2),
    ),
  ];
}

/** A mongodump archive of `docs` under the fixture's prelude plus banners and offers. */
function archiveWithMedia(docs: readonly FixtureDoc[]): Uint8Array {
  const prelude = [
    ...namespaces(),
    { db: EXPECT_DB, collection: "banners", type: "collection", metadata: ID_META },
    { db: EXPECT_DB, collection: "offers", type: "collection", metadata: ID_META },
  ];
  const byNs = new Map<string, Uint8Array[]>();
  for (const item of docs) {
    const key = `${item.db}.${item.collection}`;
    byNs.set(key, [...(byNs.get(key) ?? []), item.raw]);
  }
  const blocks: ArchiveBlock[] = [];
  for (const { db, collection } of prelude) {
    const body = byNs.get(`${db}.${collection}`);
    if (body !== undefined) blocks.push({ db, collection, docs: body });
  }
  for (const { db, collection, type } of prelude) {
    if (type !== "view") blocks.push({ db, collection, eof: true });
  }
  return archiveBytes({ serverVersion: "8.0.28", namespaces: prelude, blocks });
}

const archive = archiveWithMedia(mediaDocs());

let base: PGlite;
let loadReport: LoadReport;

test.before(async () => {
  base = new PGlite();
  const port = await pglitePort({ db: base });
  loadReport = await loadArchive({
    archive: chunks(archive),
    port,
    contracts: inputs.contracts,
    domains: inputs.domains,
    register: inputs.register,
    expectDb: EXPECT_DB,
    spoolDir: mkdtempSync(join(scratch, "load-")),
    runKey: randomBytes(32),
    scope: "present",
  });
  await port.close();
  assert.equal(loadReport.result, "PASS", JSON.stringify(loadReport.failure));
});

test.after(async () => {
  await base?.close();
  rmSync(scratch, { recursive: true, force: true });
});

/** The table of `ns` whose name ends in `.suffix`, from the load report. */
function tableOf(ns: string, suffix: string): string {
  const entry = loadReport.namespaces.find((found) => found.ns === ns);
  assert.ok(entry, `${ns} reported`);
  const table = Object.keys(entry.rows).find((name) => name.endsWith(`.${suffix}`));
  assert.ok(table, `${ns} has ${suffix}`);
  return table;
}

const quoted = (qualified: string) => {
  const at = qualified.indexOf(".");
  return `"${qualified.slice(0, at)}"."${qualified.slice(at + 1)}"`;
};

function assertValueFree(text: string, where: string): void {
  assertNoCanary(text, where);
  for (const value of PLANTED) assert.ok(!text.includes(value), `${where} leaks a planted media value`);
}

async function verifyAfter(
  plant?: (db: PGlite) => Promise<void>,
  extra: Partial<VerifyOptions> = {},
): Promise<VerifyReport> {
  // clone() is typed as the interface; it returns a PGlite.
  const db = (await base.clone()) as PGlite;
  try {
    if (plant !== undefined) await plant(db);
    const port = await pglitePort({ db });
    const verified = await verifyLoad({
      archive: chunks(archive),
      port,
      contracts: inputs.contracts,
      domains: inputs.domains,
      register: inputs.register,
      expectDb: EXPECT_DB,
      spoolDir: mkdtempSync(join(scratch, "verify-")),
      runKey: randomBytes(32),
      loadReport,
      scope: "present",
      ...extra,
    });
    await port.close();
    assertValueFree(JSON.stringify(verified), "the verify report");
    return verified;
  } finally {
    await db.close();
  }
}

const check = (report: VerifyReport, id: string) => {
  const found = report.checks.find((entry) => entry.id === id);
  assert.ok(found, `check ${id}`);
  return found;
};

type Kind = "empty" | "r2" | "gcs" | "local" | "drive_id" | "other";
const counts = (some: Partial<Record<Kind, number>>): Record<Kind, number> => ({
  empty: 0,
  r2: 0,
  gcs: 0,
  local: 0,
  drive_id: 0,
  other: 0,
  ...some,
});

/** The planted banners and offers, per field, in spec order. */
const EXPECTED: readonly { ns: string; field: string; kinds: Record<Kind, number> }[] = [
  { ns: "gogocash.banners", field: "image_1", kinds: counts({ gcs: 1, r2: 1, empty: 1 }) },
  { ns: "gogocash.banners", field: "image_2", kinds: counts({ local: 1, empty: 2 }) },
  { ns: "gogocash.banners", field: "image_3", kinds: counts({ drive_id: 1, empty: 2 }) },
  { ns: "gogocash.banners", field: "image_4", kinds: counts({ r2: 1, other: 1, empty: 1 }) },
  // A media-staging URL is R2-hosted but not on the canonical origin.
  { ns: "gogocash.banners", field: "image_5", kinds: counts({ other: 1, empty: 2 }) },
  { ns: "gogocash.offers", field: "logo", kinds: counts({ gcs: 1, r2: 1 }) },
  { ns: "gogocash.offers", field: "logo_desktop", kinds: counts({ drive_id: 1, empty: 1 }) },
  { ns: "gogocash.offers", field: "logo_mobile", kinds: counts({ local: 1, empty: 1 }) },
  { ns: "gogocash.offers", field: "banner", kinds: counts({ r2: 1, empty: 1 }) },
  { ns: "gogocash.offers", field: "banner_mobile", kinds: counts({ empty: 2 }) },
  // A dot segment makes the key name another object: not canonical.
  { ns: "gogocash.offers", field: "logo_circle", kinds: counts({ other: 1, empty: 1 }) },
];

interface MediaFieldLike {
  readonly ns: string;
  readonly field: string;
  readonly archive: Record<Kind, number>;
  readonly target: Record<Kind, number>;
}

const fieldsOf = (report: VerifyReport): readonly MediaFieldLike[] =>
  ((check(report, "media") as { media?: { fields: readonly MediaFieldLike[] } }).media?.fields ?? []);

test("the planted banners and offers are counted per kind, archive and target equal: media PASS with gating:false", async () => {
  const report = await verifyAfter();
  assert.equal(report.result, "PASS", JSON.stringify(report.checks.filter((c) => c.result === "FAIL")));
  const media = check(report, "media");
  assert.equal(media.result, "PASS");
  assert.equal(media.reason, null);
  assert.equal(media.gating, false);
  assert.deepEqual(media.sample, []);
  const fields = fieldsOf(report);
  const planted = fields.filter((entry) => entry.ns === "gogocash.banners" || entry.ns === "gogocash.offers");
  assert.deepEqual(
    planted.map(({ ns, field, archive }) => ({ ns, field, kinds: archive })),
    EXPECTED,
  );
  for (const entry of fields) assert.deepEqual(entry.target, entry.archive, `${entry.ns} ${entry.field}`);
  // The fixture's own stored-media fields are reported too, every document counted.
  assert.ok(fields.some((entry) => entry.ns === "gogocash.users" && entry.field === "avatar_url"));
  assert.ok(fields.some((entry) => entry.ns === "gogocash.withdraws" && entry.field === "slip_file"));
  // No verify check is SKIPPED any more.
  assert.deepEqual(report.checks.filter((c) => c.result === "SKIPPED"), []);
});

test("a target with an extra dangling value is a non-gating media FAIL for that field alone", async () => {
  const banners = quoted(tableOf("gogocash.banners", "banners"));
  const report = await verifyAfter(async (db) => {
    await db.exec(`UPDATE ${banners} SET image_1 = '${GCS_2}' WHERE image_1 IS NULL`);
  });
  const media = check(report, "media");
  assert.equal(media.result, "FAIL");
  assert.equal(media.gating, false);
  assert.equal(media.failures, 1);
  assert.deepEqual(media.sample, [{ ns: "gogocash.banners", id: null, path: "image_1", kind: "dangling-increase" }]);
  const image1 = fieldsOf(report).find((entry) => entry.ns === "gogocash.banners" && entry.field === "image_1");
  assert.deepEqual(image1?.target, counts({ gcs: 2, r2: 1 }));
  // The changed value is I2's failure; media alone never fails the verify.
  assert.equal(check(report, "I2").result, "FAIL");
});

test("an extra target row with a dangling value is counted on the target side: a non-gating media FAIL", async () => {
  const banners = quoted(tableOf("gogocash.banners", "banners"));
  const report = await verifyAfter(async (db) => {
    // A copy of the empty banner under a new id, with a gcs image_1.
    await db.exec(
      `CREATE TEMP TABLE planted AS SELECT * FROM ${banners} WHERE id = '5f00000000000000000000c3';
       UPDATE planted SET id = 'ffffffffffffffffffffffff', image_1 = '${GCS_2}';
       INSERT INTO ${banners} SELECT * FROM planted;`,
    );
  });
  const media = check(report, "media");
  assert.equal(media.result, "FAIL");
  assert.equal(media.gating, false);
  assert.deepEqual(media.sample, [{ ns: "gogocash.banners", id: null, path: "image_1", kind: "dangling-increase" }]);
  const image1 = fieldsOf(report).find((entry) => entry.ns === "gogocash.banners" && entry.field === "image_1");
  assert.deepEqual(image1?.archive, counts({ gcs: 1, r2: 1, empty: 1 }));
  assert.deepEqual(image1?.target, counts({ gcs: 2, r2: 1, empty: 1 }));
  // The row itself is I7's failure.
  assert.equal(check(report, "I7").result, "FAIL");
});

test("a target with fewer dangling values passes the media report", async () => {
  const banners = quoted(tableOf("gogocash.banners", "banners"));
  const report = await verifyAfter(async (db) => {
    await db.exec(`UPDATE ${banners} SET image_3 = '${R2}' WHERE image_3 IS NOT NULL`);
  });
  assert.equal(check(report, "media").result, "PASS");
  assert.equal(check(report, "I2").result, "FAIL");
});

test("--previous-verify: no more dangling values than the previous report's target, or a non-gating FAIL", async () => {
  const clean = await verifyAfter();
  const same = previousMedia(JSON.parse(JSON.stringify(clean)));
  assert.ok(same !== null);
  const again = await verifyAfter(undefined, { previousMedia: same });
  assert.equal(check(again, "media").result, "PASS");
  assert.equal((check(again, "media") as { media?: { previous: boolean } }).media?.previous, true);

  // A previous rehearsal whose target held one gcs value fewer in banners.image_1.
  const lower = lowerPrevious(clean, "gogocash.banners", "image_1");
  const grown = await verifyAfter(undefined, { previousMedia: previousMedia(lower)! });
  const media = check(grown, "media");
  assert.equal(media.result, "FAIL");
  assert.deepEqual(media.sample, [{ ns: "gogocash.banners", id: null, path: "image_1", kind: "dangling-increase:previous" }]);
  // Every gating check passes, so the verify does too.
  assert.equal(grown.result, "PASS");
});

/** `report` as JSON, with one gcs value fewer on the target of (ns, field). */
function lowerPrevious(report: VerifyReport, ns: string, field: string): unknown {
  const copy = JSON.parse(JSON.stringify(report)) as { checks: { id: string; media?: { fields: MediaFieldLike[] } }[] };
  const entry = copy.checks.find((found) => found.id === "media")!.media!.fields.find(
    (found) => found.ns === ns && found.field === field,
  )!;
  assert.ok(entry.target.gcs > 0);
  (entry.target as Record<Kind, number>).gcs -= 1;
  return copy;
}

test("previousMedia takes a version 1 report whose media check carries per-kind counts, else null", () => {
  const fields = [{ ns: "gogocash.banners", field: "image_1", archive: counts({}), target: counts({ gcs: 2, other: 1, r2: 5 }) }];
  const report = (media: unknown) => ({ version: 1, relation: "v1", checks: [{ id: "I1" }, { id: "media", media }] });
  assert.deepEqual(previousMedia(report({ fields, previous: false })), new Map([["gogocash.banners\u0000image_1", 3]]));
  for (const bad of [
    null,
    [],
    { ...report({ fields }), version: 2 },
    { ...report({ fields }), relation: "v2" },
    { version: 1, relation: "v1", checks: [{ id: "media", result: "SKIPPED" }] },
    report({ fields: [{ ...fields[0], target: { ...fields[0]!.target, gcs: -1 } }] }),
    report({ fields: [{ ...fields[0], target: { gcs: 1 } }] }),
    report({ fields: [{ ...fields[0], ns: 3 }] }),
  ]) {
    assert.equal(previousMedia(bad), null, JSON.stringify(bad));
  }
});

test("MediaCheck: each item of an array field, a non-string value as other, the expected database only", () => {
  const media = new MediaCheck(EXPECT_DB);
  const order = doc(
    objectId("_id", idBytes("5f00000000000000000000e1")),
    arr("attachments", (i) => str(i, GCS), (i) => str(i, R2), (i) => nul(i), (i) => int32(i, 5)),
  );
  media.archive(`${EXPECT_DB}.missionorders`, order);
  media.target(`${EXPECT_DB}.missionorders`, order);
  // An attachments value that is not an array holds no item.
  media.archive(`${EXPECT_DB}.missionorders`, doc(str("attachments", GCS)));
  // A number, and bytes that are not UTF-8, are dangling `other`.
  media.archive(`${EXPECT_DB}.users`, doc(int32("avatar_url", 7)));
  media.archive(`${EXPECT_DB}.users`, doc(str("avatar_url", Uint8Array.of(0xff, 0xfe))));
  media.target(`${EXPECT_DB}.users`, doc(str("avatar_url", R2)));
  // Another database's collection of the same name is not the api's.
  media.archive("elsewhere.users", doc(str("avatar_url", GCS)));
  const failures: unknown[] = [];
  const report = media.finish(null, (entries) => failures.push(...entries));
  assert.deepEqual(report, {
    previous: false,
    fields: [
      {
        ns: `${EXPECT_DB}.missionorders`,
        field: "attachments",
        archive: counts({ gcs: 1, r2: 1, empty: 1, other: 1 }),
        target: counts({ gcs: 1, r2: 1, empty: 1, other: 1 }),
      },
      { ns: `${EXPECT_DB}.users`, field: "avatar_url", archive: counts({ other: 2 }), target: counts({ r2: 1 }) },
    ],
  });
  assert.deepEqual(failures, []);
});

test("MediaCheck with a previous report: a field that report does not name counts 0 there", () => {
  const media = new MediaCheck(EXPECT_DB);
  for (const side of ["archive", "target"] as const) {
    media[side](`${EXPECT_DB}.users`, doc(str("avatar_url", GCS)));
    media[side](`${EXPECT_DB}.withdraws`, doc(objectId("_id", idBytes("5f00000000000000000000f1"))));
  }
  // The previous report names banners.image_1 only.
  const previous = previousMedia({
    version: 1,
    relation: "v1",
    checks: [{ id: "media", media: { fields: [{ ns: `${EXPECT_DB}.banners`, field: "image_1", archive: counts({}), target: counts({ gcs: 5 }) }] } }],
  });
  assert.ok(previous !== null);
  const failures: unknown[] = [];
  assert.equal(media.finish(previous, (entries) => failures.push(...entries)).previous, true);
  // One dangling value against 0 fails; no dangling value against 0 does not.
  assert.deepEqual(failures, [{ ns: `${EXPECT_DB}.users`, id: null, path: "avatar_url", kind: "dangling-increase:previous" }]);
});

test("MediaCheck: a field name stored twice is read at its last copy, as the api's js-bson reads it", () => {
  const media = new MediaCheck(EXPECT_DB);
  media.archive(`${EXPECT_DB}.users`, doc(str("avatar_url", GCS), str("avatar_url", R2)));
  media.target(`${EXPECT_DB}.users`, doc(str("avatar_url", R2)));
  media.archive(
    `${EXPECT_DB}.missionorders`,
    doc(arr("attachments", (i) => str(i, GCS)), arr("attachments", (i) => str(i, R2), (i) => str(i, R2))),
  );
  const failures: unknown[] = [];
  const report = media.finish(null, (entries) => failures.push(...entries));
  assert.deepEqual(
    report.fields.map(({ ns, field, archive, target }) => ({ ns, field, archive, target })),
    [
      { ns: `${EXPECT_DB}.missionorders`, field: "attachments", archive: counts({ r2: 2 }), target: counts({}) },
      { ns: `${EXPECT_DB}.users`, field: "avatar_url", archive: counts({ r2: 1 }), target: counts({ r2: 1 }) },
    ],
  );
  assert.deepEqual(failures, []);
});

// ---------------------------------------------------------------- drift against the api

const drift = mkdtempSync(join(tmpdir(), "loader-media-drift-"));
test.after(() => rmSync(drift, { recursive: true, force: true }));
let modules = 0;

/** Imports TypeScript source through Node's own type stripping, from a private temp file. */
async function importSource(source: string): Promise<Record<string, unknown>> {
  modules += 1;
  const file = join(drift, `module-${modules}.ts`);
  writeFileSync(file, source);
  return (await import(pathToFileURL(file).href)) as Record<string, unknown>;
}

const repoSource = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8");
const API_SPECS = "apps/api/scripts/stored-media-targets.ts";
const API_FOLDERS = "apps/api/src/media/media-folders.config.ts";
const API_UTIL = "apps/api/src/media/stored-media.util.ts";
const CONTRACTS_DOMAINS = "packages/contracts/src/production-domains.ts";
const asJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

/** The api's STORED_MEDIA_TARGET_SPECS evaluated from `specSource`, MEDIA_FOLDER inlined from its config. */
async function apiSpecs(specSource: string): Promise<unknown> {
  const folders = /^export const MEDIA_FOLDER = \{[\s\S]*?^\} as const;$/m.exec(repoSource(API_FOLDERS))?.[0];
  assert.ok(folders, "MEDIA_FOLDER in the api config");
  const inlined = specSource.replace(/^import \{ MEDIA_FOLDER \} from .*;$/m, folders.replace("export const", "const"));
  assert.notEqual(inlined, specSource, "the api spec imports MEDIA_FOLDER");
  return asJson((await importSource(inlined)).STORED_MEDIA_TARGET_SPECS);
}

test("drift: the loader's stored-media fields equal the api's STORED_MEDIA_TARGET_SPECS", async () => {
  assert.deepEqual(await apiSpecs(repoSource(API_SPECS)), asJson(STORED_MEDIA_TARGET_SPECS));
});

test("drift: the comparison fails when the api spec gains a field", async () => {
  const source = repoSource(API_SPECS);
  const gained = source.replace("fields: ['avatar_url']", "fields: ['avatar_url', 'cover_url']");
  assert.notEqual(gained, source, "the users spec is where the test expects it");
  assert.notDeepEqual(await apiSpecs(gained), asJson(STORED_MEDIA_TARGET_SPECS));
});

interface ApiClassifier {
  classifyStoredMediaValue(value: unknown): string;
  parseR2PublicUrl(value: string, publicBaseUrl: string): { objectKey: string } | null;
  isCanonicalObjectKey(objectKey: string): boolean;
}

/** The api's classifier and the R2 helpers, evaluated from stored-media.util.ts. */
async function apiClassifier(): Promise<ApiClassifier> {
  const source = repoSource(API_UTIL);
  const pick = (pattern: RegExp, what: string) => {
    const found = pattern.exec(source)?.[0];
    assert.ok(found, `${what} in the api source`);
    return found;
  };
  const fn = (name: string) => pick(new RegExp(`^export function ${name}\\([\\s\\S]*?^\\}$`, "m"), name);
  const constant = (name: string) => pick(new RegExp(`^const ${name} = .*;$`, "m"), name);
  return (await importSource(
    [
      pick(/^export type StoredMediaKind = [^;]+;$/m, "StoredMediaKind"),
      constant("GCS_PUBLIC_HOST"),
      constant("LOCAL_MEDIA_PREFIX"),
      ...["parseGcsPublicUrl", "parseLocalMediaRef", "isLegacyGoogleDriveFileId", "classifyStoredMediaValue"].map(fn),
      ...["parseR2PublicUrl", "isCanonicalObjectKey"].map(fn),
    ].join("\n\n"),
  )) as unknown as ApiClassifier;
}

/**
 * PRODUCTION_ORIGINS.media, read from the contracts source like the api
 * files: importing it would make Node warn that the package has no `type`.
 */
function productionMediaOrigin(): string {
  const origins = /^export const PRODUCTION_ORIGINS = \{([\s\S]*?)^\} as const;$/m.exec(repoSource(CONTRACTS_DOMAINS))?.[1];
  assert.ok(origins, "PRODUCTION_ORIGINS in packages/contracts");
  const media = /^ +media: "([^"]+)",$/m.exec(origins)?.[1];
  assert.ok(media, "PRODUCTION_ORIGINS.media in packages/contracts");
  return media;
}

const CORPUS: readonly unknown[] = [
  null, undefined, "", "   ", "\n\t",
  GCS, ` ${GCS} `, GCS_2, "https://storage.googleapis.com/bucket-only", "https://storage.googleapis.com/",
  "http://storage.googleapis.com/b/k.png", "https://storage.googleapis.com.evil.example/b/k.png",
  LOCAL, "local-media:", "local-media:///", "local-media:/a.png",
  DRIVE, "short", "abc_def-GHI", "with spaces here", "a/bcdefghijkl",
  R2, ` ${R2}`, R2_DOT, "https://media.gogocash.co/", "https://media.gogocash.co//brands/a.webp",
  "https://media.gogocash.co/a\\b.webp", "https://media.gogocash.co/./a.webp", "https://media.gogocash.co.evil.example/a.webp",
  "http://media.gogocash.co/a.webp", STAGING, OTHER,
  0, 1234567890, 12345, true, {}, [], [DRIVE],
];

test("drift: the loader's classifier matches the api's, and its r2 split matches parseR2PublicUrl and isCanonicalObjectKey", async () => {
  const api = await apiClassifier();
  const origin = productionMediaOrigin();
  for (const value of CORPUS) {
    assert.equal(classifyStoredMediaValue(value), api.classifyStoredMediaValue(value), JSON.stringify(value));
    if (typeof value !== "string") continue;
    const kind = api.classifyStoredMediaValue(value);
    const parsed = api.parseR2PublicUrl(value, origin);
    const r2 = kind === "other" && parsed !== null && api.isCanonicalObjectKey(parsed.objectKey);
    assert.equal(mediaKindOf(value), r2 ? "r2" : kind, JSON.stringify(value));
  }
  assert.equal(mediaKindOf(null), "empty");
  assert.equal(mediaKindOf(R2), "r2");
  for (const value of [R2_DOT, STAGING, "https://media.gogocash.co/"]) assert.equal(mediaKindOf(value), "other", value);
});

test("drift: the api's StoredMediaKind union and the production media origin", () => {
  const union = /^export type StoredMediaKind = ([^;]+);$/m.exec(repoSource(API_UTIL))?.[1];
  assert.ok(union, "StoredMediaKind in the api source");
  assert.deepEqual(
    [...union.matchAll(/'([^']+)'/g)].map((match) => match[1]),
    [...STORED_MEDIA_KINDS],
  );
  assert.equal(R2_MEDIA_ORIGIN, productionMediaOrigin());
});

// ---------------------------------------------------------------- the CLI

async function cli(argv: readonly string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main([...argv], { out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("verify --previous-verify on the CLI: media is printed non-gating, a grown count still exits 0, a bad file exits 2", async () => {
  const dir = mkdtempSync(join(scratch, "cli-"));
  const archivePath = join(dir, "media.archive");
  writeFileSync(archivePath, archive);
  const common = [
    "--archive", archivePath,
    "--expect-db", EXPECT_DB,
    "--target", "pglite",
    "--pglite-dir", join(dir, "pglite"),
    "--register-status", "any",
    "--scope", "present",
  ];
  const load = await cli(["load", ...common, "--out", join(dir, "load")]);
  assert.equal(load.code, 0, load.err);
  const withReport = [...common, "--load-report", join(dir, "load", "load-report.json")];

  const first = await cli(["verify", ...withReport, "--out", join(dir, "first")]);
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /^verify: PASS \(.*frozen-counts PASS; media PASS \(non-gating\); 0 SKIPPED;/m);
  const firstReport = join(dir, "first", "verify-report.json");

  const same = await cli(["verify", ...withReport, "--previous-verify", firstReport, "--out", join(dir, "same")]);
  assert.equal(same.code, 0, same.err);
  assert.match(same.out, /media PASS \(non-gating\)/);

  const lower = join(dir, "lower.json");
  writeFileSync(lower, JSON.stringify(lowerPrevious(JSON.parse(readFileSync(firstReport, "utf8")) as VerifyReport, "gogocash.offers", "logo")));
  const grown = await cli(["verify", ...withReport, "--previous-verify", lower, "--out", join(dir, "grown")]);
  assert.equal(grown.code, 0, grown.err);
  assert.match(grown.out, /^verify: PASS \(.*; media FAIL \(non-gating\);/m);
  for (const body of [first.out, same.out, grown.out, readFileSync(join(dir, "grown", "verify-report.json"), "utf8")]) {
    assertValueFree(body, "the CLI output");
  }

  const invalid = join(dir, "invalid.json");
  writeFileSync(invalid, JSON.stringify({ version: 1, relation: "v1", checks: [] }));
  for (const path of [invalid, join(dir, "absent.json")]) {
    const refused = await cli(["verify", ...withReport, "--previous-verify", path, "--out", join(dir, "refused")]);
    assert.equal(refused.code, 2, path);
    assert.match(refused.err, /previous-verify/);
  }
});
