# CI reviewer pilot

This note is the operator guide for the read-only CI reviewer. Reusable lessons for the fix rounds live in docs/agents/lessons/CI.

## What a run prints

A `pull_request` event prints `NO VERDICT (dry run)`. A manual dry-run phase prints `NO VERDICT (no key)`. That phase does not mint a token and does not read the OIDC request environment.

`CI_REVIEWER_PAID` must equal `on` or the run prints `NO VERDICT (paused)`. An unset switch is off. The gate job reads the switch. When it is not `on`, the review job does not start. That is the only job with `id-token: write`, so with the switch off no job that runs has that grant. The prepare job still prints the line, for a pull request that is eligible. Turn paid off with `depot ci vars set CI_REVIEWER_PAID --repo mygogocash/gogocash-monorepo --value off`. Turn it on with `depot ci vars set CI_REVIEWER_PAID --repo mygogocash/gogocash-monorepo --value on`. Do not run those commands from this note. Do not print or run a Depot secret command.

A dispatch for a pull request that is closed or merged prints `NO VERDICT (pull request not open)`. The review job reads the head and the state of the pull request in one call. Only the exact state `OPEN` is reviewed. A state that cannot be read is not open.

A paid review whose OIDC request environment is missing prints `NO VERDICT (no credentials)`. An HTTP 401 from the token exchange prints `NO VERDICT (no access)`. The response body is never printed. Any other token-exchange failure prints `NO VERDICT (error: oidc)` and the error message is not printed. A token request that gets no answer in 10 seconds is such a failure.

Do not add an API key. Do not tell anyone to add one. The SDK environment never receives an API key, an auth token, a profile, a scope, or the OIDC request names, not even as empty strings.

## No pull request code in a dispatch run

The federation rule accepts a token by its run: the event, the branch and the workflow name. It does not name a job. A token minted from any job of a dispatch run on `main` would carry the same claims as the review job's token. Depot's documents say that a job gets the token request credential only with `id-token: write`, and only the review job has that grant. No test in this repository proves that for a second job, so the workflow does not rest on it.

No job of a dispatch run runs code from the pull request. The prepare job checks the head out, and the review job does too, so the files are on disk. Neither job installs a dependency of the checkout, runs one of its package scripts, or starts a file from it. Each job runs `main`'s copy of the runner, which reads the checkout as data with `git`. The one install is the review job's own: the pinned SDK, from npm, into a temp folder outside the checkout.

The prepare job may use the checkout's own copy of the runner in one case: a `pull_request` event, when `main` has no runner yet. A `pull_request` run holds no token the rule accepts. On a dispatch, prepare never copies or starts that copy. Without a runner on `main` it writes `NO VERDICT (error: prepare)`, and the review job writes `NO VERDICT (eligibility unknown)`.

The review job takes no file from the prepare job. There is no context artifact. The review job works out eligibility again itself.

## Tools the model may use

The model may use Read, Grep, and Glob. Bash, Write, Edit, WebFetch, WebSearch, Task, and MCP are disallowed. `mcpServers`, `settingSources`, `agents`, `skills`, and `plugins` are empty. `disallowedTools` lists every built-in except Read, Grep, and Glob.

The path guard checks the real path of every tool call. It denies `/proc`, `/sys`, `/dev`, `RUNNER_TEMP`, the credential folder, the SDK child's HOME, the federation cache, and anything outside the checkout. A checkout that lives under the runner HOME is allowed. The rest of that HOME is outside the checkout. An empty Read is denied. An empty Grep or Glob is allowed and its path is rewritten to the checkout. An allowed Read, Grep, or Glob rewrites `file_path` or `path` to the resolved real path. A tool with any other name is denied, also when its path is inside the checkout.

The SDK child gets `CLAUDE_CODE_DISABLE_FILE_MENTIONS=1` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`. The second one turns off the CLI's own bootstrap call, update check and telemetry.

## Which pull requests are eligible

Eligibility is ten clauses in order. The first one refuses a changed path that starts with `-`, with `NO VERDICT (dash path)`. `main`'s `scripts/risk-tier.mjs` takes the changed paths as arguments. It would read a file named `--repo`, `--pr`, `--base` or `--head` as an option, and that option would hide the path after it. So the runner starts no classifier with such a list, and the clause refuses the pull request by name.

The other nine clauses are unchanged: the tier, the hidden-code scan, the founder lock, the file cap of 100 and the protected paths.

The protected paths include every file of `main` that the runner starts, or hands to a tool it starts: the folder `scripts/ci-reviewer/`, and in `scripts/` the files `risk-tier.mjs`, `risk-tier.config.json` and `check-hidden-code.mjs`. Those files run in the review job, beside the token request credential. A pull request that changes one of them ends `NO VERDICT (protected path)`, also when the classifier calls the change low and unlocked. The three file names are the list `TOOL_FILES` in `scripts/ci-reviewer/eligibility.mjs`. The runner copies and starts the files on that list, and the protected paths read the same list, so a tool added to it is protected with it. A test fails if the runner starts a script that is not on the list, or if the workflow copies another file of `main` to run.

## Where the account table is read

Selection reads the account table with `git show` of `refs/remotes/origin/main:scripts/ci-reviewer/accounts.json`. It never reads the copy in the pull request checkout. The gate job does not read the table.

## How to update the account table

The checked-in rows stay disabled and their federation ids stay empty. An empty federation id is unmapped, and unmapped wins over disabled. Every account stays disabled until Fronk fills the four federation ids and sets `enabled` to true. Do not invent those ids. The cursor row stays not wired yet. The rows do not name a key. The runner reads the federation ids. One-line edits for credits, caps, priority, and pause take effect at the next paid run after the merge. A typo only skips that account.

Filling the four ids and setting `enabled` to true keeps every test green. The tests check the selection rule on a table of their own, not on the checked-in values.

BH1 and BH2 use `use_until` `2026-12-02T17:00:00Z`. GOGOCASH uses `use_until` `2026-12-12T17:00:00Z`, which is 13 December 2026 00:00 ICT. A credit whose `use_until` equals the current time is expired.

Fronk checks the GoGoCash Console before any paid review. Check the Console. Use the December 2026 Startups credit. Never use the April 2027 credit. The service account belongs to the workspace `ci-review`. The monthly spend limit stays below the Startups balance.

## Federation

The credential module returns `env` and `cleanup`. `env` holds the five federation names, `HOME`, and `CLAUDE_CODE_FEDERATION_CACHE_DIR`. The token file is refreshed every 60 seconds. `cleanup` deletes that directory and runs on every exit path. It waits at most 5 seconds for a refresh in flight. The request-token names stay inside the credential module.

An identity token can be exchanged once. The CLI stores each Claude token it gets in the cache folder. The credential module checks that folder every second. When a file there is new or changed, the token in the file is spent, and the module mints the next one at once. It does not start such a mint sooner than 5 seconds after the mint before it. The new state of the folder is recorded only when its token is in the file. So a mint on demand that fails is tried again by the next check after those 5 seconds, until one succeeds. One such mint runs at a time. This matters after a 401 from the API: the CLI then exchanges again at once, and it finds a token it can still exchange.

Two limits remain. The next token is in the file about 1 to 6 seconds after an exchange: up to a second for the check, the 5 seconds between two mints when a mint was just made, and the mint itself. A second exchange before that still reads the spent token and fails. The check also depends on the pinned CLI writing its cache file, which was seen on macOS and read in the Linux binary, not run on a Depot runner. In both cases the review ends with an error line at its true cost, and a new dispatch starts clean.

## The SDK install

The review job installs `@anthropic-ai/claude-agent-sdk@0.3.325` in a temp folder outside the checkout, with `--ignore-scripts`, `--omit=peer` and `--legacy-peer-deps`. The SDK names three peers by open range and loads none of them. Without those two flags npm adds about 100 packages, and a range can resolve to a package published the same day. With them the folder holds two packages: the SDK and the one platform package for the runner. Both are pinned to `0.3.325`, published on 13 November 2026.

The runner then reads what is on disk. Any package besides the SDK and its platform packages, or any other version, ends the run with `NO VERDICT (error: sdk)` before the SDK is loaded. That includes a package nested inside one of them: anything named `node_modules` in a package folder, at any depth, is refused, and so is a link. That check does not depend on which npm ran. The runner removes the install folder and the npm home when the review ends.

To move the pin, change `SDK_VERSION` in `scripts/ci-reviewer/sdk-options.mjs` to a version at least 7 days old.

## Spend hold

Before a paid review spends, the runner holds back one per-review cap of 5.00 USD, which is 500 cents, for the previous review whose comment may not be posted yet. The hold is the same for Sonnet and for Opus. A 45 USD day then fits 8 Opus reviews instead of 9. The hold is not added to the posted cost. A unit test fails if the hold is dropped.

A token shape in the patch or the stat prints `NO VERDICT (secret shape in diff)` with post `skip` before any model call, so nothing is posted and nothing is billed, while a posted `NO VERDICT (redacted)` line has no parsed cost and is billed at the 5.00 USD cap on every account.

## What a review is billed

The posted cost is the cost the SDK reports. The pinned SDK yields an error result and then throws. The runner keeps the result it read before the throw, because that result holds the cost and the reason.

- A budget stop prints `NO VERDICT (budget)`. Its cost can be above the cap, because the budget is checked between turns. The true cost is recorded.
- A turn stop prints `NO VERDICT (cap)`.
- An API error prints `NO VERDICT (error: api)`.
- Any other error result prints `NO VERDICT (error: <subtype>)`.
- A stream that throws after a success result prints `NO VERDICT (error: <kind>)`. No verdict is read from a run that did not end cleanly.

The cap, 5.00 USD for Opus and 1.50 USD for Sonnet, is billed when no cost is readable: the review threw before any result, or the result held no number.

A redacted review is the one case that is billed a flat 5.00 USD although its cost was read. Its comment is the post job's fixed line with no account line, so the ledger counts it as unreadable, on every account. Text in a pull request can lead the model to write a token shape, and the verdict is then redacted after the spend. Eight such reviews use up a 45 USD day. That over-counts and never hides spend.

## The posted comment

The first five lines of a comment are the runner's own: the title, a blank line, the verdict, the head and the account line. The ledger reads the fifth line. The model's findings follow inside one fenced code block, so GitHub shows them as plain text. No image is fetched, no mention notifies anyone, and no HTML renders. The fence is one backtick longer than the longest run of backticks in the findings, so the findings cannot close it. A run of more than 64 backticks is cut to 64 before the fence is sized, so backticks cannot push the findings out of the comment. The verdict file in the artifact keeps the findings as the model wrote them.

The brief asks the model to start each finding line with its severity word and a colon. A `VERDICT: PASS` whose findings name a Critical, High or Medium finding becomes `VERDICT: FAIL`. The check reads the shape of each line in any letter case:

- the word at the start of a line or of a table cell, after any symbols (a bullet, a heading, a quote, emphasis, a bracket, an arrow, an emoji), after a checked task mark `[x]`, after a list mark such as `1.`, `2)`, `1.1`, `a)` or `ii.`, and after a label such as `Severity:`, `Risk level:`, `Finding 2 -`, `Issue #3:` or `H1`;
- the word after a bare list number from 1 to 999, in two shapes only: the number before a dash (`1 - High`), or the number before the word and a colon (`1 High: x`, `#1 High: x`);
- the word alone in brackets anywhere in a line, or after `Severity:` anywhere in a line;
- the word last on a line, after a colon, a bar, or a dash that follows a space.

Prose that only uses one of the words stays a PASS, and so does a count such as `3 high-priority tests`, `0 Critical, 0 High` or `0 High: none`. A count from 1 up that is written like a finding is read as one: `2 Medium: none open` becomes a FAIL. The check is a net under the model's own first line, not a parser: text written to slip through it can. It can turn a PASS into a FAIL and never the other way.

## The verdict scan

The scan redacts a verdict that holds a known token shape or one of these exact values: the identity token, the tokens in the federation cache, the token request URL and credential, and the value of every environment variable whose name says credential, such as `DEPOT_TOKEN`, `DEPOT_CACHE_TOKEN` and `ACTIONS_RUNTIME_TOKEN`. Values shorter than 8 characters are not scanned for.

The scan is a net, not a wall. A value that is wrapped over lines, reversed or encoded again passes. The wall is in front of it: the model has no tool that reads outside the checkout, and the SDK child's environment holds none of those values. git and `main`'s two tools do not get them either. Their environment leaves out a fixed list of names, and every name the scan's own rule calls a credential, such as `DEPOT_CACHE_TOKEN` and `DEPOT_SNAPSHOT_TOKEN`.

## The ledger

The ledger is the verdict comments themselves. A review's cost is on the fifth line of its comment, and the next review adds those lines up. There is no other record.

- Only comments by `depot-code-access[bot]` through the Depot app count. A comment by anyone else adds nothing.
- Anyone who can delete or edit that bot's comments can lower the recorded spend. Whether a job of another workflow can do that with its own token is not measured. The workspace limit in the Console is the bound that does not depend on the ledger.
- The review job reads every issue comment since `ledger_since`, at most 32 MiB of them. That is about 140 days at the rate of November 2026. A longer list does not parse, and every review then ends `NO VERDICT (error: ledger)`. Nothing is read as zero spend.
- To shorten the list, move `ledger_since` forward. Older spend is then forgotten, so first lower `total_cap_usd` and each credit's `allowed_usd` by what was spent.

## Suites

The reviewer does not run the recorded Mongo suites. The planner, `scripts/ci/mongo-specs.mjs`, and the suite command, `npm run test:mongo`, are code from the pull request. Running either one in a dispatch run would run pull request code in a run whose tokens the federation rule accepts. Up to round 3 the prepare job ran the planner and installed the workspace for it. Round 4 removed those steps.

Without the planner the runner cannot know which specs a change affects. A fixed rule in `main`'s runner stands in for it. A pull request that changes one of these paths ends `NO VERDICT (suites not run)`, and the model never runs:

- anything under `apps/api/` or `packages/`;
- the root `package.json`, `package-lock.json` or `.npmrc`;
- `scripts/mongo-test-replset.mjs`.

Any other eligible pull request is reviewed without suite evidence, as a pull request with no affected spec was before. The rule is wider than the planner for the API tree, where it stops every change, also one that no spec covers. It is narrower in one place: a file outside those paths that an API spec reads by path. The pull request's own CI runs the affected Mongo specs in both cases.

So the reviewer still reviews no pull request that changes the API. That was already the effect for every pull request with an affected spec. Giving the reviewer suite evidence without running pull request code is a later change. One way is to read the conclusion of CI's own Mongo jobs for the exact head.

## Why the runner is one long file

The non-test runner is longer than about 400 lines because one process owns the verdict, the summary, the comment, the post file, and the token-directory cleanup. Splitting that process would leave an exit path that skips cleanup.
