/**
 * Code-derived data contracts (#3044 b, d): one contract per collection that
 * the code reaches, from the model side (describe-schema.ts) and the raw
 * `.collection()` side (collection-sites.ts), plus the money scales from
 * MONEY_FIELD_INVENTORY. Each contract is versioned by a fingerprint, so a
 * schema or raw-name change that is committed without a version bump fails
 * the drift sweep.
 *
 * Contracts say only what code knows: declared types, constraints that
 * Mongoose enforces in the app, code-declared indexes and dispositions that
 * D0 still has to confirm. They hold no database values and no line numbers,
 * so moving code around never changes a fingerprint.
 *
 * This module reads source files only; it never connects to a database.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  applyDispositionOverlay,
  parseDispositionOverlay,
  staleOverlayCollections,
  type DispositionOverlay,
} from '../../../../packages/db/src/disposition-overlay.ts';
import {
  MONEY_FIELD_INVENTORY,
  type AssetScale,
} from '../money-field-inventory';
import {
  checkAllowlist,
  loadRawAllowlist,
  scanCollectionSites,
} from './collection-sites';
import {
  collectCodeIndexes,
  type CodeIndexDeclaration,
} from './code-indexes';
import {
  describeModelCollections,
  type ContractIndex,
  type ContractPath,
} from './describe-schema';

const CONTRACTS_DIR = 'packages/db/contracts/code';
const FINGERPRINTS_PATH = 'packages/db/contracts/code-fingerprints.json';
const OVERLAY_PATH = 'packages/db/contracts/disposition-overlay.json';
const BUMP_COMMAND =
  'npm run generate:data-contracts -w gogocash-api -- --bump';
/** Everything a schema or raw-name change needs: contracts, then the draft DDL. */
export const REGENERATE_COMMANDS = `${BUMP_COMMAND} && npm run generate:ddl -w @gogocash/db`;

type Disposition =
  | 'migrate'
  | 'migrate-as-fidelity'
  | 'exclude-ephemeral'
  | 'unknown';

interface CodeRef {
  file: string;
  symbol: string;
  kind: 'createForClass' | 'raw-collection';
}

interface Money {
  scale: number;
  scale_kind: 'fixed' | 'per-currency' | 'on-chain';
  currency_field?: string;
}

type ContractPathWithMoney = Omit<ContractPath, 'money' | 'disposition'> & {
  disposition: Disposition;
  money: Money | null;
};

/** The packages/db Contract shape (contracts/contract.schema.json), code source. */
export interface CodeContract {
  contract_version: number;
  transform_version: number;
  relation: 'v1';
  namespace: { db: null; collection: string };
  source: 'code';
  code_refs: CodeRef[];
  options: {
    timestamps: boolean;
    autoIndex: boolean;
    versionKey: string | false;
    strict: boolean | string;
    collection_resolution: 'explicit' | 'pluralized';
  };
  paths: ContractPathWithMoney[];
  indexes: ContractIndex[];
  collection_disposition: Disposition;
}

export type BuildFindingCode =
  | 'MODEL_FINDING'
  | 'RAW_ALLOWLIST'
  | 'MONEY_PATH_UNDECLARED'
  | 'MONEY_PATH_CONFLICT'
  | 'OVERLAY_STALE';

export interface BuildFinding {
  readonly code: BuildFindingCode;
  readonly subject: string;
  readonly detail: string;
}

export interface BuildResult {
  /** Sorted by collection; versions are placeholders until planned. */
  readonly contracts: CodeContract[];
  readonly findings: BuildFinding[];
  readonly report: {
    readonly modelCollections: number;
    readonly rawOnlyCollections: number;
    readonly schemaFiles: number;
    readonly rawSites: number;
  };
}

const compareText = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

function segmentsOf(field: string): string[] {
  return field
    .split('.')
    .map((part) =>
      part === '$[]' ? '*' : part.replace(/~/g, '~0').replace(/\//g, '~1'),
    );
}

function moneyOf(scale: AssetScale): Money {
  switch (scale.kind) {
    case 'fixed':
    case 'points':
      return { scale: scale.decimals, scale_kind: 'fixed' };
    case 'by-field':
      return {
        scale: Math.max(...Object.values(scale.scales)),
        scale_kind: 'per-currency',
        currency_field: scale.currencyField.replace(/\$\[\]/g, '*'),
      };
    case 'onchain-base-units':
      return { scale: 0, scale_kind: 'on-chain' };
  }
}

function compareSegments(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    const order = compareText(a[i]!, b[i]!);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

/**
 * A money leaf the schema cannot see because an ancestor is Mixed (for
 * example `rewardlists.data.$[].reward`, where `data` is an array of Mixed).
 * The contract records it as a Mixed path carrying the money scale, which is
 * all the code knows; the DDL defers its numeric column to #3026.
 */
function mixedAncestor(
  paths: readonly ContractPathWithMoney[],
  segments: readonly string[],
): boolean {
  for (let length = segments.length - 1; length >= 1; length -= 1) {
    const prefix = JSON.stringify(segments.slice(0, length));
    const ancestor = paths.find(
      (candidate) => JSON.stringify(candidate.segments) === prefix,
    );
    if (ancestor !== undefined)
      return ancestor.declared_types.includes('mixed');
  }
  return false;
}

function sortRefs(refs: CodeRef[]): CodeRef[] {
  const unique = new Map(refs.map((ref) => [JSON.stringify(ref), ref]));
  return [...unique.values()].sort(
    (a, b) =>
      compareText(a.file, b.file) ||
      compareText(a.symbol, b.symbol) ||
      compareText(a.kind, b.kind),
  );
}

const INDEX_DIRECTIONS = new Set([1, -1, 'text', '2dsphere', 'hashed']);

function indexIdentityJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(indexIdentityJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${indexIdentityJson((value as Record<string, unknown>)[key])}`,
      )
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Identity of a code-declared index for deduping migration-const against
 * create-index-call when both name the same TTL or unique.
 */
function indexIdentity(declaration: CodeIndexDeclaration): string {
  return indexIdentityJson({
    name: declaration.name,
    key: declaration.key,
    unique: declaration.unique,
    sparse: declaration.sparse,
    partialFilterExpression: declaration.partialFilterExpression,
    expireAfterSeconds: declaration.expireAfterSeconds,
    collation: declaration.collation,
  });
}

/**
 * Code-declared indexes for a raw-only collection (#3026): migration-const
 * and create-index-call sources, deduped. Schema indexes never apply (there
 * is no model). autoIndex_effective is false: raw stores call createIndex.
 */
function rawOnlyIndexes(
  declarations: readonly CodeIndexDeclaration[],
  collection: string,
): ContractIndex[] {
  const byIdentity = new Map<string, ContractIndex>();
  const preferred = (source: CodeIndexDeclaration['source']): number =>
    source === 'migration-const' ? 0 : source === 'create-index-call' ? 1 : 2;
  for (const declaration of [...declarations]
    .filter((item) => item.collection === collection)
    .filter((item) => item.source !== 'schema')
    .sort(
      (a, b) =>
        preferred(a.source) - preferred(b.source) ||
        compareText(a.name, b.name) ||
        compareText(a.ref, b.ref),
    )) {
    if (declaration.key.some(([, direction]) => !INDEX_DIRECTIONS.has(direction))) {
      continue;
    }
    const identity = indexIdentity(declaration);
    if (byIdentity.has(identity)) continue;
    const index: ContractIndex = {
      name: declaration.name,
      key: declaration.key as ContractIndex['key'],
      unique: declaration.unique,
      sparse: declaration.sparse,
      source: 'code',
      autoIndex_effective: false,
    };
    if (declaration.partialFilterExpression !== null) {
      index.partialFilterExpression = declaration.partialFilterExpression;
    }
    if (declaration.expireAfterSeconds !== null) {
      index.expireAfterSeconds = declaration.expireAfterSeconds;
    }
    if (declaration.collation !== null) {
      index.collation = declaration.collation;
    }
    byIdentity.set(identity, index);
  }
  return [...byIdentity.values()].sort(
    (a, b) =>
      compareText(a.name, b.name) ||
      compareText(JSON.stringify(a.key), JSON.stringify(b.key)),
  );
}

function loadDispositionOverlay(repoRoot: string): {
  overlay: DispositionOverlay;
  findings: BuildFinding[];
} {
  const path = resolve(repoRoot, OVERLAY_PATH);
  if (!existsSync(path)) {
    throw new Error(`OVERLAY_MISSING ${OVERLAY_PATH}`);
  }
  const overlay = parseDispositionOverlay(
    JSON.parse(readFileSync(path, 'utf8')),
  );
  return { overlay, findings: [] };
}

/** Builds every code contract in memory. Reads files only. */
export function buildCodeContracts(repoRoot: string): BuildResult {
  const apiRoot = join(repoRoot, 'apps/api');
  const findings: BuildFinding[] = [];

  const models = describeModelCollections(apiRoot, { repoRoot });
  for (const finding of models.findings) {
    findings.push({
      code: 'MODEL_FINDING',
      subject: `${finding.code} ${finding.subject}`,
      detail: finding.detail,
    });
  }

  const sites = scanCollectionSites(repoRoot);
  const raw = checkAllowlist(sites, loadRawAllowlist(repoRoot));
  for (const finding of raw.findings) {
    findings.push({
      code: 'RAW_ALLOWLIST',
      subject: `${finding.code} ${finding.file} ${finding.argument}`,
      detail: finding.message,
    });
  }
  const rawRefs = (collection: string): CodeRef[] =>
    (raw.names.get(collection) ?? []).map((site) => ({
      file: site.file,
      symbol: site.argument,
      kind: 'raw-collection' as const,
    }));

  const codeIndexes = collectCodeIndexes(repoRoot);
  const { overlay } = loadDispositionOverlay(repoRoot);

  const contracts = new Map<string, CodeContract>();
  for (const model of models.collections) {
    contracts.set(model.collection, {
      contract_version: 1,
      transform_version: 0,
      relation: 'v1',
      namespace: { db: null, collection: model.collection },
      source: 'code',
      code_refs: sortRefs([
        {
          file: model.schemaFile,
          symbol: model.schemaExport,
          kind: 'createForClass',
        },
        ...rawRefs(model.collection),
      ]),
      options: {
        timestamps: model.options.timestamps,
        autoIndex: model.options.autoIndex,
        versionKey: model.options.versionKey,
        strict: model.options.strict,
        collection_resolution: model.options.collection_resolution,
      },
      paths: model.paths.map((path) => ({ ...path, money: null })),
      indexes: model.indexes,
      collection_disposition: 'migrate',
    });
  }
  const modelCount = contracts.size;

  for (const collection of raw.names.keys()) {
    if (contracts.has(collection)) continue;
    contracts.set(collection, {
      contract_version: 1,
      transform_version: 0,
      relation: 'v1',
      namespace: { db: null, collection },
      source: 'code',
      code_refs: sortRefs(rawRefs(collection)),
      options: {
        timestamps: false,
        autoIndex: false,
        versionKey: false,
        strict: false,
        collection_resolution: 'explicit',
      },
      paths: [],
      indexes: rawOnlyIndexes(codeIndexes.declarations, collection),
      collection_disposition: 'unknown',
    });
  }

  const stale = staleOverlayCollections(
    overlay,
    new Set(contracts.keys()),
  );
  for (const collection of stale) {
    findings.push({
      code: 'OVERLAY_STALE',
      subject: collection,
      detail: `disposition-overlay names ${collection}, which no code contract covers`,
    });
  }

  const moneyAt = new Map<string, Money>();
  for (const entry of MONEY_FIELD_INVENTORY) {
    const contract = contracts.get(entry.collection);
    const subject = `${entry.collection}.${entry.field}`;
    if (
      contract === undefined ||
      contract.collection_disposition === 'unknown'
    ) {
      if (contract === undefined) {
        findings.push({
          code: 'MONEY_PATH_UNDECLARED',
          subject,
          detail: 'the money inventory names a collection no code reaches',
        });
      }
      continue;
    }
    const parts = segmentsOf(entry.field);
    const segments = JSON.stringify(parts);
    let path = contract.paths.find(
      (candidate) => JSON.stringify(candidate.segments) === segments,
    );
    if (path === undefined && mixedAncestor(contract.paths, parts)) {
      path = {
        segments: parts,
        declared_types: ['mixed'],
        observed_types: null,
        presence: null,
        disposition: 'migrate',
        null_meaning_post_flip: 'undecided',
        fidelity: 'ejson',
        type_tag: false,
        money: null,
        constraints: [],
        source: 'code',
      };
      contract.paths.push(path);
      contract.paths.sort((a, b) => compareSegments(a.segments, b.segments));
    }
    if (path === undefined) {
      findings.push({
        code: 'MONEY_PATH_UNDECLARED',
        subject,
        detail: 'the money inventory names a path the schema does not declare',
      });
      continue;
    }
    const money = moneyOf(entry.assetScale);
    const key = `${entry.collection}\u0000${segments}`;
    const seen = moneyAt.get(key);
    if (seen !== undefined && JSON.stringify(seen) !== JSON.stringify(money)) {
      findings.push({
        code: 'MONEY_PATH_CONFLICT',
        subject,
        detail: 'two inventory entries give this path different scales',
      });
      continue;
    }
    moneyAt.set(key, money);
    path.money = money;
  }

  const ordered = [...contracts.values()].sort((a, b) =>
    compareText(a.namespace.collection, b.namespace.collection),
  );
  return {
    contracts: applyDispositionOverlay(ordered, overlay),
    findings,
    report: {
      modelCollections: modelCount,
      rawOnlyCollections: contracts.size - modelCount,
      schemaFiles: models.timing.files,
      rawSites: sites.length,
    },
  };
}

// ---------------------------------------------------------------------------
// Fingerprints and versions
// ---------------------------------------------------------------------------

export interface FingerprintEntry {
  contract_version: number;
  transform_version: number;
  history: { contract_version: number; fingerprint: string }[];
}

export interface Fingerprints {
  version: 1;
  collections: Record<string, FingerprintEntry>;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
      )
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/** sha256 of the contract without its versions, in canonical key order. */
export function fingerprintOf(contract: CodeContract): string {
  const {
    contract_version: _contractVersion,
    transform_version: _transformVersion,
    ...rest
  } = contract;
  return `sha256:${createHash('sha256').update(canonicalJson(rest)).digest('hex')}`;
}

function serializeJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export const contractFile = (collection: string): string =>
  `${CONTRACTS_DIR}/${collection}.json`;

export interface ContractPlan {
  /** Repo-relative path to file content, for every file --bump would write. */
  readonly files: Map<string, string>;
  readonly fingerprints: Fingerprints;
  readonly added: string[];
  readonly bumped: string[];
  readonly removed: string[];
}

/**
 * What --bump writes: a new collection starts at version 1, an unchanged
 * fingerprint keeps its version, and a changed one gets version + 1 and a
 * history entry. transform_version stays 0 until #3025 adds transforms.
 */
export function planContracts(
  contracts: readonly CodeContract[],
  committed: Fingerprints | null,
): ContractPlan {
  const previous = committed?.collections ?? {};
  const collections: Record<string, FingerprintEntry> = {};
  const files = new Map<string, string>();
  const added: string[] = [];
  const bumped: string[] = [];
  for (const contract of contracts) {
    const name = contract.namespace.collection;
    const fingerprint = fingerprintOf(contract);
    const before = previous[name];
    let entry: FingerprintEntry;
    if (before === undefined) {
      entry = {
        contract_version: 1,
        transform_version: 0,
        history: [{ contract_version: 1, fingerprint }],
      };
      added.push(name);
    } else if (
      before.history[before.history.length - 1]?.fingerprint === fingerprint
    ) {
      entry = before;
    } else {
      const version = before.contract_version + 1;
      entry = {
        contract_version: version,
        transform_version: before.transform_version,
        history: [
          ...before.history,
          { contract_version: version, fingerprint },
        ],
      };
      bumped.push(name);
    }
    collections[name] = entry;
    files.set(
      contractFile(name),
      serializeJson({
        ...contract,
        contract_version: entry.contract_version,
        transform_version: entry.transform_version,
      }),
    );
  }
  const removed = Object.keys(previous)
    .filter((name) => collections[name] === undefined)
    .sort(compareText);
  const fingerprints: Fingerprints = { version: 1, collections };
  files.set(FINGERPRINTS_PATH, serializeJson(fingerprints));
  return { files, fingerprints, added, bumped, removed };
}

export type FingerprintFindingCode =
  'FINGERPRINTS_INVALID' | 'VERSION_NOT_SEQUENTIAL' | 'CONTRACT_HAND_EDITED';

export interface FingerprintFinding {
  readonly code: FingerprintFindingCode;
  readonly collection: string;
  readonly detail: string;
}

/**
 * Checks the committed fingerprints file on its own terms: versions run
 * 1, 2, 3 with no gaps, the current version is the last history entry, and
 * each committed contract still hashes to that entry.
 */
export function checkFingerprints(
  fingerprints: Fingerprints,
  committedContracts: ReadonlyMap<string, CodeContract>,
): FingerprintFinding[] {
  const findings: FingerprintFinding[] = [];
  for (const [collection, entry] of Object.entries(fingerprints.collections)) {
    const versions = entry.history.map((item) => item.contract_version);
    if (
      versions.length === 0 ||
      versions.some((version, index) => version !== index + 1) ||
      versions[versions.length - 1] !== entry.contract_version
    ) {
      findings.push({
        code: 'VERSION_NOT_SEQUENTIAL',
        collection,
        detail: 'history versions must run 1, 2, 3 and end at contract_version',
      });
      continue;
    }
    const contract = committedContracts.get(collection);
    if (contract === undefined) {
      findings.push({
        code: 'FINGERPRINTS_INVALID',
        collection,
        detail: `no committed ${contractFile(collection)}`,
      });
      continue;
    }
    if (
      contract.contract_version !== entry.contract_version ||
      fingerprintOf(contract) !==
        entry.history[entry.history.length - 1]!.fingerprint
    ) {
      findings.push({
        code: 'CONTRACT_HAND_EDITED',
        collection,
        detail: `the committed contract does not match its latest fingerprint; regenerate it with ${REGENERATE_COMMANDS}`,
      });
    }
  }
  return findings;
}

export function readCommittedFingerprints(
  repoRoot: string,
): Fingerprints | null {
  const path = resolve(repoRoot, FINGERPRINTS_PATH);
  if (!existsSync(path)) return null;
  const value = JSON.parse(readFileSync(path, 'utf8')) as Fingerprints;
  if (value?.version !== 1 || typeof value.collections !== 'object') {
    throw new Error(`FINGERPRINTS_INVALID ${FINGERPRINTS_PATH}`);
  }
  return value;
}

export function readCommittedContracts(
  repoRoot: string,
): Map<string, CodeContract> {
  const dir = resolve(repoRoot, CONTRACTS_DIR);
  const out = new Map<string, CodeContract>();
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir).sort(compareText)) {
    if (!entry.endsWith('.json')) continue;
    const contract = JSON.parse(
      readFileSync(join(dir, entry), 'utf8'),
    ) as CodeContract;
    out.set(contract.namespace.collection, contract);
  }
  return out;
}

/** Files under CONTRACTS_DIR that --bump would not write (removed collections). */
export function staleContractFiles(
  repoRoot: string,
  plan: ContractPlan,
): string[] {
  const dir = resolve(repoRoot, CONTRACTS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((entry) => `${CONTRACTS_DIR}/${entry}`)
    .filter((file) => !plan.files.has(file))
    .sort(compareText);
}

/** Every repo file whose content differs from what --bump would write. */
export function diffPlan(repoRoot: string, plan: ContractPlan): string[] {
  const differing: string[] = [];
  for (const [file, content] of plan.files) {
    const path = resolve(repoRoot, file);
    if (!existsSync(path) || readFileSync(path, 'utf8') !== content) {
      differing.push(file);
    }
  }
  return [...differing, ...staleContractFiles(repoRoot, plan)].sort(
    compareText,
  );
}
