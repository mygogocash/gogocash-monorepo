/*
 * Local checkouts keep a populated apps/api/.env; CI has none. Specs that
 * spawn the guarded CLIs delete an env var from the child env and assert the
 * CLI aborts — but those CLIs `import 'dotenv/config'`, which re-reads .env
 * off disk and re-supplies the very var the spec removed, so the guard never
 * fired in any populated checkout (the 2026-08-15 "local baseline"; mechanism
 * proven 2026-08-16 by DOTENV_CONFIG_PATH override from two directions).
 *
 * Pointing DOTENV_CONFIG_PATH at a nonexistent file makes dotenv a silent
 * no-op for the jest process AND for every spawned child that inherits
 * process.env — a local run now sees exactly what CI sees. Operators running
 * the scripts for real are untouched: this file is jest setup only.
 */
process.env.DOTENV_CONFIG_PATH = '/nonexistent/apps-api-jest.env';
