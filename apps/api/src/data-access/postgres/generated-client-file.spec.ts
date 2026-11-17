import { readFileSync } from 'node:fs';
import path from 'node:path';

import { generatedClientFile } from './transaction.postgres.adapter';

const API_DIR = path.resolve(__dirname, '../../..');
const SCHEMA = readFileSync(
  path.join(API_DIR, 'prisma', 'schema.prisma'),
  'utf8',
);

/** `output` of the schema's generator, resolved against the schema's folder. */
function schemaOutputDir(): string {
  const output = /^\s*output\s*=\s*"([^"]+)"/m.exec(SCHEMA);
  if (!output) throw new Error('prisma/schema.prisma names no output');
  return path.resolve(API_DIR, 'prisma', output[1]);
}

describe('generatedClientFile (#6408 PR B)', () => {
  it('names the compiled client for built code, which Node cannot load as .ts from node_modules', () => {
    const built = path.join(
      API_DIR,
      'dist/data-access/postgres/transaction.postgres.adapter.js',
    );
    expect(generatedClientFile(built)).toBe(
      path.join(schemaOutputDir(), 'client.js'),
    );
  });

  it('names the TypeScript client for source run through a TypeScript loader, as Jest does', () => {
    const source = path.join(
      API_DIR,
      'src/data-access/postgres/transaction.postgres.adapter.ts',
    );
    expect(generatedClientFile(source)).toBe(
      path.join(schemaOutputDir(), 'client.ts'),
    );
    expect(generatedClientFile(__filename)).toBe(
      path.join(schemaOutputDir(), 'client.ts'),
    );
  });

  it('keeps the generator on extensionless imports, so one set of files serves Jest and the compiled client', () => {
    // `prisma:compile` compiles with swc, which keeps `./enums` as written. A
    // `./enums.ts` specifier would make the compiled client require the `.ts`
    // files again, which Node refuses in node_modules.
    expect(SCHEMA).toMatch(/^\s*importFileExtension\s*=\s*""\s*$/m);
  });
});
