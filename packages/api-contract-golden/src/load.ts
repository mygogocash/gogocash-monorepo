// A scenario's Mongo documents, written into the approved D1 draft the sync
// bridge's way: canonical EJSON to BSON (mongodb's serializer, the bytes Mongo
// stored, which the recorder checked), then data-model toPg, then the
// bridge's binder, into the schema packages/db/ddl/domains.json maps the
// collection to. A Worker under replay therefore reads exactly the rows the
// bridge would have written from the documents Nest read.
import { readFileSync } from "node:fs";

import { BSON } from "mongodb";

import { createBinder } from "../../../apps/sync-bridge/src/apply/bind.ts";
import type { SqlQueryable } from "../../../apps/sync-bridge/src/sql/client.ts";
import { modelFor, toPg } from "../../data-model/src/index.ts";
import { parseDomains, resolveDomain } from "../../db/src/ddl/domains.ts";
import { validateContract } from "../../db/src/validate-contract.ts";
import type { GoldenScenario } from "./fixture.ts";

const DB = new URL("../../db/", import.meta.url);
const domains = parseDomains(JSON.parse(readFileSync(new URL("ddl/domains.json", DB), "utf8")));

function target(collection: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(collection)) throw new Error(`golden: not a collection name: ${collection}`);
  const result = validateContract(JSON.parse(readFileSync(new URL(`contracts/code/${collection}.json`, DB), "utf8")));
  if (!result.ok) throw new Error(`golden: the ${collection} contract is invalid`);
  return { model: modelFor(result.contract), schema: resolveDomain(result.contract, domains) };
}

/** The BSON bytes of one canonical EJSON document, as the recorder inserted them. */
export function documentBytes(document: unknown): Uint8Array {
  return BSON.serialize(BSON.EJSON.deserialize(document as Record<string, unknown>, { relaxed: false }));
}

/** Writes every document of `scenario` through the bridge's binder, in order. */
export async function loadScenario(sql: SqlQueryable, scenario: GoldenScenario): Promise<void> {
  let srcTs = 1n;
  for (const [collection, documents] of Object.entries(scenario.collections)) {
    if (documents.length === 0) continue;
    const into = target(collection);
    const binder = createBinder();
    for (const document of documents) {
      srcTs += 1n;
      await binder.writeRows(sql, `gogocash.${collection}`, into, toPg(into.model, documentBytes(document)), srcTs);
    }
  }
}
