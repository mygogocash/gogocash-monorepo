// Synthetic archive variants for the loader tests (#3022), derived from the
// #3029 fixture (scripts/migration/test/fixtures/synthetic-archive-writer.mjs)
// and rebuilt with @gogocash/data-model's archive and raw-BSON writers.
//
// Every dropped document is chosen by running the D2 transform, never by a
// hard-coded index: the key-check rejects are the documents whose rows fail
// keyPassesCheck, and the colliding user is the later user whose link-owner
// rows repeat a mycashback id an earlier user already owns. Nothing here is
// real data.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { Contract } from "../../../../packages/db/src/contract.ts";
import { validateContract } from "../../../../packages/db/src/validate-contract.ts";
import {
  applyDisposition,
  parseDispositionRegister,
  type DispositionRegister,
} from "../../../../packages/data-model/src/apply-disposition.ts";
import { validateDocument } from "../../../../packages/data-model/src/bson-walk.ts";
import {
  modelFor,
  rawOnlyModel,
  type TransformModel,
} from "../../../../packages/data-model/src/transform/model.ts";
import { keyPassesCheck, toPg } from "../../../../packages/data-model/src/transform/to-pg.ts";
import {
  archiveBytes,
  type ArchiveBlock,
} from "../../../../packages/data-model/test/fixtures/archive-writer.ts";
import { doc, str } from "../../../../packages/data-model/test/fixtures/raw-bson-writer.ts";
import {
  CANARIES,
  CONTRACT_GUARDED_CANARIES,
  FIXTURE_DB,
  fixtureArchive,
  fixtureDocuments,
  fixtureNamespaces,
} from "../../../../scripts/migration/test/fixtures/synthetic-archive-writer.mjs";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
export const EXPECT_DB: string = FIXTURE_DB;
export const ALL_CANARIES: readonly string[] = [...CANARIES, ...CONTRACT_GUARDED_CANARIES];
const SYSTEM_DATABASES = new Set(["admin", "config", "local"]);

export interface FixtureDoc {
  readonly db: string;
  readonly collection: string;
  readonly raw: Uint8Array;
}

interface PreludeNamespace {
  readonly db: string;
  readonly collection: string;
  readonly type: string;
  readonly metadata: string;
}

export const namespaces = (): PreludeNamespace[] => fixtureNamespaces();

/** The committed code contracts, keyed by collection. */
export function codeContracts(): Map<string, Contract> {
  const dir = join(REPO_ROOT, "packages/db/contracts/code");
  const contracts = new Map<string, Contract>();
  for (const name of readdirSync(dir).filter((file) => file.endsWith(".json")).sort()) {
    const checked = validateContract(JSON.parse(readFileSync(join(dir, name), "utf8")));
    if (!checked.ok) throw new Error(`contract ${name} is invalid`);
    contracts.set(checked.contract.namespace.collection, checked.contract);
  }
  return contracts;
}

/** The committed register export, with every row allowed (they are all proposed). */
export function committedRegister(): DispositionRegister {
  return parseDispositionRegister(
    JSON.parse(readFileSync(join(REPO_ROOT, "docs/migration/disposition-register.json"), "utf8")),
  );
}

const contracts = codeContracts();
const register = committedRegister();

/** Plan §3 exclude-ephemeral: counted in the archive, written nowhere. */
export function isExcluded(item: FixtureDoc): boolean {
  if (item.db !== EXPECT_DB) return false;
  return contracts.get(item.collection)?.collection_disposition === "exclude-ephemeral";
}

/** The model the loader resolves for a namespace: the contract in the expected db, else raw-only. */
export function modelOf(db: string, collection: string): TransformModel {
  const contract = db === EXPECT_DB ? contracts.get(collection) : undefined;
  if (contract?.collection_disposition === "exclude-ephemeral") {
    throw new Error(`exclude-ephemeral ${collection} has no transform model`);
  }
  return contract === undefined ? rawOnlyModel({ db, collection }) : modelFor(contract);
}

/** The rows the loader should write for one document, through the disposition first. */
export function rowsOf(item: FixtureDoc) {
  if (isExcluded(item)) {
    throw new Error(`exclude-ephemeral ${item.collection} has no toPg rows`);
  }
  const disposed = applyDisposition(item.raw, register, { collection: item.collection });
  const model = modelOf(item.db, item.collection);
  return { model, rows: toPg(model, disposed) };
}

const isSystem = (item: FixtureDoc) => SYSTEM_DATABASES.has(item.db);

function isWellFormed(raw: Uint8Array): boolean {
  try {
    validateDocument(raw);
    return true;
  } catch {
    return false;
  }
}

/** Every fixture document in archive order. */
export function fixtureDocs(): FixtureDoc[] {
  return fixtureDocuments().map(({ ns, raw }: { ns: string; raw: Uint8Array }) => {
    const at = ns.indexOf(".");
    return { db: ns.slice(0, at), collection: ns.slice(at + 1), raw };
  });
}

/** The fixture without the documents validateDocument refuses. */
export const wellFormedDocs = (): FixtureDoc[] => fixtureDocs().filter((item) => isWellFormed(item.raw));

/** Drops the documents whose row key D1's key CHECK refuses (keyPassesCheck false). */
export function withoutKeyCheckRejects(docs: readonly FixtureDoc[]): FixtureDoc[] {
  return docs.filter((item) => {
    if (isSystem(item) || isExcluded(item)) return true;
    const { model, rows } = rowsOf(item);
    return keyPassesCheck(model, rows);
  });
}

/**
 * Drops every later user whose link-owner rows repeat a mycashback id an
 * earlier user owns, so identity.mycashback_link_owner's primary key holds.
 */
export function withoutLinkCollisions(docs: readonly FixtureDoc[]): FixtureDoc[] {
  const owned = new Set<string>();
  return docs.filter((item) => {
    if (isSystem(item) || isExcluded(item)) return true;
    const { rows } = rowsOf(item);
    if (rows.linkOwners.some((row) => owned.has(row.mycashback_id))) return false;
    for (const row of rows.linkOwners) owned.add(row.mycashback_id);
    return true;
  });
}

/** `raw` with `element` appended as its last top-level field. */
export function withField(raw: Uint8Array, element: Uint8Array): Uint8Array {
  return doc(raw.subarray(4, raw.length - 1), element);
}

/**
 * Gives every users document a distinct id_firebase and every usermycashbacks
 * document a distinct buyerId when it has none. The code contracts declare
 * both as non-sparse uniques (id_firebase_1, buyerId_1), which hold NULL as a
 * value (NULLS NOT DISTINCT, as Mongo indexes a missing field), and the #3029
 * fixture leaves both fields out of every document, so without this the
 * unique build fails on the fixture itself (see load.e2e.test.ts).
 */
export function withCodeUniqueFields(docs: readonly FixtureDoc[]): FixtureDoc[] {
  let n = 0;
  return docs.map((item) => {
    if (item.db !== EXPECT_DB) return item;
    const field =
      item.collection === "users" ? "id_firebase" : item.collection === "usermycashbacks" ? "buyerId" : null;
    if (field === null) return item;
    n += 1;
    return { ...item, raw: withField(item.raw, str(field, `synthetic-${field}-${n}`)) };
  });
}

/** The well-formed fixture with both droppings and the code-unique fields. */
export const cleanDocs = (): FixtureDoc[] =>
  withCodeUniqueFields(withoutLinkCollisions(withoutKeyCheckRejects(wellFormedDocs())));

export interface ArchiveOptions {
  /** Raw oplog entries, written as mongodump --oplog writes them. */
  readonly oplog?: readonly Uint8Array[];
}

/** A mongodump archive of `docs` under the fixture's prelude. */
export function archiveOf(docs: readonly FixtureDoc[], options: ArchiveOptions = {}): Uint8Array {
  const prelude = namespaces();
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
  if (options.oplog !== undefined) blocks.push({ db: "", collection: "oplog", docs: options.oplog });
  for (const { db, collection, type } of prelude) {
    if (type !== "view") blocks.push({ db, collection, eof: true });
  }
  if (options.oplog !== undefined) blocks.push({ db: "", collection: "oplog", eof: true });
  return archiveBytes({ serverVersion: "8.0.28", namespaces: prelude, blocks });
}

/** The unmodified #3029 archive. */
export const fullArchive = (): Uint8Array => fixtureArchive();

export async function* chunks(bytes: Uint8Array, size = 64 * 1024): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
}

export interface ExpectedCounts {
  /** ns -> archive documents. */
  readonly documents: Map<string, number>;
  /** qualified table -> rows, from toPg. Parent tables are keyed by ns. */
  readonly parents: Map<string, number>;
  readonly children: Map<string, number>;
  readonly linkOwners: number;
  readonly anomalies: number;
}

/** What toPg says the loader must write for `docs`, system/excluded omitted. */
export function expectedCounts(docs: readonly FixtureDoc[]): ExpectedCounts {
  const documents = new Map<string, number>();
  const parents = new Map<string, number>();
  const children = new Map<string, number>();
  let linkOwners = 0;
  let anomalies = 0;
  for (const item of docs) {
    const ns = `${item.db}.${item.collection}`;
    documents.set(ns, (documents.get(ns) ?? 0) + 1);
    if (isSystem(item) || isExcluded(item)) continue;
    const { rows } = rowsOf(item);
    parents.set(ns, (parents.get(ns) ?? 0) + 1);
    for (const child of rows.children) children.set(child.table, (children.get(child.table) ?? 0) + 1);
    linkOwners += rows.linkOwners.length;
    anomalies += rows.anomalies.length;
  }
  return { documents, parents, children, linkOwners, anomalies };
}

/** Throws if any fixture canary appears in `text`. */
export function assertNoCanary(text: string, where: string): void {
  for (const canary of ALL_CANARIES) {
    if (text.includes(canary)) throw new Error(`${where} leaks a fixture canary`);
  }
}
