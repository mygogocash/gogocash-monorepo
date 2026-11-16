#!/usr/bin/env node
// Stands in for Prisma's schema engine in `npm run prisma:generate`.
//
// The prisma 7.10.1 CLI refuses to start (even `--version`) unless a schema
// engine binary exists, and downloads a 25.6 MB one from binaries.prisma.sh
// when it does not. `prisma generate` never runs it: the client is built by
// WebAssembly inside the CLI. PRISMA_SCHEMA_ENGINE_BINARY points the CLI at
// this file instead, so a build downloads no binary. If anything ever does
// run it (migrate, db pull, db push), it stops here with a clear message.
// For those commands run `npx prisma <command>` without the variable: the CLI
// then fetches the real engine for the pinned version.
process.stderr.write(
  'Prisma schema engine is disabled for `prisma:generate`. Run the Prisma CLI directly (`npx prisma ...`, without PRISMA_SCHEMA_ENGINE_BINARY) to use migrate, db pull or db push.\n',
);
process.exit(1);
