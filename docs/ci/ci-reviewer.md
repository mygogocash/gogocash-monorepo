# CI reviewer pilot

This note is the operator guide for the read-only CI reviewer. Reusable lessons for the stage 2 fixes live in docs/agents/lessons/CI.

## What a run prints

A `pull_request` event prints `NO VERDICT (dry run)` and writes need-suites `no`. A manual dry-run phase prints `NO VERDICT (no key)`. That phase does not mint a token and does not read the OIDC request environment.

`CI_REVIEWER_PAID` must equal `on` or the run prints `NO VERDICT (paused)`. Turn paid off with `depot ci vars set CI_REVIEWER_PAID --repo mygogocash/gogocash-monorepo --value off`. Turn it on with `depot ci vars set CI_REVIEWER_PAID --repo mygogocash/gogocash-monorepo --value on`. Do not run those commands from this note. Do not print or run a Depot secret command.

A paid review whose OIDC request environment is missing prints `NO VERDICT (no credentials)`. An HTTP 401 from the token exchange prints `NO VERDICT (no access)`. The response body is never printed. Any other token-exchange failure prints `NO VERDICT (error: oidc)` and the error message is not printed.

Do not add an API key. Do not tell anyone to add one. The SDK environment never receives an API key, an auth token, a profile, a scope, or the OIDC request names, not even as empty strings.

## Tools the model may use

The model may use Read, Grep, and Glob. Bash, Write, Edit, WebFetch, WebSearch, Task, and MCP are disallowed. `mcpServers`, `settingSources`, `agents`, `skills`, and `plugins` are empty. `disallowedTools` lists every built-in except Read, Grep, and Glob.

The path guard checks the real path of every tool call. It denies `/proc`, `/sys`, `/dev`, `RUNNER_TEMP`, the credential folder, the SDK child's HOME, the federation cache, and anything outside the checkout. A checkout that lives under the runner HOME is allowed. The rest of that HOME is outside the checkout. An empty Read is denied. An empty Grep or Glob is allowed and its path is rewritten to the checkout. An allowed Read, Grep, or Glob rewrites `file_path` or `path` to the resolved real path.

## Where the account table is read

Selection reads the account table with `git show` of `refs/remotes/origin/main:scripts/ci-reviewer/accounts.json`. It never reads the copy in the pull request checkout. The gate job does not read the table.

## How to update the account table

The checked-in rows stay disabled and their federation ids stay empty. An empty federation id is unmapped, and unmapped wins over disabled. Every account stays disabled until Fronk fills the four federation ids and sets `enabled` to true. Do not invent those ids. The cursor row stays not wired yet. The rows do not name a key. The runner reads the federation ids. One-line edits for credits, caps, priority, and pause take effect at the next paid run after the merge. A typo only skips that account.

BH1 and BH2 use `use_until` `2026-12-02T17:00:00Z`. GOGOCASH uses `use_until` `2026-12-12T17:00:00Z`, which is 13 December 2026 00:00 ICT. A credit whose `use_until` equals the current time is expired.

Fronk checks the GoGoCash Console before any paid review. Check the Console. Use the December 2026 Startups credit. Never use the April 2027 credit. The service account belongs to the workspace `ci-review`. The monthly spend limit stays below the Startups balance.

## Federation

The credential module returns `env` and `cleanup`. `env` holds the five federation names, `HOME`, and `CLAUDE_CODE_FEDERATION_CACHE_DIR`. The token file is refreshed every 60 seconds. `cleanup` deletes that directory and runs on every exit path. The request-token names stay inside the credential module.

## Spend hold

Before a paid review spends, the runner holds back one per-review cap of 5.00 USD, which is 500 cents, for the previous review whose comment may not be posted yet. The hold is the same for Sonnet and for Opus. A 45 USD day then fits 8 Opus reviews instead of 9. The hold is not added to the posted cost. A unit test fails if the hold is dropped.

A token shape in the patch or the stat prints `NO VERDICT (secret shape in diff)` with post `skip` before any model call, so nothing is posted and nothing is billed, while a posted `NO VERDICT (redacted)` line has no parsed cost and is billed at the 5.00 USD cap on every account.

## Suites

Affected Mongo specs are never reviewed. `prepare-suites` does not run `npm run test:mongo -w gogocash-api` from the checkout. That command would execute pull request code. The review job keeps the OIDC request credential in its environment and writes the minted token under `$RUNNER_TEMP/ci-reviewer-oidc-<hex>`. A child of the runner can read that environment. The suite command therefore stays not run. It still invokes `npm` with `--prefix` pointed at a temporary directory outside the checkout, which does not run the pull request test script, and that directory is removed when the command returns. A suite that cannot run is `NO VERDICT (suites not run)`. A recorded spec that actually fails can still be `VERDICT: FAIL` with `High: the recorded suite failed`. The suite budget is 1200000 milliseconds.

If the suite log contains a key prefix, the runner writes only `post.txt` as `redacted` and exits 1. The workflow file is not edited. That file then replaces the public line with `NO VERDICT (error: prepare)`.

## Why the runner is one long file

The non-test runner is longer than about 400 lines because one process owns the verdict, the summary, the comment, the post file, the suite context, and the token-directory cleanup. Splitting that process would leave an exit path that skips cleanup.
