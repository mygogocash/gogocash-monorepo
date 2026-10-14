// Apply the committed D1 draft, then the Route B spike's live unique indexes.
// D1 defers code-declared uniques as [unique-not-live] while Mongo owns the
// table (§4.1). PG-native writes in this spike need those uniques, so they are
// emitted with source=live onto a copy of the contract, never by editing the
// committed draft.

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { Contract } from "../contract.ts";
import { emitContract } from "../ddl/emit.ts";
import { parseDomains, resolveDomain } from "../ddl/domains.ts";
import { keyFunctions } from "../ddl/mongo-key.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const DRAFT = join(ROOT, "ddl/draft");
const CONTRACTS = join(ROOT, "contracts/code");
const AFTER = ["sync.sql", "write-rules.sql", "admin-session.sql", "w1-reads.sql", "w1-public-reads.sql"];

const SPIKE_COLLECTIONS = [
  "legal_documents",
  "legal_document_revisions",
  "countries",
  "terms_acceptances",
] as const;

export interface ExecClient {
  exec(sql: string): Promise<unknown>;
}

export async function applyD1Draft(db: ExecClient): Promise<void> {
  const files = readdirSync(DRAFT)
    .filter((name) => name.endsWith(".sql") && !AFTER.includes(name))
    .sort();
  for (const file of [...files, ...AFTER]) {
    await db.exec(readFileSync(join(DRAFT, file), "utf8"));
  }
}

function liveUniques(contract: Contract): Contract {
  return {
    ...contract,
    indexes: contract.indexes.map((index) =>
      index.unique ? { ...index, source: "live" as const } : index,
    ),
  };
}

function uniqueStatements(sql: string): string[] {
  return sql
    .split(";\n")
    .map((part) => part.trim())
    .filter((part) => part.startsWith("CREATE UNIQUE INDEX"))
    .map((part) => `${part};`);
}

export function spikeUniqueSql(): string {
  const domains = parseDomains(
    JSON.parse(readFileSync(join(ROOT, "ddl/domains.json"), "utf8")),
  );
  const statements: string[] = [];
  for (const collection of SPIKE_COLLECTIONS) {
    const contract = JSON.parse(
      readFileSync(join(CONTRACTS, `${collection}.json`), "utf8"),
    ) as Contract;
    const schema = resolveDomain(contract, domains);
    const emitted = emitContract(liveUniques(contract), { schema });
    statements.push(...uniqueStatements(emitted.sql));
    if (emitted.keyFunctions.length > 0) {
      statements.push(...keyFunctions(schema, emitted.keyFunctions));
    }
    if (emitted.keyIndexes.trim() !== "") {
      statements.push(emitted.keyIndexes.trim());
    }
  }
  return statements.join("\n");
}

export async function applySpikeUniques(db: ExecClient): Promise<void> {
  const sql = spikeUniqueSql();
  if (sql.trim() !== "") await db.exec(sql);
}
