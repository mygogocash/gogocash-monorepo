import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { PrismaPg } from '@prisma/adapter-pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

/**
 * The generated client lives in node_modules/.generated (see
 * prisma/schema.prisma), which nothing generates at install time. This spec
 * generates it itself in `beforeAll`, so it never depends on install order, on
 * a restored node_modules cache, or on a client older than schema.prisma.
 *
 * Because the client may not exist when `tsc` runs, no file may import its
 * TYPES: the spec loads it with a run-time `import()` and types the little it
 * uses through the local interfaces below (the casts stop at this file).
 * Revisit when product code first imports the client (follow-up in
 * knowledge/practice/data-access-pattern.md).
 */
interface PrismaTx {
  $queryRawUnsafe<T>(query: string): Promise<T>;
}
interface PrismaClientLike {
  $queryRaw<T>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  $transaction<T>(
    fn: (tx: PrismaTx) => Promise<T>,
    options?: { isolationLevel?: string },
  ): Promise<T>;
  $disconnect(): Promise<void>;
}
type PrismaClientConstructor = new (options: {
  adapter: unknown;
}) => PrismaClientLike;

const API_DIR = path.resolve(__dirname, '../../..');
const GENERATED_DIR = path.join(
  API_DIR,
  'node_modules',
  '.generated',
  'prisma',
);

/**
 * #6602 (D6 on #6341): Prisma 7.10.1 enters apps/api with an empty schema.
 * Nothing in src/ imports the client except this spec. It proves three things:
 * the client works over `@prisma/adapter-pg` on a real PostgreSQL 18, the
 * three packages are exactly the reviewed version, and no query engine binary
 * is present or loaded.
 */
const PINNED = '7.10.1';
const PACKAGES = ['prisma', '@prisma/client', '@prisma/adapter-pg'] as const;

/**
 * The folder npm installed `name` into, found the way Node does: the nearest
 * `node_modules/<name>` above the working directory (the repository hoists it
 * to the root).
 */
function installedDir(name: string): string {
  let dir = process.cwd();
  for (;;) {
    const candidate = path.join(dir, 'node_modules', name);
    if (existsSync(path.join(candidate, 'package.json'))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`${name} is not installed`);
    dir = parent;
  }
}

function installedVersion(name: string): string {
  const manifest = JSON.parse(
    readFileSync(path.join(installedDir(name), 'package.json'), 'utf8'),
  ) as { name: string; version: string };
  expect(manifest.name).toBe(name);
  return manifest.version;
}

/** Every file under `root`, without following links. */
function filesUnder(root: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) found.push(...filesUnder(full));
    else if (entry.isFile()) found.push(full);
  }
  return found;
}

const skipReason = postgresTestSkipReason();
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[prisma client postgres spec] skipped: ${skipReason}`);
}

beforeAll(() => {
  // The same npm script a developer runs. It downloads no binary (see
  // prisma/schema-engine-disabled.cjs) and always rewrites the client.
  // Output is kept and printed only when generation fails.
  const result = spawnSync('npm', ['run', 'prisma:generate'], {
    cwd: API_DIR,
    encoding: 'utf8',
    timeout: 110_000,
  });
  if (result.status !== 0) {
    console.error(`${result.stdout}\n${result.stderr}\n${result.error ?? ''}`);
  }
  expect(result.status).toBe(0);
}, 120_000);

describe('Prisma 7.10.1 packages', () => {
  it.each(PACKAGES)(`%s is installed at exactly ${PINNED}`, (name) => {
    expect(installedVersion(name)).toBe(PINNED);
  });

  it('declares the three packages with an exact version, not a range', () => {
    const manifest = JSON.parse(
      readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'),
    ) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const declared = {
      ...manifest.devDependencies,
      ...manifest.dependencies,
    };
    for (const name of PACKAGES) expect(declared[name]).toBe(PINNED);
  });

  it('has no query engine binary: version 7 compiles queries in WebAssembly', () => {
    const roots = [installedDir('@prisma/client'), GENERATED_DIR];
    const engineFiles = roots
      .flatMap(filesUnder)
      .filter((file) => /query[_-]engine/i.test(path.basename(file)));
    expect(engineFiles).toEqual([]);
    // The generated client says which engine it uses.
    const generated = readFileSync(
      path.join(roots[1], 'internal', 'class.ts'),
      'utf8',
    );
    expect(generated).toContain('getQueryCompilerWasmModule');
    // The package carries its compiler as WebAssembly text, not a native file.
    const wasm = filesUnder(path.join(roots[0], 'runtime')).filter((file) =>
      /query_compiler_fast_bg\.postgresql\.wasm/.test(file),
    );
    expect(wasm.length).toBeGreaterThan(0);
    for (const file of wasm) expect(statSync(file).size).toBeGreaterThan(0);
  });
});

describePostgres('Prisma Client over @prisma/adapter-pg', () => {
  let postgres: TestPostgres;
  let prisma: PrismaClientLike;

  beforeAll(async () => {
    postgres = await startTestPostgres();
    // @prisma/adapter-pg brings its own @types/pg (8.23.1, it asks for
    // ^8.16.0) and this package pins 8.15.6, so the two `Pool` types differ
    // although both describe the one `pg` 8.23.1 at run time. Moving the
    // repository's @types/pg to 8.23.1 would remove the cast.
    const pool = postgres.newPool(2) as unknown as ConstructorParameters<
      typeof PrismaPg
    >[0];
    const generated = (await import(path.join(GENERATED_DIR, 'client.ts'))) as {
      PrismaClient: PrismaClientConstructor;
    };
    prisma = new generated.PrismaClient({ adapter: new PrismaPg(pool) });
  }, 120_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await postgres?.stop();
  }, 60_000);

  it('answers SELECT 1 through $queryRaw', async () => {
    const rows = await prisma.$queryRaw<{ one: number }[]>`SELECT 1 AS one`;
    expect(rows).toEqual([{ one: 1 }]);
  });

  it('runs a RepeatableRead transaction at that isolation level', async () => {
    const level = await prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRawUnsafe<
          { transaction_isolation: string }[]
        >('SHOW transaction_isolation');
        return rows[0].transaction_isolation;
      },
      { isolationLevel: 'RepeatableRead' },
    );
    expect(level).toBe('repeatable read');
  });

  it('loads no query engine or schema engine library while it runs', async () => {
    await prisma.$queryRaw`SELECT 1`;
    const report = process.report?.getReport() as unknown as {
      sharedObjects?: string[];
    };
    const loaded = (report?.sharedObjects ?? []).filter((file) =>
      /query[_-]engine|schema[_-]engine/i.test(file),
    );
    expect(loaded).toEqual([]);
  });
});
