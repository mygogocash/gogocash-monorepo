// Value-free diff paths for the roundtrip report (#3025).
//
// Relation v1 prints a field name as itself when it reads like schema and as
// <key:i> otherwise. Schema-like is not enough: handles, short referral codes
// and domains stored as field names read like schema too. So, as the census
// does (scripts/migration/lib/engine.mjs), a namespace whose code contract
// declares paths prints a name only when the contract declares it at that
// parent path; every other name, and everything below it, becomes
// `<key:undeclared>`. Array positions stay as they are. A namespace with no
// contract, or a contract with no paths, keeps relation v1's own paths.

import type { Contract } from "../../../db/src/contract.ts";

/** A name the collection's code contract does not declare (walker.mjs's token). */
export const UNDECLARED_SEGMENT = "<key:undeclared>";

const ARRAY_SEGMENT = "*";

/**
 * One segment of a relation v1 path: a <key:i> token, or a name with an
 * optional `~n` occurrence of a repeated name; then any array positions.
 */
const SEGMENT =
  /^(?:<key:\d+>|([A-Za-z_$][A-Za-z0-9_$-]*)(~\d+)?)((?:\[\d+\])*)$/;
const POSITION = /\[\d+\]/g;

/** Parent pointer (declared segments joined by '/') -> names declared under it. */
export type DeclaredNames = ReadonlyMap<string, ReadonlySet<string>>;

const pointerOf = (segments: readonly string[]) => segments.join("/");

/**
 * The names a code contract declares, by parent pointer, or null when it
 * declares no path (a raw-only contract). Segments stay escaped as RFC 6901
 * has them: an escaped name never reads like schema, so it is never printed.
 */
export function declaredNamesOf(contract: Contract): DeclaredNames | null {
  const tree = new Map<string, Set<string>>();
  for (const { segments } of contract.paths) {
    segments.forEach((segment, k) => {
      if (segment === ARRAY_SEGMENT) return;
      const parent = pointerOf(segments.slice(0, k));
      let names = tree.get(parent);
      if (names === undefined) {
        names = new Set();
        tree.set(parent, names);
      }
      names.add(segment);
    });
  }
  return tree.size === 0 ? null : tree;
}

/**
 * A relation v1 diff path with every name the contract does not declare at
 * its parent replaced by `<key:undeclared>`. A segment this grammar does not
 * read is treated as undeclared, never printed.
 */
export function reportPath(declared: DeclaredNames, path: string): string {
  if (path === "") return path;
  // The pointer of the current segment's parent; null once below a name
  // the contract does not declare, where nothing is declared.
  let parent: string[] | null = [];
  return path
    .split(".")
    .map((segment) => {
      const parts = SEGMENT.exec(segment);
      const name = parts?.[1];
      const positions = parts?.[3] ?? "";
      if (
        parent === null ||
        name === undefined ||
        declared.get(pointerOf(parent))?.has(name) !== true
      ) {
        parent = null;
        return `${UNDECLARED_SEGMENT}${positions}`;
      }
      parent = [
        ...parent,
        name,
        ...(positions.match(POSITION) ?? []).map(() => ARRAY_SEGMENT),
      ];
      return `${name}${parts![2] ?? ""}${positions}`;
    })
    .join(".");
}
