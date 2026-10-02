/**
 * Discovers and loads the Mongoose schema modules under apps/api/src (#3044).
 *
 * A schema module is a non-spec `.ts` file that calls
 * `SchemaFactory.createForClass` or declares `export const <Name>Schema`. The
 * second pattern catches schemas built another way, such as
 * `SpecificPageBannerSchema = BannerSchema.clone()`. Every candidate is loaded
 * once with `require`, and each export that is a `mongoose.Schema` instance is
 * collected with its file and export name. The census (#3044 entry [1]) found
 * these imports free of app-level side effects: no env reads, timers, network,
 * model compilation or file writes.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { Schema } from 'mongoose';

export interface SchemaExport {
  /** Absolute module path. */
  readonly file: string;
  /** Repository-relative path with `/` separators. */
  readonly repoFile: string;
  readonly exportName: string;
  /** `<repoFile>#<exportName>`. */
  readonly key: string;
  readonly schema: Schema;
}

export interface LoadedSchemaModules {
  /** Absolute paths of the loaded modules, sorted. */
  readonly files: readonly string[];
  /** Every Schema export, sorted by key. One object can appear under several keys. */
  readonly exports: readonly SchemaExport[];
  readonly byKey: ReadonlyMap<string, Schema>;
  readonly elapsedMs: number;
}

const SCHEMA_SOURCE =
  /SchemaFactory\.createForClass|export\s+const\s+[A-Za-z0-9_$]+Schema\b/;

export function schemaKey(repoFile: string, exportName: string): string {
  return `${repoFile}#${exportName}`;
}

export function repoRelative(repoRoot: string, file: string): string {
  return relative(repoRoot, file).split(sep).join('/');
}

/** The repository root for an apps/api directory. */
export function defaultRepoRoot(apiRoot: string): string {
  return resolve(apiRoot, '..', '..');
}

function isSourceFile(name: string, extensions: readonly string[]): boolean {
  if (name.endsWith('.d.ts') || /\.spec\.tsx?$/.test(name)) return false;
  return extensions.some((extension) => name.endsWith(extension));
}

/**
 * Non-spec source files under `<apiRoot>/src`, sorted by absolute path. Spec
 * files, declaration files and node_modules are skipped.
 */
export function apiSourceFiles(
  apiRoot: string,
  extensions: readonly string[] = ['.ts'],
): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && isSourceFile(entry.name, extensions)) {
        out.push(path);
      }
    }
  };
  visit(join(apiRoot, 'src'));
  return out.sort();
}

/** Candidate schema modules: non-spec `.ts` files under src that declare a schema. */
export function discoverSchemaFiles(apiRoot: string): string[] {
  return apiSourceFiles(apiRoot).filter((file) =>
    SCHEMA_SOURCE.test(readFileSync(file, 'utf8')),
  );
}

function looksLikeForeignSchema(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as {
    constructor?: { name?: unknown };
    eachPath?: unknown;
    indexes?: unknown;
  };
  return (
    candidate.constructor?.name === 'Schema' &&
    typeof candidate.eachPath === 'function' &&
    typeof candidate.indexes === 'function'
  );
}

/**
 * Requires each file once and collects its Schema exports. Throws
 * `FOREIGN_MONGOOSE_SCHEMA` when an export looks like a Schema from another
 * mongoose copy: `instanceof` would silently miss it, and with it a whole
 * collection.
 */
export function loadSchemaModules(
  files: readonly string[],
  repoRoot: string,
): LoadedSchemaModules {
  const started = performance.now();
  const sorted = [...new Set(files)].sort();
  const exports: SchemaExport[] = [];
  for (const file of sorted) {
    const loaded = require(file) as Record<string, unknown>;
    const repoFile = repoRelative(repoRoot, file);
    for (const exportName of Object.keys(loaded).sort()) {
      const value = loaded[exportName];
      if (value instanceof Schema) {
        exports.push({
          file,
          repoFile,
          exportName,
          key: schemaKey(repoFile, exportName),
          schema: value,
        });
      } else if (looksLikeForeignSchema(value)) {
        throw new Error(
          `FOREIGN_MONGOOSE_SCHEMA ${schemaKey(repoFile, exportName)}: not an instance of this mongoose copy's Schema`,
        );
      }
    }
  }
  exports.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return {
    files: sorted,
    exports,
    byKey: new Map(exports.map((entry) => [entry.key, entry.schema])),
    elapsedMs: performance.now() - started,
  };
}
