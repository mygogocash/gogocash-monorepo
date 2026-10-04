// Orphans in the D3 verify suite (#3022, plan section 6 step 3: "orphans =
// the D0 census").
//
// The census's scan 7 (referencesScan in scripts/migration/lib/references.mjs,
// the user-key map) runs twice in the verify pass, each time through the
// census engine (createCensus) with the run's code contracts:
//   - the archive side reads the disposed archive documents the load wrote
//     (every one whose toPg succeeded), the documents I6's evaluator counts;
//   - the target side reads the documents rebuilt from the target with
//     toMongo: every parent row the merge join reads, matched to an archive
//     document or not, so an `extra` row that resolves an orphan moves the
//     count too.
// Scan 7 reads only documents, so no mongod is needed. The oracle is the
// census evaluator, following I6's precedent (founder decision on #3022,
// 2026-10-04, for I6: the evaluator now, mongod later).
//
// For each source, (namespace, path, relation), the two maps must agree on
// the target collection's status (present, absent, not_joinable) and on
// references, resolvable, matched, orphans, orphan_targets and unresolvable.
// A source on one side only is `<relation>:archive-only` or
// `<relation>:target-only`; otherwise each field that differs is
// `<relation>:<field>`. One failure per source, with an entry per
// difference. An orphan in the archive is no failure while the target holds
// the same orphan: the target must equal the archive, orphans included.
//
// A namespace the census cannot report (not a plain <db>.<collection>) is
// never pushed to it, and fails closed as `not-evaluated`.
//
// Memory, on each side: the id sets of the target collections (users,
// usermycashbacks, support_threads; about 65 bytes per id) and one entry per
// distinct target per source.
//
// The report stays value-free. The census checks its own output with
// assertValueFree, and only namespaces, census paths (JSON pointers of
// declared names, `<key:undeclared>`, `*` and `<map>`), relation names and
// field names leave it; id is null.

import type { Contract } from "../../../packages/db/src/contract.ts";
import { createCensus } from "../../../scripts/migration/lib/engine.mjs";
import { referencesScan } from "../../../scripts/migration/lib/references.mjs";
import { isReportableNamespace } from "../../../scripts/migration/lib/reporter.mjs";
import { pointerOf } from "../../../scripts/migration/lib/walker.mjs";

/** The fields of a scan 7 source that must agree, in report order. */
const COMPARED = ["references", "resolvable", "matched", "orphans", "orphan_targets", "unresolvable"] as const;

interface OrphanSample {
  readonly ns: string;
  readonly id: null;
  readonly path: string;
  readonly kind: string;
}

/** One scan 7 source, as much of it as the check reads. */
interface Source {
  readonly ns: string;
  readonly path: readonly string[];
  readonly relation: string;
  readonly target: { readonly status: string };
  readonly references: number;
  readonly resolvable: number;
  readonly matched: number;
  readonly orphans: number;
  readonly orphan_targets: number;
  readonly unresolvable: number;
}

interface ReferencesSection {
  readonly user_key_map: readonly Source[];
  readonly totals: OrphanTotals & { readonly tickets: number };
}

/** The archive side's scan 7 totals, without its ticket count. */
export interface OrphanTotals {
  readonly sources: number;
  readonly candidate_sources: number;
  readonly references: number;
  readonly orphans: number;
  readonly unresolvable: number;
}

type Census = ReturnType<typeof createCensus>;

/** One side's census: the namespaces it cannot report are kept apart, never pushed. */
export class CensusSide {
  private readonly census: Census;
  private readonly unreportable = new Set<string>();

  constructor(runKey: Uint8Array, codeContracts: readonly Contract[]) {
    this.census = createCensus({
      runKey,
      scans: [referencesScan],
      options: { codeContracts: [...codeContracts] },
    });
  }

  push(ns: string, bytes: Uint8Array): void {
    if (!isReportableNamespace(ns)) {
      this.unreportable.add(ns);
      return;
    }
    this.census.push(ns, bytes);
  }

  /** The census result and the number of namespaces it never saw. */
  finish(): { readonly sections: Readonly<Record<string, unknown>>; readonly unreportable: number } {
    const result = this.census.finish() as { sections: Record<string, unknown> };
    return { sections: result.sections, unreportable: this.unreportable.size };
  }
}

const sourceKey = (source: Source) => `${source.ns}\u0000${pointerOf(source.path)}\u0000${source.relation}`;

function byKey(section: ReferencesSection): Map<string, Source> {
  return new Map(section.user_key_map.map((source) => [sourceKey(source), source]));
}

/**
 * Compares the two finished sides' scan 7 maps; calls `fail` once per source
 * that differs. Returns the archive side's totals.
 */
export function compareOrphans(
  archive: ReturnType<CensusSide["finish"]>,
  target: ReturnType<CensusSide["finish"]>,
  fail: (entries: readonly OrphanSample[]) => void,
): OrphanTotals {
  if (archive.unreportable > 0 || target.unreportable > 0) {
    fail([{ ns: "*", id: null, path: "", kind: "not-evaluated" }]);
  }
  const archiveSection = archive.sections.references as ReferencesSection;
  const targetSection = target.sections.references as ReferencesSection;
  const archiveSources = byKey(archiveSection);
  const targetSources = byKey(targetSection);
  const keys = [...new Set([...archiveSources.keys(), ...targetSources.keys()])].sort();
  for (const key of keys) {
    const a = archiveSources.get(key);
    const t = targetSources.get(key);
    const { ns, path, relation } = (a ?? t)!;
    const entry = (what: string): OrphanSample => ({ ns, id: null, path: pointerOf(path), kind: `${relation}:${what}` });
    if (a === undefined || t === undefined) {
      fail([entry(a === undefined ? "target-only" : "archive-only")]);
      continue;
    }
    const entries: OrphanSample[] = [];
    if (a.target.status !== t.target.status) entries.push(entry("target-status"));
    for (const field of COMPARED) {
      if (a[field] !== t[field]) entries.push(entry(field));
    }
    if (entries.length > 0) fail(entries);
  }
  const { sources, candidate_sources, references, orphans, unresolvable } = archiveSection.totals;
  return { sources, candidate_sources, references, orphans, unresolvable };
}
