import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { Logger } from '@nestjs/common';

import {
  ADMIN_AUTHZ_MATRIX_FIXTURE,
  buildAdminAuthzMatrix,
  formatAdminAuthzMatrix,
} from '../src/admin/admin-authz-matrix';

/**
 * Regenerates packages/workers-kernel/test/fixtures/admin-authz-matrix.json
 * from Nest's real admin guards (migration S1, W1). Offline: AppModule is
 * loaded for its metadata only, the database reads are stubbed and the
 * tokens are signed with a fixed public test secret. The
 * admin-authz-matrix.golden spec fails when the committed file is stale.
 */
async function main(): Promise<void> {
  // The exception filter logs every refusal it renders.
  Logger.overrideLogger(false);
  const matrix = await buildAdminAuthzMatrix();
  mkdirSync(dirname(ADMIN_AUTHZ_MATRIX_FIXTURE), { recursive: true });
  writeFileSync(ADMIN_AUTHZ_MATRIX_FIXTURE, formatAdminAuthzMatrix(matrix));
  process.stdout.write(
    `admin-authz-matrix: written (${matrix.cases.length} cases)\n`,
  );
}

main().catch((error: unknown) => {
  const code =
    error instanceof Error && /^[A-Z][A-Z0-9_]+$/.test(error.message)
      ? error.message
      : 'UNEXPECTED_FAILURE';
  process.stderr.write(`admin-authz-matrix failed: ${code}\n`);
  process.exitCode = 1;
});
