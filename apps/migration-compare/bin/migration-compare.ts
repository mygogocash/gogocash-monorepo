#!/usr/bin/env node
/**
 * Executable entry for migration-compare (#3017): one night of the exact
 * compare. Usage, configuration and exit codes are in
 * apps/migration-compare/README.md.
 */
import { main } from "../src/main.ts";

process.exitCode = await main(process.argv.slice(2), process.env);
