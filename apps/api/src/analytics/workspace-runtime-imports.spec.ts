import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Packaging contract for workspace imports.
 *
 * apps/api ships as a slim runtime image: the final stage copies dist and
 * node_modules but NOT packages/. Workspace deps resolve through npm symlinks
 * (node_modules/@gogocash/x -> ../../packages/x), so a *runtime* (value) import
 * of a workspace package leaves a dangling symlink in the image and the process
 * dies with MODULE_NOT_FOUND during Nest bootstrap.
 *
 * Neither typecheck nor jest can catch that — both resolve the symlink fine in
 * the dev tree, so the failure only appears at deploy. @gogocash/contracts
 * survives today purely because apps/api imports it with `import type` (see its
 * package.json: "the API imports types only; its runtime never loads this
 * package"). That convention is load-bearing but was never enforced.
 *
 * Invariant: EITHER apps/api imports workspace packages as types only, OR the
 * Dockerfile's runtime stage ships packages/. This test fails if neither holds.
 */

const API_DIR = resolve(__dirname, '../..');
const SRC_DIR = join(API_DIR, 'src');
const DOCKERFILE = join(API_DIR, 'Dockerfile');

const WORKSPACE_SCOPE = '@gogocash/';

interface WorkspaceImport {
  readonly file: string;
  readonly specifier: string;
  readonly clause: string;
}

function collectSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);

    if (statSync(full).isDirectory()) {
      collectSourceFiles(full, acc);
      continue;
    }

    if (full.endsWith('.ts') && !full.endsWith('.spec.ts')) {
      acc.push(full);
    }
  }

  return acc;
}

/**
 * True when the import clause emits no runtime binding — `import type { X }`,
 * or a brace list whose every specifier is individually `type`-prefixed. Those
 * are erased at compile time, so they never produce a require().
 */
function isTypeOnlyClause(clause: string): boolean {
  const normalized = clause.trim();

  if (normalized.startsWith('type ')) {
    return true;
  }

  const braced = normalized.match(/^\{([\s\S]*)\}$/);

  if (!braced) {
    // Default or namespace import (`import x from` / `import * as x from`),
    // or a bare side-effect import. All emit a runtime require.
    return false;
  }

  const specifiers = braced[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return (
    specifiers.length > 0 && specifiers.every((s) => s.startsWith('type '))
  );
}

function findWorkspaceImports(): WorkspaceImport[] {
  const found: WorkspaceImport[] = [];
  const importPattern =
    /import\s+([\s\S]*?)\s*from\s*['"]([^'"]+)['"]|import\s+['"]([^'"]+)['"]/g;

  for (const file of collectSourceFiles(SRC_DIR)) {
    const source = readFileSync(file, 'utf8');

    for (const match of source.matchAll(importPattern)) {
      const [, clause, specifier, sideEffectSpecifier] = match;
      const target = specifier ?? sideEffectSpecifier;

      if (!target?.startsWith(WORKSPACE_SCOPE)) {
        continue;
      }

      // A bare `import '@gogocash/x'` has no clause and is always runtime.
      if (sideEffectSpecifier || !isTypeOnlyClause(clause ?? '')) {
        found.push({
          file: file.slice(API_DIR.length + 1),
          specifier: target,
          clause: (clause ?? '').replace(/\s+/g, ' ').trim(),
        });
      }
    }
  }

  return found;
}

interface PackageManifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

/**
 * Workspace packages imported at runtime but not declared under `dependencies`.
 *
 * Absence from `dependencies` is the whole test — do NOT additionally require
 * presence in `devDependencies`. A package declared in neither section is the
 * worse failure (npm may not link it at all), and gating on the dev entry would
 * skip exactly that case.
 */
export function findMisdeclaredRuntimeDeps(
  specifiers: readonly string[],
  pkg: PackageManifest,
): string[] {
  return [...new Set(specifiers)].filter(
    (name) => pkg.dependencies?.[name] === undefined,
  );
}

/** The last `FROM` block in the Dockerfile — the stage that actually ships. */
function readRuntimeStage(): string {
  const dockerfile = readFileSync(DOCKERFILE, 'utf8');
  const stages = dockerfile.split(/^FROM /m);

  return stages[stages.length - 1];
}

function runtimeStageShipsPackages(): boolean {
  return readRuntimeStage()
    .split('\n')
    .filter((line) => line.trim().startsWith('COPY '))
    .some((line) => /(^|[\s/])packages(\s|\/|$)/.test(line));
}

describe('apps/api workspace imports > given the slim runtime image', () => {
  it('ships packages/ whenever any source file runtime-imports a workspace package', () => {
    const runtimeImports = findWorkspaceImports();

    if (runtimeImports.length === 0) {
      // Types-only convention holds; the image does not need packages/.
      return;
    }

    const detail = runtimeImports
      .map((i) => `  ${i.file}: import ${i.clause} from '${i.specifier}'`)
      .join('\n');

    expect({ shipsPackages: runtimeStageShipsPackages(), detail }).toEqual({
      shipsPackages: true,
      detail,
    });
  });

  // The runtime stage copies node_modules wholesale today, so devDependencies
  // still resolve — but the Dockerfile's own comment shows `npm ci --omit=dev`
  // was considered for this stage. Declaring a runtime dep as dev leaves that
  // trap armed. Types-only workspace deps (contracts, tsconfig) stay dev.
  it('declares every runtime-imported workspace package under dependencies', () => {
    const runtimeImports = findWorkspaceImports();
    const pkg = JSON.parse(
      readFileSync(join(API_DIR, 'package.json'), 'utf8'),
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    expect(
      findMisdeclaredRuntimeDeps(
        runtimeImports.map((i) => i.specifier),
        pkg,
      ),
    ).toEqual([]);
  });

  it('flags a runtime workspace import declared only under devDependencies', () => {
    expect(
      findMisdeclaredRuntimeDeps(['@gogocash/analytics-schema'], {
        devDependencies: { '@gogocash/analytics-schema': '0.1.0' },
      }),
    ).toEqual(['@gogocash/analytics-schema']);
  });

  // The worse case, and the one an "is it in devDependencies?" guard skips:
  // npm may not link an undeclared workspace package into node_modules at all.
  it('flags a runtime workspace import declared in neither section', () => {
    expect(
      findMisdeclaredRuntimeDeps(['@gogocash/ghost'], {
        dependencies: { '@gogocash/contracts': '0.1.0' },
        devDependencies: { '@gogocash/tsconfig': '0.1.0' },
      }),
    ).toEqual(['@gogocash/ghost']);
  });

  it('accepts a runtime workspace import declared under dependencies', () => {
    expect(
      findMisdeclaredRuntimeDeps(['@gogocash/analytics-schema'], {
        dependencies: { '@gogocash/analytics-schema': '0.1.0' },
        devDependencies: { '@gogocash/tsconfig': '0.1.0' },
      }),
    ).toEqual([]);
  });

  it('classifies `import type` from a workspace package as non-runtime', () => {
    expect(isTypeOnlyClause('type { OfferDisplayTags }')).toBe(true);
    expect(isTypeOnlyClause('{ type EventName }')).toBe(true);
    expect(isTypeOnlyClause('{ EVENT_ROUTING_POLICY, type EventName }')).toBe(
      false,
    );
    expect(isTypeOnlyClause('{ EVENT_ROUTING_POLICY }')).toBe(false);
    expect(isTypeOnlyClause('* as schema')).toBe(false);
  });
});
