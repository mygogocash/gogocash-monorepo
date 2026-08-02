import { spawnSync } from 'node:child_process';

import {
  API_ROUTE_BUILD_INPUT_PATHS,
  PREVIEW_API_ORIGIN,
  RouteInventoryError,
  assertCleanApiTree,
  createApiRouteInventory,
  verifyPreviewRouteInventory,
} from '../src/audit/api-route-inventory';

type CliOptions = {
  verifyPreview: boolean;
  previewOrigin: string;
  expectedRevision?: string;
};

class CliArgumentError extends Error {
  readonly code = 'INVALID_CLI_ARGUMENTS';
}

function parseArguments(args: readonly string[]): CliOptions {
  const options: CliOptions = {
    verifyPreview: false,
    previewOrigin: PREVIEW_API_ORIGIN,
  };
  for (const argument of args) {
    if (argument === '--verify-preview') {
      options.verifyPreview = true;
      continue;
    }
    if (argument.startsWith('--preview-origin=')) {
      options.previewOrigin = argument.slice('--preview-origin='.length);
      continue;
    }
    if (argument.startsWith('--expected-sha=')) {
      options.expectedRevision = argument.slice('--expected-sha='.length);
      continue;
    }
    throw new CliArgumentError();
  }
  if (!options.verifyPreview && options.previewOrigin !== PREVIEW_API_ORIGIN) {
    throw new CliArgumentError();
  }
  return options;
}

function git(args: readonly string[], cwd: string): string {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 2 * 1024 * 1024,
    shell: false,
  });
  if (result.status !== 0 || result.error) {
    const error = new Error();
    error.name = 'LOCAL_GIT_STATE_UNAVAILABLE';
    throw error;
  }
  return result.stdout.trim();
}

async function main(): Promise<void> {
  const options = parseArguments(process.argv.slice(2));
  const repositoryRoot = git(['rev-parse', '--show-toplevel'], process.cwd());
  const apiStatus = git(
    [
      'status',
      '--porcelain=v1',
      '--untracked-files=all',
      '--',
      ...API_ROUTE_BUILD_INPUT_PATHS,
    ],
    repositoryRoot,
  );
  assertCleanApiTree(apiStatus);

  const sourceRevision = git(['rev-parse', 'HEAD'], repositoryRoot)
    .trim()
    .toLowerCase();
  if (
    options.expectedRevision !== undefined &&
    options.expectedRevision.trim().toLowerCase() !== sourceRevision
  ) {
    const error = new Error();
    error.name = 'EXPECTED_REVISION_MISMATCH';
    throw error;
  }

  const inventory = await createApiRouteInventory(sourceRevision);
  const output = options.verifyPreview
    ? {
        ...inventory,
        preview_verification: await verifyPreviewRouteInventory({
          sourceInventory: inventory,
          previewOrigin: options.previewOrigin,
          expectedRevision: sourceRevision,
        }),
      }
    : inventory;
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
}

main().catch((error: unknown) => {
  const code =
    error instanceof RouteInventoryError
      ? error.code
      : error instanceof CliArgumentError
        ? error.code
        : error instanceof Error && /^[A-Z][A-Z0-9_]+$/.test(error.name)
          ? error.name
          : 'UNEXPECTED_FAILURE';
  process.stderr.write(`api-route-inventory failed: ${code}\n`);
  process.exitCode = 1;
});
