// Shared types for the D0 census engine (#3029, plan §3 and §14.1).
//
// JSDoc types plus the one constant every module agrees on, the result schema
// id. Every scan module, the engine, the reporter and census.mjs are written
// against these shapes, so a later scan (uniqueness, references, money rules,
// writer map) plugs in without touching the engine.
//
// The rule behind every type here: values never leave the process. A scan may
// read any byte of a document while it runs, but what it returns from
// finish() holds only namespaces, normalised path segments, BSON type names,
// labels from its declared vocabulary, non-negative integer counts and HMAC
// ids. The engine checks every section with assertValueFree before it returns.

/**
 * A namespace as `<db>.<collection>`. The database name is everything before
 * the first dot; collection names may contain dots.
 * @typedef {string} NamespaceName
 */

/**
 * A path as an array of segments. A segment is a field name that passed
 * value-like normalisation (see normalizeSegment in walker.mjs), `*` for an
 * array element, `<map>` for a level with more than 50 distinct keys, or
 * `<key:type>` for a value-like name. Literal segments never contain `~` or
 * `/`, so they are already JSON-Pointer-escaped.
 * @typedef {readonly string[]} CensusPath
 */

/**
 * What census.mjs hands to `namespace()` for each namespace in the archive
 * prelude: the mongodump type and the parsed (canonical EJSON) options and
 * index specifications. Options and partial filter expressions can hold
 * values; scans read them in-process and report names and counts only.
 * @typedef {object} NamespaceMetadata
 * @property {string} type "collection", "view", "timeseries", ...
 * @property {Record<string, unknown>} options
 * @property {readonly Record<string, unknown>[]} indexes
 */

/**
 * One BSON element as the engine's walker presents it to `visit()`. Offsets
 * index into `bytes`, the whole raw document. Elements are visited in
 * post-order: every child of an object or array is visited before the
 * container itself, so `subtreeDepth` and `children` are known.
 * @typedef {object} CensusElement
 * @property {Uint8Array} bytes The raw document; in-process only.
 * @property {number} type The BSON type byte.
 * @property {string} typeName The Mongo `$type` alias, e.g. "objectId".
 * @property {number} nameStart
 * @property {number} nameEnd Offset of the name's NUL terminator.
 * @property {number} valueStart
 * @property {number} valueEnd
 * @property {string | null} name The decoded name; null when it is not valid UTF-8. In-process only.
 * @property {number} depth 1 for a top-level field.
 * @property {boolean} inArray The element is an array item.
 * @property {number} index Position within the enclosing document or array.
 * @property {number} siblings Element count of the enclosing document or array.
 * @property {boolean} parentIsArrayItem The enclosing document is itself an array item.
 * @property {boolean} duplicate An earlier element of the same container has the same raw name.
 * @property {boolean} caseCollision A different earlier name of the same container is equal ignoring case.
 * @property {boolean} suffixCollision The name is a sibling's name plus a generated-column suffix.
 * @property {boolean} indexMismatch An array item whose stored name is not its position.
 * @property {boolean} firstInParent First element of its container with this normalised segment.
 * @property {number} children Element count of an object or array value; 0 otherwise.
 * @property {number} subtreeDepth 0 for a scalar; 1 plus the deepest child for a container.
 * @property {CensusPath} path The normalised path at walk time (see ScanContext.finalPath).
 * @property {string} pointer The JSON Pointer of `path`.
 */

/**
 * Per-document facts passed to `document()` after every element of that
 * document has been visited.
 * @typedef {object} DocumentInfo
 * @property {number} depth The document's own subtree depth.
 * @property {number} bytes The document's size in bytes.
 * @property {CensusElement | null} id The top-level `_id` element, if any.
 */

/**
 * What every scan receives from the engine.
 * @typedef {object} ScanContext
 * @property {(canonical: string | Uint8Array) => string} hmac HMAC-SHA-256 under the per-run key, as `hmac:<64 hex>`.
 * @property {(name: string | null, siblings: number) => string} normalizeSegment Stateless value-like normalisation.
 * @property {(ns: NamespaceName, path: CensusPath) => CensusPath} finalPath The path after cross-document `<map>` collapse; call it only from finish().
 * @property {(path: CensusPath) => string} pointer The JSON Pointer of a path.
 * @property {(ns: NamespaceName) => NamespaceTotals | undefined} totals Engine totals for a namespace; complete only in finish().
 * @property {() => NamespaceName[]} namespaceNames Every namespace seen so far, sorted.
 * @property {Readonly<Record<string, unknown>>} options Run options, e.g. expectedDatabases.
 */

/**
 * Engine-level counts for one namespace.
 * @typedef {object} NamespaceTotals
 * @property {number} documents Every document pushed, walked or not.
 * @property {number} bytes
 * @property {number} maxDocumentBytes
 * @property {number} walked Documents that passed validation and were walked.
 * @property {number} skipped Documents in a skipped (system) database.
 * @property {number} malformed Documents that failed validation.
 * @property {boolean} hasMetadata namespace() was called for it.
 */

/**
 * The live half of a scan. Every hook except finish() is optional.
 * @typedef {object} ScanInstance
 * @property {(ns: NamespaceName, metadata: NamespaceMetadata) => void} [namespace]
 * @property {(ns: NamespaceName, element: CensusElement, path: CensusPath) => void} [visit]
 * @property {(ns: NamespaceName, raw: Uint8Array, info: DocumentInfo) => void} [document]
 * @property {() => Record<string, unknown>} finish Returns the value-free section.
 */

/**
 * A scan module. `vocabulary` lists every object key and label string its
 * section may contain beyond the reporter's base vocabulary and the BSON type
 * names. It must be static: never derived from data.
 * @typedef {object} ScanModule
 * @property {string} id The section name in CensusResult.sections.
 * @property {readonly string[]} vocabulary
 * @property {(ctx: ScanContext) => ScanInstance} create
 */

/**
 * The engine's result. Every leaf is value-free (assertValueFree); the
 * vocabulary it was checked against rides along as a non-enumerable symbol
 * property, so JSON.stringify never writes it.
 * @typedef {object} CensusResult
 * @property {string} schema "migration-census/v1"
 * @property {Record<string, number>} totals
 * @property {Record<string, unknown>[]} namespaces
 * @property {Record<string, number>} blockers
 * @property {Record<string, Record<string, unknown>>} sections
 */

/** The schema id of a CensusResult; bump it when a section changes shape. */
export const CENSUS_SCHEMA = "migration-census/v1";
