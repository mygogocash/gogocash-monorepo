# CI reviewer pilot

This note is the operator guide for the read-only CI reviewer. Lessons: none.

## What a run prints

A `pull_request` event prints `NO VERDICT (dry run)` and writes need-suites `no`. A manual dry-run phase prints `NO VERDICT (no key)`. That phase does not mint a token and does not read the OIDC request environment.

`CI_REVIEWER_PAID` must equal `on` or the run prints `NO VERDICT (paused)`. Say that variable in prose. Do not print or run a Depot secret command or a Depot variable command from this note.

A paid review whose OIDC request environment is missing prints `NO VERDICT (no credentials)`. An HTTP 401 from the token exchange prints `NO VERDICT (no access)`. The response body is never printed. Any other token-exchange failure prints `NO VERDICT (error: oidc)` and the error message is not printed.

Do not add an API key. Do not tell anyone to add one. The SDK environment never receives an API key, an auth token, a profile, a scope, or the OIDC request names, not even as empty strings.

## Tools the model may use

The model may use Read, Grep, and Glob. Bash, Write, Edit, WebFetch, WebSearch, Task, and MCP are disallowed. `mcpServers`, `settingSources`, `agents`, `skills`, and `plugins` are empty. `disallowedTools` lists every built-in except Read, Grep, and Glob.

The path guard checks the real path of every tool call. It denies `/proc`, `/sys`, `/dev`, `RUNNER_TEMP`, `HOME`, the federation cache folder, and anything outside the checkout. An empty Read is denied. An empty Grep or Glob is allowed and its path is rewritten to the checkout. An allowed Read, Grep, or Glob rewrites `file_path` or `path` to the resolved real path.

## Where the account table is read

Selection reads the account table with `git show` of `refs/remotes/origin/main:scripts/ci-reviewer/accounts.json`. It never reads the copy in the pull request checkout. The gate job does not read the table.

## How to update the account table

The checked-in rows stay disabled and their federation ids stay empty. An empty federation id is unmapped, and unmapped wins over disabled. Every account stays disabled until Fronk fills the four federation ids and sets `enabled` to true. Do not invent those ids. The cursor row stays not wired yet. Each row still names its mapped key so the workflow contract test can see it. The runner reads the federation ids. Removing those names waits on the workflow contract change in round 3.

BH1 and BH2 use `use_until` `2026-12-02T17:00:00Z`. GOGOCASH uses `use_until` `2026-12-12T17:00:00Z`, which is 13 December 2026 00:00 ICT. A credit whose `use_until` equals the current time is expired.

Fronk checks the GoGoCash Console before any paid review. The December 2026 Startups credit may be used. The April 2027 credit must not. The service account belongs to the workspace `ci-review`. The monthly spend limit stays below the Startups balance.

## Federation

The credential module returns `env` and `cleanup`. `env` holds the five federation names, `HOME`, and `CLAUDE_CODE_FEDERATION_CACHE_DIR`. The token file is refreshed every 60 seconds. `cleanup` deletes that directory and runs on every exit path. The request-token names stay inside the credential module.

## Spend hold

Before a paid review spends, the runner holds back one per-review cap of 5.00 USD, which is 500 cents, for the previous review whose comment may not be posted yet. The hold is the same for Sonnet and for Opus. A 45 USD day then fits 8 Opus reviews instead of 9. The hold is not added to the posted cost. A unit test fails if the hold is dropped.

## Known workflow gaps

The post job is still in the `ci-reviewer-paid` concurrency group. A newer queued job can cancel a pending post. That is known, it is not fixed in the scripts commit, and it is fix round 3 for Fable. `id-token: write` on the review job only, and removal of the key secrets, are also round 3. Until that lands, a paid review with the request environment missing prints `NO VERDICT (no credentials)`.

## Suites

`prepare-suites` runs `npm` with `--prefix` pointed at a temporary directory outside the checkout. That prefix does not see the workspace, so the suite command is likely to exit non-zero. The public result is then `VERDICT: FAIL` with the finding `High: the recorded suite failed`, and the model is not called. The suite budget is 1200000 milliseconds.

If the suite log contains a key prefix, the runner writes only `post.txt` as `redacted` and exits 1. The workflow file is not edited. That file then replaces the public line with `NO VERDICT (error: prepare)`.

## Why the runner is one long file

The non-test runner is longer than about 400 lines because one process owns the verdict, the summary, the comment, the post file, the suite context, and the token-directory cleanup. Splitting that process would leave an exit path that skips cleanup.
