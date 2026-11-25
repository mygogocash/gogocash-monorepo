# CI reviewer

This note is the operator guide for the CI reviewer, version 2. One manual run reviews one pull request at one head with a Claude model, and posts a verdict comment. The reviewer is not part of `CI gate`. It never labels, merges or changes automerge.

Version 2 changes one thing above all: no job runs in the context of a pull request, and no job checks one out. Every job runs `main`'s code. The pull request is data, read through the GitHub API by SHA, and the model is handed text and no tool.

Merging the workflow switches nothing on: the paid switch is off until it is set. One account in the table ships enabled, GOGOCASH, with its four federation ids, and every other account ships disabled. The Console setup is Fronk's.

## The workflow

The file is `.depot/workflows/ci-reviewer.yml`. Its only trigger is `workflow_dispatch`, with two inputs: `pr`, the number of the pull request, and `head`, the exact 40-character head the review must match. Start it from `main`. A run from any other branch does nothing: the first job does not start.

| Job | Grants | What it does |
|---|---|---|
| `gate` | the workflow level (`contents: read`) | Checks the two inputs whole, and reads the paid switch. It has no access to the pull request, no checkout and no token. |
| `review` | `contents: read`, `pull-requests: read`, `issues: read`, `id-token: write` | Checks out `main`, reads the comment list for the spend ledger, and starts `main`'s runner once. It writes nothing to GitHub. |
| `post` | `contents: read`, `pull-requests: write` | Checks out `main`, takes the review job's artifact, starts `main`'s re-check, and posts the one file the re-check wrote. When no comment was posted for a review that may have been paid for, its last step posts a fixed bare line instead. It has no `id-token`. |

No job holds both `id-token: write` and a write to the pull request. Model text reaches the job that can write only as an artifact, and that job reads the artifact again before it posts.

- **The checkouts.** Both take the commit of `main` the run started on. The checkout step has no `ref` input, and the review job starts only when the ref of the run is `refs/heads/main`. The workflow holds no `git` command.
- **Node** is pinned to 26.5.1 in both jobs that start `main`'s code.
- **Time.** The review job has 30 minutes. The runner's own limits add up to 20: 5 for the read, 3 for the install of the SDK and 12 for the model call on Opus. The runner also has one deadline of 24 minutes for the whole run, so a run that is still alive then writes its own line. The post job has 10 minutes.
- **One paid review at a time.** The review job is in the concurrency group `ci-reviewer-paid` with `cancel-in-progress: false`. A review that has started is never cancelled by a newer one. A review that is still waiting can be: GitHub keeps one waiting run for a group, and cancels an older waiting run when a newer one is queued. A review that was cancelled while it waited spent nothing, but the post job still posts the bare line `CI review NO VERDICT (review lost) at <head>` on its pull request, and the ledger counts it at 5.00 USD, the most one review can cost, on every account. Start it again. To spend none of the day on such a line, start one review at a time, and wait until its post job has ended before the next dispatch. This was not checked on Depot.
- **The post job is in no group.** A newly queued review must not cancel a post that is waiting, because the comment is the only record of the spend.
- **The token request.** Depot hands the token request credential to every step of the review job. So that job restores no cache and downloads nothing, and only the Review step acts on text from the pull request. Its last step removes the folder where the runner keeps its tokens.

## The paid switch

`CI_REVIEWER_PAID` must equal the exact word `on`. An unset switch is off, and so is `ON`, `true` or `on` with a space.

The gate job reads the switch, and the review job starts only when the gate read it as `on`. The review job is the only job with `id-token: write`, so with the switch off no job that runs has that grant. The post job starts only when the gate read the switch as `on`, so it does not start either. `main`'s runner gets the gate's answer again and checks it itself: a run that is not a dispatch from `main`, or is not paid, reads nothing from GitHub and asks for no token.

Turn paid off with `depot ci vars set CI_REVIEWER_PAID --repo mygogocash/gogocash-monorepo --value off`. Turn it on with `depot ci vars set CI_REVIEWER_PAID --repo mygogocash/gogocash-monorepo --value on`. Do not run those commands from this note. Do not print or run a Depot secret command.

## Keyless, and the Console setup sheet

The workflow names no secret and no API key. Do not add an API key, and do not tell anyone to add one. `main`'s runner trades a Depot OIDC token for a short-lived Claude token (workload identity federation). The four federation ids of an account are in the account table.

The federation rule matches the run by its claims. Version 2 keeps every one of them:

- the workflow file keeps its name and folder, and a run is a dispatch from `main`, so `event_name` is `workflow_dispatch` and `workflow_ref` is `mygogocash/gogocash-monorepo/ci-reviewer.yml@refs/heads/main`;
- the issuer, the audience, the subject prefix (it ends in `/ref/refs/heads/main/sandbox/*`), the repository, the organization, the 600 seconds and the `workspace:developer` scope are the ones of the setup sheet.

**The GOGOCASH Console setup sheet does not change.** Renaming or moving the workflow file would change `workflow_ref`, so do not rename or move it. A test fails if a second file named `ci-reviewer.yml` appears in a workflow folder.

The rule names the run, not the job. A token minted from any job of a paid dispatch on `main` would carry the same claims. Depot's documents say that a job gets the token request credential only with `id-token: write`. No test in this repository proves that for a job without the grant, so the workflow does not rest on it: no job of the run runs any code of a pull request.

## How a pull request is read

The reviewer does not check a pull request out, and it runs no code from one. `scripts/ci-reviewer/pr-data.mjs` reads the pull request through the GitHub API, with a read-only token. Only two things are asked by the number of the pull request: its head, and its own numbers. Everything that reaches the model is asked by commit SHA.

- **The pull request.** Its head must equal the head the run was started for, and it must be open. Its numbers are read here: the changed files, and the added and removed lines.
- **The comparison of the two commits:** the first page of `compare/{base.sha}...{head}`, with both commits named by SHA. It gives two things.
  - The commit the diff starts from, which is the merge base. The `base.sha` of a pull request is not that commit once the base branch has moved.
  - The file list of that diff, with its patches.
- **No file list is asked by pull request number.** That list is the diff against whatever base branch the pull request has at that moment. A base that is switched while the list is read gives another diff, with the same paths, the same head blobs and numbers that can be made to add up.
- **The pull request again.** Its head, its state, its base (the commit and the branch) and its numbers must be the ones that were read first. The list must add up to those numbers.
- **The trees** of the merge base and of the head. They are walked from the commit the comparison itself names, so the list and the trees share one base. A folder is read only when it differs. Every path that differs must be in the file list, and every listed file must be the blob that the tree holds. A changed file that the list leaves out is found here.
- **Blobs,** only for a file whose patch cannot be used. The bytes are checked against the blob's own SHA.

Every request is a `GET`, and only an answer with status 200 is read. A redirect is refused, because it could carry the token to another address.

## The text the model is handed

For each file, the text is the API's own patch when it is present and consistent. Consistent means: whole hunks, the line counts the API gives for the file, and no sign of bytes that are not text. The API reads no attributes file, so a `-diff` attribute in a pull request hides nothing there.

Any other file is rebuilt from its two blobs with `git diff --no-index --text`:

- The two contents are written under their blob SHAs, in a new temp folder outside any repository. No path of the pull request reaches the disk.
- The environment of git is built from nothing. It holds `PATH`, `HOME` set to the temp folder, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_ATTR_NOSYSTEM=1` and `LC_ALL=C`. No `GIT_*` variable, token or `XDG_CONFIG_HOME` of the job reaches it.
- No attributes file of the pull request, of a user or of the system is in effect. `--text` gives a text diff even if one were.
- A file with the same blob on both sides needs no blob: a rename or a mode change with no line changed.

A renamed file keeps both names. The list of paths that a classifier sees holds the new name and the old one, so a rename out of a locked path counts as touching that path.

The model is never handed a part of a diff. A file or a pull request over a cap ends the read.

## The count check

The added and removed lines of the text must equal the API's numbers, for each file and for the pull request. `checkCounts` reads the text itself, as it is handed over. The lines above the hunks of each file must be the header lines that `pr-data.mjs` writes. A text that was cut, or that holds a line of no file, fails the check.

## The caps

| Cap | Number |
|---|---|
| Changed files | 100 |
| One fetched blob | 5 MB |
| Diff text of one file | 200 KB |
| Diff text in all | 400 KB |
| Tree reads for one pull request | 400 |
| Title | 1 KB |
| Description | 256 KB |
| The whole user message, for a review on Opus | 380 KB |
| The whole user message, for a review on Sonnet | 156 KB |
| The brief (the system prompt) | 8 KB |

A KB is 1,024 bytes and a MB is 1,024 KB. The diff text is the hunks: the API's patch, or the one rebuilt from blobs. The header lines above them are not counted in the two diff caps. They are counted in the cap of the whole message, which holds the title, the description, the diff with its header lines, and the marker lines.

The cap on the whole message is smaller than the caps of its parts added up (1 KB, 256 KB and 400 KB). So it decides for a pull request that is large in more than one of them. It is a number of the model, because the cost of a review is computed from it: see "What a review can cost". The largest message of the 18 eligible pull requests of 23 November 2026 is 324 KB.

## Why a read ends in NO VERDICT

Each line is fixed text. No text from a pull request is ever in one.

| Line | When |
|---|---|
| `NO VERDICT (bad input)` | The repository, the number, the head or the token is missing or malformed. No request is made. |
| `NO VERDICT (head mismatch)` | The head of the pull request is not the head the run was started for. |
| `NO VERDICT (pull request not open)` | The pull request is closed or merged. |
| `NO VERDICT (error: github)` | A request failed, timed out, was redirected or was answered with something that cannot be read. |
| `NO VERDICT (error: github rate limit)` | The API refused a request because of a rate limit. |
| `NO VERDICT (incomplete: file cap)` | More than 100 changed files. |
| `NO VERDICT (incomplete: file list)` | The comparison lists more or fewer files than `changed_files` of the pull request says. |
| `NO VERDICT (inconsistent: totals)` | The counts of the listed files do not add up to the counts of the pull request. Or the base or a number of the pull request changed while it was read. |
| `NO VERDICT (inconsistent: file list)` | The file list and the two trees disagree: a changed path is not listed, a listed file does not differ, or a blob or a status is not what the trees show. |
| `NO VERDICT (incomplete: link or submodule)` | A changed entry is a symlink (mode 120000) or a submodule (mode 160000), on either side. |
| `NO VERDICT (incomplete: file mode)` | A changed entry has a mode other than 100644 or 100755. |
| `NO VERDICT (incomplete: file status)` | A listed file has a status other than added, removed, modified or renamed. |
| `NO VERDICT (incomplete: path)` | A changed path holds a control character, a backslash or a dot segment. |
| `NO VERDICT (incomplete: tree reads)` | The trees differ in more folders than 400 reads cover. |
| `NO VERDICT (incomplete: blob size)` | A blob that must be fetched is over 5 MB. |
| `NO VERDICT (incomplete: binary)` | A blob that must be fetched holds a NUL byte, or bytes that are not UTF-8. |
| `NO VERDICT (inconsistent: blob)` | The bytes of a blob are not the bytes its SHA names. |
| `NO VERDICT (incomplete: file diff size)` | The diff text of one file is over 200 KB. |
| `NO VERDICT (incomplete: diff size)` | The diff text is over 400 KB in all. |
| `NO VERDICT (incomplete: counts)` | The count check failed. |
| `NO VERDICT (error: sandbox)` | The temp folder is inside a repository. No git command is started. |
| `NO VERDICT (error: diff)` | git failed, wrote to stderr, or did not print a diff. Exit code 1 with no diff is an error: git also exits 1 when a file is missing. |
| `NO VERDICT (error: pr data)` | Any other failure while the pull request was read. |

A pull request that ends in an `incomplete` line is left to a seat review.

## The runner

`scripts/ci-reviewer/runner.mjs` is `main`'s code, started from `main`'s checkout by the Review step, with no argument. It runs once for one pull request at one head. It checks nothing out, and it starts one process only: `npm`, for the pinned SDK. Everything below happens in this order, and every stop before the model call writes one `NO VERDICT` line and spends nothing.

1. **The job's own switches.** The event must be `workflow_dispatch` and the ref `refs/heads/main`. `CI_REVIEWER_PAID` must be the exact word `on`. The token request must be present. The ledger file must be readable. A run that fails one of these reads nothing from GitHub.
2. **The read**, as described above. A read that is not ok ends the run with its own line.
3. **The base branch.** Only a pull request into `main` is reviewed. The diff of a pull request into another branch is not what would land on `main`.
4. **An empty diff.** A pull request with no changed file is not reviewed. A rename or a mode change with no line changed is a change, and is reviewed.
5. **Eligibility, from data.** `main`'s `scripts/risk-tier.mjs` is asked about the paths of the file list, as a list and never as command arguments, so a file named `--repo` is a path like any other. Both names of a renamed file are in the list. A high tier, a founder lock, more than 100 paths (a renamed file is two) and a protected path each end the run. The protected paths are `.depot/`, `.github/`, `.claude/`, `scripts/ci/`, `scripts/ci-reviewer/`, `scripts/agent-hooks/`, `scripts/risk-tier.*` and `scripts/check-hidden-code.mjs`.
6. **Recorded suites.** A recording or a recorded-suite spec among the paths ends the run. See the next section.
7. **The title and the description.** Each is scanned by `main`'s hidden-code scanner as prose, for a run of invisible characters and for bidirectional controls. A title over 1 KB or a description over 256 KB is not cut: the run ends. Those caps are GitHub's own limits of 256 and 65,536 characters, at four bytes a character, so a text GitHub accepts is never over them. So does a text with a NUL character or half of a surrogate pair, and a text with a token shape. A whole message over the cap of its model ends the run too: 380 KB on Opus and 156 KB on Sonnet. The model follows from the paths, before the message is built. A message that is over the cap of Sonnet is not moved to the dearer model.
8. **A token shape in the diff** ends the run, as in version 1.
9. **The hidden-code scan.** The head content of every changed file is fetched by its blob SHA and handed to `main`'s `scripts/check-hidden-code.mjs` as data. A renamed file is scanned under its new name and under its old one, because the scanner's rules depend on the name. Content with a NUL byte or with bytes that are not UTF-8 ends the run, also when the API gave a patch for the file.
10. **The account**, from `main`'s `accounts.json` and the ledger. The day must still have room for the most this review can cost.
11. **The count check**, on the diff as it stands in the user message.

Steps 2 to 9 share one time limit of 5 minutes. When it is reached, every request in flight is stopped. The install of the SDK has 3 minutes. The model call has 12 minutes on Opus and 8 on Sonnet. One deadline of 24 minutes covers the whole run.

Commit messages are not read. Comments are read for the spend ledger only, from a file the job's ledger step writes, and no word of a comment reaches the model.

## Recorded suites go to a seat

The reviewer has no tool. It cannot replay a recording against a real database, and it cannot run a mutant. A pass on a change to a recorded suite would be a pass it cannot prove, and that is not a binding review. So a pull request whose diff holds one of these paths ends in `NO VERDICT (needs replay and mutants: seat review)`, before any spend:

- **a recording:** any file under `apps/api/src/test-support/recorded/`;
- **a recorded-suite spec:** a file named `<name>.recorded.<store>.spec.ts`, such as `involve-small-p3.recorded.mongo.spec.ts` or `app-chrome.recorded.postgres.spec.ts`.

A path counts when the file is added, changed or removed, and a renamed file counts under both of its names. A rename out of the recordings folder touches that folder.

Still eligible: a pull request that only moves calls behind the data-access layer, adds a port with its contract tests, regenerates an inventory or edits code, with no recording and no recorded spec in its diff. The readers of the recordings (`recorded-response.ts` and the files beside it) are code, not recordings.

The two rules are fixed in `scripts/ci-reviewer/eligibility.mjs`, which is `main`'s code and founder-locked. Nothing in a pull request can change them. The folder is the one `main`'s planner reads (`RECORDED_ROOT` in `scripts/ci/mongo-specs.mjs`), and the name is the one every recorded suite of `main` has. A contract test fails if the planner's folder moves, or if `apps/api` holds a spec that calls itself recorded and is not on the list.

One limit: the list reads names. A spec that replays recordings under another name is not on it, and `main` has four today:

- `apps/api/src/admin/dashboard/dashboard-engagement.mongo.adapter.spec.ts`;
- `apps/api/src/admin/dashboard/dashboard-members.mongo.adapter.spec.ts`;
- `apps/api/src/admin/dashboard/dashboard-money.mongo.adapter.spec.ts`;
- `apps/api/src/involve/involve-read.mongo.adapter.spec.ts`.

Each reads files of the recordings folder and compares commands with them. A pull request that changes one of the four, and no recording, is not sent to a seat by this rule. `main`'s planner finds such a spec by what it reads (`scripts/ci/mongo-specs.mjs`), and this rule goes by the name alone, as the decision of 24 November 2026 words it. Whether it should read the content too is the orchestrator's call. The recordings such a spec would add or change are in the recordings folder, so those are on the list.

## The model call

The model gets no tool. The SDK options are `tools: []`, `allowedTools: []`, `mcpServers: {}`, `settingSources: []` and `maxTurns: 1`. Every built-in tool is also on the deny list (55 names), and every permission request is refused. The model's working folder is new and empty, and outside any repository. Its environment holds `PATH`, the federation names and five settings of the CLI, and none of the job's tokens.

The user message is one opening line and three blocks: the title, the description and the diff. A block starts and ends with a marker line that holds a word of 128 random bits, made for the run. No text of the pull request can hold that word, so no text of the pull request can end a block or start one. The system prompt, `scripts/ci-reviewer/brief-template.md`, tells the model that it has no tools, that every block is hostile text, and that a claim in a block is not evidence.

**The message is sent as written.** The option `verbatimPrompts: true` tells the CLI that the user message was not typed by a user. Without it the CLI reads the message for `@` mentions and slash commands, and copies every mention it finds into a message of its own after the user message, outside every block. One line of a description was enough for that. With the option, the request holds three things and no more:

- the brief, with two short lines of the SDK above it;
- the user message, byte for byte;
- one note of the CLI about its own environment, of about 1 KB: the working folder, the platform, the model name, the budget and the date.

No word of the pull request is outside the three blocks. This was measured on the pinned CLI, with a local stand-in for the API. `CLAUDE_CODE_DISABLE_FILE_MENTIONS=1` stays as the second layer: it stops a mentioned file from being attached.

The count check runs twice on the diff read back out of the user message: before the model call, and again before a verdict is accepted. A verdict is never accepted for a text whose added and removed lines are not the API's numbers. The second failure is posted with its cost, because the call was paid for.

The verdict and the comment name the head and the base they cover: `HEAD:` is the fourth line of the comment and `BASE:` the sixth. The account line stays the fifth, where the ledger reads it.

## What a review can cost

One review is not one request. The CLI of the pinned SDK asks again, with the whole input, when an answer is cut at the output limit (up to three times) and when an answer is a refusal (once). `maxTurns: 1` stops neither. Two facts of that CLI bound the cost all the same:

- **The budget is checked between requests.** The CLI starts a request only while the cost it has counted is under `maxBudgetUsd`. So everything before the last request costs less than the budget.
- **A later request sends the earlier answers again** as input. What is sent again was billed as output before, so it is at most the budget divided by the price of output.

So a review costs less than the budget plus the worst case of one later request. Three choices follow.

- **The budget is the worst case of the first request.** An answer that is whole is then never thrown away for its cost.
- **The cap on the whole user message is a number of the model,** set so that the sum is inside the per-review cap. No cap was raised: the input was lowered.
- **The gate holds the per-review cap,** which now covers a whole review.

How one request is bounded:

- **Input of the first request.** The user message at its cap and the brief at 8 KB. A token is at least one byte of text, so that many bytes are at most that many tokens. 4,096 tokens more are for what the CLI itself adds.
- **Input of a later request.** The same, plus the earlier answers, plus 4,096 tokens for the lines the CLI adds each time it asks again.
- **Output.** One request writes at most 32,000 tokens, thinking included. The SDK has no option for this. The runner sets `CLAUDE_CODE_MAX_OUTPUT_TOKENS`, the limit the CLI keeps for one request.
- **No prompt cache.** The runner sets `DISABLE_PROMPT_CACHING=1`. A cache write costs 1.25 times the input price.

| | `claude-opus-5-5` | `claude-sonnet-5-5` |
|---|---|---|
| Price for a million tokens, in and out | 4.00 and 20.00 USD | 2.00 and 10.00 USD |
| The whole user message, at most | 380 KB | 156 KB |
| The first request: tokens in and out, at most | 401,408 and 32,000 | 172,032 and 32,000 |
| The first request, worst case. This is the budget | 2.25 USD | 0.67 USD |
| A later request: tokens in and out, at most | 518,004 and 32,000 | 243,128 and 32,000 |
| A later request, worst case | 2.72 USD | 0.81 USD |
| **A whole review, worst case** | **4.97 USD** | **1.48 USD** |
| The per-review cap, which is what is held | 5.00 USD | 1.50 USD |

The prices are Anthropic's list prices, read on 24 November 2026. Neither model has a higher price for a long prompt. A workspace pinned to US-only inference pays 1.1 times these prices.

**A request that broke off.** One thing is outside that sum, because the CLI does not count it. When a request ends with no answer of the API (a dropped connection), the CLI sends it again, and the cost it reports leaves the first one out. The API may have billed it.

- The CLI says so with an `api_retry` message. One with no HTTP status is a request that broke off. The runner bills each at the worst case of one later request: 2.72 USD on Opus and 0.81 USD on Sonnet.
- The CLI says nothing about the last request of a run that failed. When such a run lost a request before, the last one may have been lost too, so one more request is billed. That can count one request too many, and never one too few.
- A failure with an HTTP status (429, 500, 529) was refused by the API. It is not billed.
- The CLI may send a failed request again twice: the runner sets `CLAUDE_CODE_MAX_RETRIES=2`, and the CLI's own default is 10. So at most three requests can be lost in one review: 8.16 USD on Opus and 2.43 USD on Sonnet, in the very worst case.
- This is billed in the ledger after the fact. It is not part of what is held before a review starts.

**The gate.** Before a review starts, the day must still have room for it. The runner holds the per-review cap: 5.00 USD for a review on Opus and 1.50 USD for one on Sonnet. On top of that, 5.00 USD is held back for the review before this one, whose comment may not be posted yet. A day whose remaining cap is under that sum does not start a review: the run ends in `NO VERDICT (budget)`.

To change a bound, change the constant in `scripts/ci-reviewer/sdk-options.mjs` (the two message caps, the output limit, the retry limit and the prices) or in `scripts/ci-reviewer/prompt.mjs` (the cap of the brief), and the numbers in the tests that pin them. A test fails when the worst case of a review is over the cap of its model.

These numbers are computed. No call was made to the model while this was built. What they rest on was measured on the pinned CLI 2.1.325, against a local stand-in for the API on 127.0.0.1, inside a sandbox that allows loopback only:

- a cut answer is asked for again, with the earlier answer as input, and a budget that is spent stops the next request;
- a refusal is asked for again once;
- a request that broke off is sent again and is not in the reported cost, and `CLAUDE_CODE_MAX_RETRIES` bounds how often;
- the request carries `max_tokens: 32000`, no cache mark and no tool.

The first paid run should be checked against the usage page of the Console: the number of requests, a cost under the worst case, and no system message in the request that names an `@` token.

## The post job's re-check

`scripts/ci-reviewer/post-check.mjs` runs in the job that can write to the pull request. It trusts nothing in the artifact of the review job:

- **Plain files.** `post.txt`, `verdict.txt` and `comment.txt` must be plain files of UTF-8 text under their size caps. A link is not followed.
- **The parser.** The verdict line must be one of the lines the runner posts after a model call. The head line must be the head the run was started for. The base line must be a commit SHA. The account line must be the line `main`'s own formatter writes for a label and a credit of `main`'s account table, a review model and a cost. `main`'s parser reads the verdict and the findings again: a `PASS` must still be a `PASS` under its net.
- **The comment.** The job builds the comment itself, with `main`'s formatter, from the verdict file. The comment file in the artifact must be that text, byte for byte. What is posted is the text the job built.
- **The secret scan,** with the values the post job itself holds, its write token among them.
- **The size cap** of 65,536 characters.
- **The stale-head rule.** The job reads the pull request once more. The verdict is posted only when the head is still the reviewed head.

What the job posts, in each case:

| Case | What is posted | The job |
|---|---|---|
| Every check passed, and the head is still the reviewed head | The verdict comment, as `main` built it | green |
| The head moved | One `NO VERDICT (stale head)` line for the reviewed head, with the cost. No verdict and no finding | green |
| The head could not be read | One `NO VERDICT (head not confirmed)` line, with the cost | green |
| A check failed | One `NO VERDICT (post check)` line, with the cost. No verdict, no finding and no other text of the artifact | red |
| A check failed, and the cost cannot be read | The bare `NO VERDICT (post check)` line, with no account line | red |
| The review job found a secret shape in its own verdict | One `NO VERDICT (redacted)` line, with the cost the review job kept. No verdict, no finding and no other text of the artifact | red |
| The same, and the cost cannot be read, or the runner left no decision after the model call had started | The fixed `NO VERDICT (redacted)` line, with no account line | red |
| The run does not stand for a paid review, or has no pull request or head to post for | Nothing | red |

The module only reads. It writes the text to post to `comment.txt` in `CI_REVIEWER_POST_OUT`, a folder of the post job's own, and the job's step posts that file and no other. The step removes any file of that name first, so a file that was left there, or the artifact's own comment, is never what is posted.

## The spend ledger

The ledger is the verdict comments themselves. A review's cost is on the fifth line of its comment, and the next review adds those lines up. There is no other record.

- **A paid review gets an entry on every way out that its job lives through.** The runner writes a mark, `call-started`, before it asks the model, and it does not ask without the mark. From then on:
  - the runner's own decision carries the cost, and removes the mark;
  - once the call has ended and its cost is known, and before the answer is read, the runner writes a paid line with that cost, `NO VERDICT (error: runner)`, and then writes its decision over it. A run that throws while it reads the answer, or whose process ends there while its step lives on, leaves that line, and the step hands it on. A decision that is redacted replaces it with its cost alone: see the redacted record below. A job that is stopped or cancelled while the runner is busy hands on no word: see the last item of this list;
  - an error nothing else caught, and the deadline of the whole run, write a paid line: at the cost once it is known, and before that at the most one review can cost, with each request that had broken off by then and, after one had, one more;
  - a cleanup that fails does not take the decision with it;
  - when the process is gone and left no decision, the Review step finds the mark, removes the files and hands on `redacted`: the post job posts the bare redacted line;
  - when no comment was posted for a review that may have been paid for, the post job's last step posts the bare line `CI review NO VERDICT (review lost) at <head>`, which the ledger counts at 5.00 USD. That is the case when the review job hands on no word at all (the run was cancelled, the job reached its time limit, or its machine was lost), and when it hands on `post` or `redacted` but the run is cancelled, or a step of the post job fails, before the post step has posted: setup-node, the checkout, the download, or a re-check that wrote no file. The post job starts after a cancel too. The post step leaves the mark `RUNNER_TEMP/ci-reviewer-posted` after each comment it posted, naming the run and its attempt, and the last step posts nothing when that mark is there. A mark another job left on the machine does not count. That step runs whenever the job runs, for any word but `skip`, and needs no checkout and no node. A run cancelled while it waited, and a review job that failed before its Review step, get the bare line `CI review NO VERDICT (review lost) at <head>` too, counted at 5.00 USD: nothing was spent, so that over-counts. A cancel, or a mark that cannot be written, in the moment between a posted comment and its mark can leave two lines, and the second line adds 5.00 USD. A bare line counts 5.00 USD whatever the runner knew, so the requests the runner bills as lost, up to 2.72 USD each on Opus and 0.81 USD on Sonnet, are not counted: each request it knew was lost, and one more after them when the call failed or the runner ended the review before it had read the call's result;
  - a comment that cannot be posted is tried three times, 10 and 20 seconds apart. Then the bare line `CI review NO VERDICT (comment failed) at <head>` is posted instead, which counts at the maximum, and the post job is red. When that line cannot be posted either, the last step tries its own bare line three more times.
- **The post job writes an entry whether or not it posts a verdict:** for a head that moved, for a head it could not read, for a failed check, and for a redacted review. The review job writes the cost into its artifact, alone in `summary.txt`: one line with the account, the credit, the model, the cost and the verdict line.
- **A redacted review keeps its cost.** A redaction removes the verdict and the comment, and keeps `summary.txt` with the runner's bill and the verdict line `NO VERDICT (redacted)`. That line holds words of `main`'s table, a number and that fixed line, and no text of the model. The post job takes the artifact of a redacted review too, reads that record and nothing else of it, and posts `NO VERDICT (redacted)` with the cost: the requests that broke off are in it. The record is not kept when it would hold a value the scan looks for.
- **A cost that cannot be read is the maximum.** When `summary.txt` is missing, or its line is not one `main` could have written for an account of `main`'s table, the cost is not read as a number. The entry is then a line with no account line, and the ledger counts it at 5.00 USD, the most one review can cost, on every account. The bare redacted line, of a redacted review with no record that can be read or of a runner that left no decision, is counted the same way. Such a line counts toward the totals whenever it was written, and toward a day only on its own day, like any other line. That over-counts, except that a bare line counts 5.00 USD whatever the runner knew, so the requests the runner bills as lost, up to 2.72 USD each on Opus and 0.81 USD on Sonnet, are not counted: each request it knew was lost, and one more after them when the call failed or the runner ended the review before it had read the call's result. See "What a review can cost" and "What a review is billed". A review on Opus whose call lost one request and then ended with no result is billed 10.44 USD: 5.00 USD, the per-review cap, and 2.72 USD each for the lost request and the one more. A bare line in its place counts 5.00 USD on every account, so 5.44 USD of that bill is counted on none.
- **Only the bot's comments count.** Only comments by `depot-code-access[bot]` through the Depot app count. A comment by anyone else adds nothing.
- **Who can lower it.** Anyone who can delete or edit that bot's comments can lower the recorded spend. Whether a job of another workflow can do that with its own token is not measured. The workspace limit in the Console is the bound that does not depend on the ledger.
- **The read.** The review job reads every issue comment since `ledger_since`, at most 32 MiB of them. That is about 140 days at the rate of November 2026. A longer list does not parse, and every review then ends `NO VERDICT (error: ledger)`. Nothing is read as zero spend. To shorten the list, move `ledger_since` forward. Older spend is then forgotten, so first lower `total_cap_usd` and each credit's `allowed_usd` by what was spent.

A bare line can leave part of the runner's bill out, as the items above say. Two more gaps leave a review with no line at all. Each hides one review at most, and the next review still holds 5.00 USD back for the one before it.

- **GitHub refuses every comment.** After three tries of the comment, one of the post step's bare line and three of the last step's, nothing can be recorded. The post job is red.
- **The post job, or its last step, does not run.** The bare line needs the post job to start after a cancel, and its last step to run after a cancel, after a failed step and at the job's own time limit. GitHub's documents say that an `always()` condition holds even after a cancel; whether Depot starts the job and runs that step then is not measured, nor what Depot does at a job's time limit. The run list shows every cancel, and the usage page of the Console shows what it cost.

### What a review is billed

The posted cost is the cost the CLI reports, in whole cents. A part of a cent is billed as a cent. The pinned SDK yields an error result and then throws. The runner keeps the result it read before the throw, because that result holds the cost and the reason.

- A budget stop prints `NO VERDICT (budget)`. The true cost is recorded.
- A turn stop prints `NO VERDICT (cap)`.
- An API error prints `NO VERDICT (error: api)`.
- Any other error result prints `NO VERDICT (error: <subtype>)`.
- A stream that throws after a success result prints `NO VERDICT (error: <kind>)`. No verdict is read from a run that did not end cleanly.
- An error nothing else caught prints `NO VERDICT (error: runner)`, and a run that reached its deadline prints `NO VERDICT (error: deadline)`. After the model call has started, both are billed the cost once it is known. Before then they are billed the most one review can cost, with each request that had broken off by then and, after one had, one more.

Each request that broke off with no answer adds the worst case of one request: see "What a review can cost".

When no cost is readable, the review is billed what is held for it, 5.00 USD on Opus and 1.50 USD on Sonnet, with each request that broke off and, when the call failed after one did, one more. That is the case when the call threw or ended before any result, or the result held no number.

## Why a run ends in NO VERDICT before the model call

These lines come from the runner. The lines of the read are in the table above.

| Line | When |
|---|---|
| `NO VERDICT (not a dispatch from main)` | The event is not `workflow_dispatch`, or the ref is not `refs/heads/main`. |
| `NO VERDICT (paused)` | `CI_REVIEWER_PAID` is not the word `on`. |
| `NO VERDICT (no credentials)` | The token request of the job is missing, or no identity token was written. |
| `NO VERDICT (error: ledger)` | The ledger file is missing or cannot be read. It is never read as zero spend. |
| `NO VERDICT (error: time limit)` | The read and the scan did not end within 5 minutes. |
| `NO VERDICT (base branch)` | The pull request is not into `main`. |
| `NO VERDICT (empty diff)` | The pull request has no changed file. |
| `NO VERDICT (eligibility unknown)` | `main`'s classifier or scanner could not be loaded, or gave an answer that cannot be read. |
| `NO VERDICT (tier)` | A changed path is high tier. |
| `NO VERDICT (founder locked)` or `NO VERDICT (founder-lock)` | A changed path is founder-locked, by the classifier or by `main`'s automerge gate. |
| `NO VERDICT (incomplete: file cap)` | More than 100 paths, when both names of each renamed file are counted. |
| `NO VERDICT (protected path)` | A changed path is one of the protected paths. |
| `NO VERDICT (needs replay and mutants: seat review)` | A changed path is a recording or a recorded-suite spec. |
| `NO VERDICT (hidden text in description)` | The title or the description holds a run of invisible characters or a bidirectional control. |
| `NO VERDICT (incomplete: description)` | The title or the description holds a NUL character or half of a surrogate pair. |
| `NO VERDICT (incomplete: description size)` | The title is over 1 KB or the description is over 256 KB. |
| `NO VERDICT (incomplete: message size)` | The whole user message is over the cap of its model: 380 KB on Opus, 156 KB on Sonnet. |
| `NO VERDICT (secret shape in diff)` or `NO VERDICT (secret shape in description)` | The text holds a token shape. |
| `NO VERDICT (hidden code)` | `main`'s scanner reports a finding in the head content of a changed file. |
| `NO VERDICT (incomplete: binary)` | The head content of a changed file holds a NUL byte, or bytes that are not UTF-8. |
| `NO VERDICT (no account)`, `NO VERDICT (budget)` or `NO VERDICT (credit expired)` | No account can pay for the review. `budget` also means that the day has less room left than one review can cost. |
| `NO VERDICT (error: brief)` | The brief could not be read or filled, or is over 8 KB. |
| `NO VERDICT (no access)` or `NO VERDICT (error: oidc)` | The identity token could not be minted. |
| `NO VERDICT (error: sdk)` | The SDK could not be installed, the install folder holds more than the pinned packages, or a package is not the pinned content. |
| `NO VERDICT (error: sandbox)` | The temp folder is inside a repository. |
| `NO VERDICT (error: runner)` | An error nothing else caught, or the mark of the call could not be written. Before the model call nothing was spent. |
| `NO VERDICT (error: deadline)` | The whole run did not end within 24 minutes. Before the model call nothing was spent. |
| `NO VERDICT (error: review)` | Written by the Review step itself: the runner ended with an error, before the model call, and with no line of its own. Nothing is posted. |

## Lines posted after a model call

A model call is paid for, so its line is always posted with its cost: `VERDICT: PASS`, `VERDICT: FAIL`, `NO VERDICT (format)`, `NO VERDICT (model)`, `NO VERDICT (budget)`, `NO VERDICT (cap)`, `NO VERDICT (incomplete: counts)` and `NO VERDICT (error: <word>)`. The post job can replace it with `NO VERDICT (stale head)`, `NO VERDICT (head not confirmed)` or `NO VERDICT (post check)`. A verdict that holds a secret shape, or one of the run's own credentials, is posted as `CI review NO VERDICT (redacted)`, with the cost the runner knew on its account line and no other text. The same line, bare, stands for a review whose runner left no decision after its model call had started: the cost is not known, so the line has no account line and counts at the maximum. Two more bare lines count the same way: `CI review NO VERDICT (review lost)` for a review that may have been paid for and got no other line, and `CI review NO VERDICT (comment failed)` for a comment that could not be posted.

## The posted comment

The first six lines of a comment are the runner's own: the title, a blank line, the verdict, the head, the account line and the base. The ledger reads the fifth line. The model's findings follow inside one fenced code block, so GitHub shows them as plain text. No image is fetched, no mention notifies anyone, and no HTML renders. The fence is one backtick longer than the longest run of backticks in the findings, so the findings cannot close it. A run of more than 64 backticks is cut to 64 before the fence is sized, so backticks cannot push the findings out of the comment. The verdict file in the artifact keeps the findings as the model wrote them.

The brief asks the model to start each finding line with its severity word and a colon. A `VERDICT: PASS` whose findings name a Critical, High or Medium finding becomes `VERDICT: FAIL`. The check reads the shape of each line in any letter case:

- the word at the start of a line or of a table cell, after any symbols (a bullet, a heading, a quote, emphasis, a bracket, an arrow, an emoji), after a checked task mark `[x]`, after a list mark such as `1.`, `2)`, `1.1`, `a)` or `ii.`, and after a label such as `Severity:`, `Risk level:`, `Finding 2 -`, `Issue #3:` or `H1`;
- the word after a bare list number from 1 to 999, in two shapes only: the number before a dash (`1 - High`), or the number before the word and a colon (`1 High: x`, `#1 High: x`);
- the word alone in brackets anywhere in a line, or after `Severity:` anywhere in a line;
- the word last on a line, after a colon, a bar, or a dash that follows a space.

Prose that only uses one of the words stays a PASS, and so does a count such as `3 high-priority tests`, `0 Critical, 0 High` or `0 High: none`. A count from 1 up that is written like a finding is read as one: `2 Medium: none open` becomes a FAIL. The check is a net under the model's own first line, not a parser: text written to slip through it can. It can turn a PASS into a FAIL and never the other way.

An answer with a line over 2,000 characters is not read at all: the time of an expression can grow faster than the length of the line it reads. The review ends `NO VERDICT (format)`, with its cost, so the brief asks the model to keep every line under 1,500 characters. The post job refuses such a line by the same rule: its check fails, and the entry it posts carries the cost.

## The verdict scan

The scan redacts a verdict that holds a known token shape or one of these exact values: the identity token, the tokens in the federation cache, the token request URL and credential, and the value of every environment variable whose name says credential, such as `CI_REVIEWER_GITHUB_TOKEN`, `DEPOT_TOKEN`, `DEPOT_CACHE_TOKEN` and `ACTIONS_RUNTIME_TOKEN`. Values shorter than 8 characters are not scanned for.

The scan is a net, not a wall. A value that is wrapped over lines, reversed or encoded again passes. The wall is in front of it: the model has no tool at all, and the environment of the SDK holds none of those values. git does not get them either: its environment is built from nothing.

## The account table

`scripts/ci-reviewer/accounts.json` holds the accounts, their credits and their caps. The runner reads the copy of the checkout, which is `main`'s.

- **GOGOCASH ships enabled,** with the four federation ids of Fronk's Console setup of 25 November 2026. **Every other row ships disabled,** and its four federation ids ship empty. An empty federation id is unmapped, and unmapped wins over disabled.
- **To enable an account,** Fronk fills its four ids and sets `enabled` to true. Do not invent those ids. That change must also edit the two tests that pin the table as shipped: `the shipped account table enables GOGOCASH alone` in `scripts/ci-reviewer/runner.test.mjs`, and `CI reviewer v2: the shipped table enables GOGOCASH alone` in `scripts/ci-workflows.test.mjs`. Both files are founder-locked, so switching an account on is always a change the founder sees.
- **Edits that need no test change:** one-line edits for credits, caps, priority and dates take effect at the next paid run after the merge. A typo only skips that account. One limit: the two tests above read the table at 12:00 UTC on 24 November 2026, and fail when GOGOCASH could not pay for one review on Opus then. That needs a credit still in date, and at least 10.00 USD in every cap and in that credit's allowance: 5.00 USD for the review and 5.00 USD held back.
- **The credits.** BH1 and BH2 use `use_until` `2026-12-02T17:00:00Z`. GOGOCASH uses `use_until` `2026-12-12T17:00:00Z`, which is 13 December 2026 00:00 ICT. A credit whose `use_until` equals the current time is expired. The cursor row stays not wired.
- **Before any paid review,** Fronk checks the GoGoCash Console. The Billing page shows no draw order and cannot pin a credit, so either the December 2026 Startups credit or the Team credit may pay: Fronk said on 25 Nov 2026 that the April credit had expired and that Claude grants the Team credit monthly ('so no worry'). After the first paid review, the orchestrator checks the Billing page to see which credit moved. The service account belongs to the workspace `ci-review`. The monthly spend limit stays below the Startups balance.

## Federation

The credential module returns `env` and `cleanup`. `env` holds the five federation names, `HOME`, and `CLAUDE_CODE_FEDERATION_CACHE_DIR`. The token file is refreshed every 60 seconds. `cleanup` deletes that directory and runs on every exit path. It waits at most 5 seconds for a refresh in flight. The request-token names stay inside the credential module.

A paid review whose token request is missing prints `NO VERDICT (no credentials)`. An HTTP 401 from the token exchange prints `NO VERDICT (no access)`. The response body is never printed. Any other token-exchange failure prints `NO VERDICT (error: oidc)` and the error message is not printed. A token request that gets no answer in 10 seconds is such a failure.

An identity token can be exchanged once. The CLI stores each Claude token it gets in the cache folder. The credential module checks that folder every second. When a file there is new or changed, the token in the file is spent, and the module mints the next one at once. It does not start such a mint sooner than 5 seconds after the mint before it. One such mint runs at a time. This matters after a 401 from the API: the CLI then exchanges again at once, and it finds a token it can still exchange.

Two limits remain. The next token is in the file about 1 to 6 seconds after an exchange, and a second exchange before that still reads the spent token and fails. The check also depends on the pinned CLI writing its cache file, which was seen on macOS and read in the Linux binary, not run on a Depot runner. In both cases the review ends with an error line at its true cost, and a new dispatch starts clean.

## The SDK install

The review job installs `@anthropic-ai/claude-agent-sdk@0.3.325` in a temp folder outside the checkout, with `--ignore-scripts`, `--omit=peer` and `--legacy-peer-deps`. The SDK names three peers by open range and loads none of them. Without those two flags npm adds about 100 packages, and a range can resolve to a package published the same day. With them the folder holds two packages: the SDK and the one platform package for the runner. Both are pinned to `0.3.325`, published on 13 November 2026.

The runner then reads what is on disk. Any package besides the SDK and its platform packages, or any other version, ends the run with `NO VERDICT (error: sdk)` before the SDK is loaded. That includes a package nested inside one of them: anything named `node_modules` in a package folder, at any depth, is refused, and so is a link. The runner removes the install folder and the npm home when the review ends.

**The content is pinned too.** `sdk-options.mjs` holds the sha512 that the registry names for the tarball of the SDK and of each of its eight platform packages at this version, read on 24 November 2026. npm checks every tarball it unpacks against the value the registry names, and writes that value into `node_modules/.package-lock.json`. The runner reads it there. A package whose value is not the pinned one, or that has none, ends the run with `NO VERDICT (error: sdk)`.

To move the pin, change `SDK_VERSION` in `scripts/ci-reviewer/sdk-options.mjs` to a version at least 7 days old, and the nine values beside it. `npm view <package>@<version> dist.integrity` prints each one.

## Tests

- **The reviewer's own tests** are `scripts/ci-reviewer/*.test.mjs`. They need no install.
- **The contract** is in `scripts/ci-workflows.test.mjs`, in the tests named `CI reviewer v2: ...`. It pins the workflow file: the trigger, each job's grants, the two checkouts, the steps and what each one is given, the paid switch, and four digests of the text. Several tests run a step's own script, against a stand-in or against `main`'s real module with the network refused.
- **Where they run.** The contract file starts the reviewer's own tests in a run of their own, so both run together: in the `workflow contract · drift guard` job when a file of the reviewer or of `.depot/` changes, in `trivy · filesystem` on every pull request, and in the pre-push gate.
- **After an edit of the workflow,** read the edit against the named tests, then update the four digests in the same pull request. The digest test prints each new value next to the old one.

## What is not proven

- **No paid run was made,** and no call was made to the model. What the model does with any text is not measured.
- **The pinned SDK and its CLI were run on macOS only** (darwin-arm64), against a local stand-in for the API. The Linux binary of the same version was not run.
- **Depot.** The workflow is on `main`, but no paid run was made (see the first item), so its paid path has not run on Depot. These rest on Depot behaving as GitHub does, or are not known:
  - a job without `id-token: write` gets no token request credential;
  - a review job that ends red after its Review step (a failed upload) still hands its outputs to the post job. The redacted line no longer depends on this: the Review step ends green on it;
  - what happens to a waiting run of the concurrency group when a newer one is queued;
  - whether a step with `always()` runs after a cancel or after the job's time limit.
- **GitHub at the moment a base branch is switched.** The reviewer no longer asks for anything that follows the base branch of the pull request, except its numbers, which the list must add up to.
- **The severity net** is a net, as described above.
