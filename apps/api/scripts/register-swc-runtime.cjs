'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const swc = require('@swc/core');

/**
 * Resolve tsconfig `baseUrl` imports the way the Nest build does.
 *
 * 734 files under `src` import each other as `src/foo/bar` rather than
 * relatively. `tsc` resolves those through `baseUrl`; Node does not — it treats
 * `src/...` as a bare package name, looks in node_modules, and throws
 * MODULE_NOT_FOUND. Compiling TypeScript is not enough on its own.
 *
 * This surfaced in the production container, where
 * `npm run seed:quest-tasks:dry` died loading
 * `src/point/schemas/quest.schema.ts` -> `src/offer/schemas/offer.schema`,
 * while the same script loaded fine on a developer machine. Anchoring on this
 * file's own directory makes resolution independent of cwd and of whatever
 * node_modules layout happens to exist.
 */
const API_ROOT = path.resolve(__dirname, '..');
const originalResolveFilename = Module._resolveFilename;
Module._resolveFilename = function resolveWithBaseUrl(request, ...rest) {
  if (typeof request === 'string' && request.startsWith('src/')) {
    try {
      return originalResolveFilename.call(
        this,
        path.join(API_ROOT, request),
        ...rest,
      );
    } catch {
      // Fall through: a real package named `src/...` should still win over a
      // silent failure here.
    }
  }
  return originalResolveFilename.call(this, request, ...rest);
};

// SWC emits inline source maps below. Enable Node's native source-map support
// once here so every development and operator command reports original
// TypeScript locations without requiring each package script to repeat a flag.
process.setSourceMapsEnabled(true);

/**
 * Minimal TypeScript require hook for operator scripts.
 *
 * @swc-node/register currently reads TypeScript's removed `Extension` API and
 * crashes with the repository's TypeScript 7 toolchain. This hook stays on the
 * public SWC transform API and does not alter application/package config.
 */
require.extensions['.ts'] = function registerTypeScript(module, filename) {
  const source = fs.readFileSync(filename, 'utf8');
  const { code } = swc.transformSync(source, {
    filename,
    sourceMaps: 'inline',
    jsc: {
      parser: {
        syntax: 'typescript',
        decorators: true,
        dynamicImport: true,
      },
      transform: {
        legacyDecorator: true,
        decoratorMetadata: true,
      },
      target: 'es2021',
      keepClassNames: true,
    },
    module: {
      type: 'commonjs',
      ignoreDynamic: true,
    },
  });
  module._compile(code, filename);
};

// The branded email templates (src/email/templates/*.tsx) are react-email
// components. Register a .tsx hook so start:dev and operator scripts can load
// any code path that imports a template; production runs precompiled dist and
// is unaffected. Mirrors the .ts hook with JSX (React automatic runtime) on.
require.extensions['.tsx'] = function registerTsx(module, filename) {
  const source = fs.readFileSync(filename, 'utf8');
  const { code } = swc.transformSync(source, {
    filename,
    sourceMaps: 'inline',
    jsc: {
      parser: {
        syntax: 'typescript',
        tsx: true,
        decorators: true,
        dynamicImport: true,
      },
      transform: {
        legacyDecorator: true,
        decoratorMetadata: true,
        react: {
          runtime: 'automatic',
        },
      },
      target: 'es2021',
      keepClassNames: true,
    },
    module: {
      type: 'commonjs',
      ignoreDynamic: true,
    },
  });
  module._compile(code, filename);
};
