# CI reviewer

This note is the operator guide for the CI reviewer, version 2. One manual run reviews one pull request at one head with a Claude model, and posts a verdict comment. The reviewer is not part of `CI gate`. It never labels, merges or changes automerge.

Version 2 changes one thing above all: no job runs in the context of a pull request, and no job checks one out. Every job runs `main`'s code. The pull request is data, read through the GitHub API by SHA, and the model is handed text and no tool.

Merging the workflow switches nothing on. Every account in the table ships disabled, the paid switch is off until it is set, and the Console setup is Fronk's.

## The workflow

The file is `.depot/workflows/ci-reviewer.yml`. Its only trigger is `workflow_dispatch`, with two inputs: `pr`, the number of the pull request, and `head`, the exact 40-character head the review must match. Start it from `main`. A run from any other branch does nothing: the first job does not start.

| Job | Grants | What it does |
|---|---|---|
| `gate` | the workflow level (`contents: read`) | Checks the two inputs whole, and reads the paid switch. It has no access to the pull request, no checkout and no token. |
| `review` | `contents: read`, `pull-requests: read`, `issues: read`, `id-token: write` | Checks out `main`, reads the comment list for the spend ledger, and starts `main`'s runner once. It writes nothing to GitHub. |
| `post` | `contents: read`, `pull-requests: write` | Checks out `main`, takes the review job's artifact, starts `main`'s re-check, and posts the one file the re-check wrote. It has no `id-token`. |

No job holds both `id-token: write` and a write to the pull request. Model text reaches the job that can write only as an artifact, and that job reads the artifact again before it posts.

- **The checkouts.** Both take the commit of `main` the run started on. The checkout step has no `ref` input, and the review job starts only when the ref of the run is `refs/heads/main`. The workflow holds no `git` command.
- **Node** is pinned to 26.5.1 in both jobs that start `main`'s code.
- **Time.** The review job has 30 minutes. The runner's own limits add up to about 21: 5 for the read, 3 for the install of the SDK and 12 for the model call on Opus. The post job has 10 minutes.
- **One paid review at a time.** The review job is in the concurrency group `ci-reviewer-paid`, and a queued run is never cancelled. The post job is in no group: a newly queued review must not cancel a post that is waiting, because the comment is the only record of the spend.
- **The token request.** Depot hands the token request credential to every step of the review job. So that job restores no cache and downloads nothing, and only the Review step acts on text from the pull request. Its last step removes the folder where the runner keeps its tokens.

## The paid switch

`CI_REVIEWER_PAID` must equal the exact word `on`. An unset switch is off, and so is `ON`, `true` or `on` with a space.

The gate job reads the switch, and the review job starts only when the gate read it as `on`. The review job is the only job with `id-token: write`, so with the switch off no job that runs has that grant. The post job starts only on a word the review job wrote, so it does not start either. `main`'s runner gets the gate's answer again and checks it itself: a run that is not a dispatch from `main`, or is not paid, reads nothing from GitHub and asks for no token.

Turn paid off with `depot ci vars set CI_REVIEWER_PAID --repo mygogocash/gogocash-monorepo --value off`. Turn it on with `depot ci vars set CI_REVIEWER_PAID --repo mygogocash/gogocash-monorepo --value on`. Do not run those commands from this note. Do not print or run a Depot secret command.

## Keyless, and the Console setup sheet

The workflow names no secret and no API key. Do not add an API key, and do not tell anyone to add one. `main`'s runner trades a Depot OIDC token for a short-lived Claude token (workload identity federation). The four federation ids of an account are in the account table.

The federation rule matches the run by its claims. Version 2 keeps every one of them:

- the workflow file keeps its name and folder, and a run is a dispatch from `main`, so `event_name` is `workflow_dispatch` and `workflow_ref` is `mygogocash/gogocash-monorepo/ci-reviewer.yml@refs/heads/main`;
- the issuer, the audience, the subject prefix (it ends in `/ref/refs/heads/main/sandbox/*`), the repository, the organization, the 600 seconds and the `workspace:developer` scope are the ones of the setup sheet.

**The GOGOCASH Console setup sheet does not change.** Renaming or moving the workflow file would change `workflow_ref`, so do not rename or move it. A test fails if a second file named `ci-reviewer.yml` appears in a workflow folder.

The rule names the run, not the job. A token minted from any job of a paid dispatch on `main` would carry the same claims. Depot's documents say that a job gets the token request credential only with `id-token: write`. No test in this repository proves that for a job without the grant, so the workflow does not rest on it: no job of the run runs any code of a pull request.

## How a pull request is read

The reviewer does not check a pull request out, and it runs no code from one. `scripts/ci-reviewer/pr-data.mjs` reads the pull request through the GitHub API, with a read-only token and by SHA:

- **The pull request.** Its head must equal the head the run was started for, and it must be open.
- **The file list,** every page. The list is not asked for by SHA, so the pull request is read again after it. A head, a base or a count that changed in between ends the read.
- **The merge base,** from a comparison of the base and the head. The `base.sha` of a pull request is not the merge base once the base branch has moved.
- **The trees** of the merge base and of the head. They are walked together, and a folder is read only when it differs. Every path that differs must be in the file list, and every listed file must be the blob that the tree holds. A changed file that the list leaves out is found here.
- **Blobs,** only for a file whose patch cannot be used. The bytes are checked against the blob's own SHA.

Every request is a `GET`. A redirect is refused, because it could carry the token to another address.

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
| The whole user message | 768 KB |
| The brief (the system prompt) | 8 KB |

A KB is 1,024 bytes and a MB is 1,024 KB. The diff text is the hunks: the API's patch, or the one rebuilt from blobs. The header lines above them are not counted in the two diff caps. They are counted in the cap of the whole message, which holds the title, the description, the diff with its header lines, and the marker lines. The parts at their own caps add up to 657 KB, so the message cap leaves 111 KB for header lines.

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
| `NO VERDICT (incomplete: file list)` | The API lists more or fewer files than `changed_files` says. |
| `NO VERDICT (inconsistent: totals)` | The counts of the listed files do not add up to the counts of the pull request. |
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
7. **The title and the description.** Each is scanned by `main`'s hidden-code scanner as prose, for a run of invisible characters and for bidirectional controls. A title over 1 KB or a description over 256 KB is not cut: the run ends. Those caps are GitHub's own limits of 256 and 65,536 characters, at four bytes a character, so a text GitHub accepts is never over them. So does a text with a NUL character or half of a surrogate pair, and a text with a token shape. A whole message over 768 KB ends the run too.
8. **A token shape in the diff** ends the run, as in version 1.
9. **The hidden-code scan.** The head content of every changed file is fetched by its blob SHA and handed to `main`'s `scripts/check-hidden-code.mjs` as data. A renamed file is scanned under its new name and under its old one, because the scanner's rules depend on the name. Content with a NUL byte or with bytes that are not UTF-8 ends the run, also when the API gave a patch for the file.
10. **The account**, from `main`'s `accounts.json` and the ledger. The day must still have room for the most this review can cost.
11. **The count check**, on the diff as it stands in the user message.

Steps 2 to 9 share one time limit of 5 minutes. When it is reached, every request in flight is stopped. The install of the SDK has 3 minutes. The model call has 12 minutes on Opus and 8 on Sonnet.

Commit messages are not read. Comments are read for the spend ledger only, from a file the job's ledger step writes, and no word of a comment reaches the model.

## Recorded suites go to a seat

The reviewer has no tool. It cannot replay a recording against a real database, and it cannot run a mutant. A pass on a change to a recorded suite would be a pass it cannot prove, and that is not a binding review. So a pull request whose diff holds one of these paths ends in `NO VERDICT (needs replay and mutants: seat review)`, before any spend:

- **a recording:** any file under `apps/api/src/test-support/recorded/`;
- **a recorded-suite spec:** a file named `<name>.recorded.<store>.spec.ts`, such as `involve-small-p3.recorded.mongo.spec.ts` or `app-chrome.recorded.postgres.spec.ts`.

A path counts when the file is added, changed or removed, and a renamed file counts under both of its names. A rename out of the recordings folder touches that folder.

Still eligible: a pull request that only moves calls behind the data-access layer, adds a port with its contract tests, regenerates an inventory or edits code, with no recording and no recorded spec in its diff. The readers of the recordings (`recorded-response.ts` and the files beside it) are code, not recordings.

The two rules are fixed in `scripts/ci-reviewer/eligibility.mjs`, which is `main`'s code and founder-locked. Nothing in a pull request can change them. The folder is the one `main`'s planner reads (`RECORDED_ROOT` in `scripts/ci/mongo-specs.mjs`), and the name is the one every recorded suite of `main` has. A contract test fails if the planner's folder moves, or if `apps/api` holds a spec that calls itself recorded and is not on the list.

One limit: the list reads names. A spec that replays recordings under another name is not on it. `main` has none today. The recordings such a spec would add or change are in the recordings folder, so they are on the list.

## The model call

The model gets no tool. The SDK options are `tools: []`, `allowedTools: []`, `mcpServers: {}`, `settingSources: []` and `maxTurns: 1`. Every built-in tool is also on the deny list, and every permission request is refused. The model's working folder is new and empty, and outside any repository. Its environment holds `PATH`, the federation names and four settings of the CLI, and none of the job's tokens.

The user message is one opening line and three blocks: the title, the description and the diff. A block starts and ends with a marker line that holds a word of 128 random bits, made for the run. No text of the pull request can hold that word, so no text of the pull request can end a block or start one. The system prompt, `scripts/ci-reviewer/brief-template.md`, tells the model that it has no tools, that every block is hostile text, and that a claim in a block is not evidence.

The count check runs twice on the diff read back out of the user message: before the model call, and again before a verdict is accepted. A verdict is never accepted for a text whose added and removed lines are not the API's numbers. The second failure is posted with its cost, because the call was paid for.

The verdict and the comment name the head and the base they cover: `HEAD:` is the fourth line of the comment and `BASE:` the sixth. The account line stays the fifth, where the ledger reads it.

## One call has a worst case

With one turn, the SDK's budget cannot stop a call midway: it is checked between turns. So the size of the one call is bounded instead, and the bound has a price.

- **Input.** The whole user message is at most 768 KB and the brief at most 8 KB. A token is at least one byte of text, so one call reads at most 798,720 tokens. That number holds 4,096 tokens for what the SDK itself adds to a request.
- **Output.** One request writes at most 32,000 tokens, thinking included. The SDK has no option for this. The runner sets `CLAUDE_CODE_MAX_OUTPUT_TOKENS`, the limit the CLI keeps for one request, in the environment it builds for the SDK.
- **No prompt cache.** The runner sets `DISABLE_PROMPT_CACHING=1`. One turn reads no cache, and a cache write costs 1.25 times the input price.

| Model | Tokens in, at most | Tokens out, at most | Price for a million tokens, in and out | Worst case of one call |
|---|---|---|---|---|
| `claude-opus-5-5` | 798,720 | 32,000 | 4.00 USD and 20.00 USD | 3.84 USD |
| `claude-sonnet-5-5` | 798,720 | 32,000 | 2.00 USD and 10.00 USD | 1.92 USD |

The prices are Anthropic's list prices, read on 24 November 2026. Neither model has a higher price for a long prompt. A workspace pinned to US-only inference pays 1.1 times these prices.

**The gate.** Before a review starts, the day must still have room for it. The runner holds the per-review cap or the worst case of one call, whichever is more: 5.00 USD for a review on Opus and 1.92 USD for one on Sonnet. The Sonnet cap of 1.50 USD is less than one call can cost, so it is not what is held. On top of that, 5.00 USD is held back for the review before this one, whose comment may not be posted yet. A day whose remaining cap is under that sum does not start a review: the run ends in `NO VERDICT (budget)`.

To change a bound, change the constant in `scripts/ci-reviewer/prompt.mjs` (the caps of the message and of the brief) or in `scripts/ci-reviewer/sdk-options.mjs` (the output limit and the prices), and the numbers in the two tests that pin them.

These numbers are computed, not measured. No call was made to the model while this was built. The first paid run should be checked against the usage page of the Console: one request, and a cost under the worst case.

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
| The review job found a secret shape in its own verdict | The fixed `NO VERDICT (redacted)` line, with no account line | red |
| The run does not stand for a paid review, or has no pull request or head to post for | Nothing | red |

The module only reads. It writes the text to post to `comment.txt` in `CI_REVIEWER_POST_OUT`, a folder of the post job's own, and the job's step posts that file and no other. The step removes any file of that name first, so a file that was left there, or the artifact's own comment, is never what is posted.

## The spend ledger

The ledger is the verdict comments themselves. A review's cost is on the fifth line of its comment, and the next review adds those lines up. There is no other record.

- **Every paid review gets an entry.** The review job writes the cost of a review into its artifact, alone in `summary.txt`: one line with the account, the credit, the model, the cost and the verdict line. The post job writes an entry whether or not it posts a verdict: for a head that moved, for a head it could not read, and for a failed check.
- **A cost that cannot be read is the maximum.** When `summary.txt` is missing, or its line is not one `main` could have written for an account of `main`'s table, the cost is not read as a number. The entry is then a line with no account line, and the ledger counts it at 5.00 USD, the most one review can cost, on every account. The redacted line is counted the same way. That over-counts and never hides spend.
- **Only the bot's comments count.** Only comments by `depot-code-access[bot]` through the Depot app count. A comment by anyone else adds nothing.
- **Who can lower it.** Anyone who can delete or edit that bot's comments can lower the recorded spend. Whether a job of another workflow can do that with its own token is not measured. The workspace limit in the Console is the bound that does not depend on the ledger.
- **The read.** The review job reads every issue comment since `ledger_since`, at most 32 MiB of them. That is about 140 days at the rate of November 2026. A longer list does not parse, and every review then ends `NO VERDICT (error: ledger)`. Nothing is read as zero spend. To shorten the list, move `ledger_since` forward. Older spend is then forgotten, so first lower `total_cap_usd` and each credit's `allowed_usd` by what was spent.
- **One gap is left.** When GitHub refuses the comment itself, nothing can be recorded. The post job is red, and the next review still holds 5.00 USD back for the one before it.

### What a review is billed

The posted cost is the cost the SDK reports. The pinned SDK yields an error result and then throws. The runner keeps the result it read before the throw, because that result holds the cost and the reason.

- A budget stop prints `NO VERDICT (budget)`. The true cost is recorded.
- A turn stop prints `NO VERDICT (cap)`.
- An API error prints `NO VERDICT (error: api)`.
- Any other error result prints `NO VERDICT (error: <subtype>)`.
- A stream that throws after a success result prints `NO VERDICT (error: <kind>)`. No verdict is read from a run that did not end cleanly.

When no cost is readable, the review is billed what is held for it: 5.00 USD on Opus and 1.92 USD on Sonnet. That is the case when the review threw before any result, or the result held no number.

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
| `NO VERDICT (incomplete: message size)` | The whole user message is over 768 KB. |
| `NO VERDICT (secret shape in diff)` or `NO VERDICT (secret shape in description)` | The text holds a token shape. |
| `NO VERDICT (hidden code)` | `main`'s scanner reports a finding in the head content of a changed file. |
| `NO VERDICT (incomplete: binary)` | The head content of a changed file holds a NUL byte, or bytes that are not UTF-8. |
| `NO VERDICT (no account)`, `NO VERDICT (budget)` or `NO VERDICT (credit expired)` | No account can pay for the review. `budget` also means that the day has less room left than one review can cost. |
| `NO VERDICT (error: brief)` | The brief could not be read or filled, or is over 8 KB. |
| `NO VERDICT (no access)` or `NO VERDICT (error: oidc)` | The identity token could not be minted. |
| `NO VERDICT (error: sdk)` | The SDK could not be installed, or the install folder holds more than the pinned packages. |
| `NO VERDICT (error: sandbox)` | The temp folder is inside a repository. |
| `NO VERDICT (error: review)` | Written by the Review step itself: the runner ended with an error and no line of its own. Nothing is posted. |

## Lines posted after a model call

A model call is paid for, so its line is always posted with its cost: `VERDICT: PASS`, `VERDICT: FAIL`, `NO VERDICT (format)`, `NO VERDICT (model)`, `NO VERDICT (budget)`, `NO VERDICT (cap)`, `NO VERDICT (incomplete: counts)` and `NO VERDICT (error: <word>)`. The post job can replace it with `NO VERDICT (stale head)`, `NO VERDICT (head not confirmed)` or `NO VERDICT (post check)`. A verdict that holds a secret shape, or one of the run's own credentials, is posted as the fixed line `CI review NO VERDICT (redacted)`.

## The posted comment

The first six lines of a comment are the runner's own: the title, a blank line, the verdict, the head, the account line and the base. The ledger reads the fifth line. The model's findings follow inside one fenced code block, so GitHub shows them as plain text. No image is fetched, no mention notifies anyone, and no HTML renders. The fence is one backtick longer than the longest run of backticks in the findings, so the findings cannot close it. A run of more than 64 backticks is cut to 64 before the fence is sized, so backticks cannot push the findings out of the comment. The verdict file in the artifact keeps the findings as the model wrote them.

The brief asks the model to start each finding line with its severity word and a colon. A `VERDICT: PASS` whose findings name a Critical, High or Medium finding becomes `VERDICT: FAIL`. The check reads the shape of each line in any letter case:

- the word at the start of a line or of a table cell, after any symbols (a bullet, a heading, a quote, emphasis, a bracket, an arrow, an emoji), after a checked task mark `[x]`, after a list mark such as `1.`, `2)`, `1.1`, `a)` or `ii.`, and after a label such as `Severity:`, `Risk level:`, `Finding 2 -`, `Issue #3:` or `H1`;
- the word after a bare list number from 1 to 999, in two shapes only: the number before a dash (`1 - High`), or the number before the word and a colon (`1 High: x`, `#1 High: x`);
- the word alone in brackets anywhere in a line, or after `Severity:` anywhere in a line;
- the word last on a line, after a colon, a bar, or a dash that follows a space.

Prose that only uses one of the words stays a PASS, and so does a count such as `3 high-priority tests`, `0 Critical, 0 High` or `0 High: none`. A count from 1 up that is written like a finding is read as one: `2 Medium: none open` becomes a FAIL. The check is a net under the model's own first line, not a parser: text written to slip through it can. It can turn a PASS into a FAIL and never the other way.

## The verdict scan

The scan redacts a verdict that holds a known token shape or one of these exact values: the identity token, the tokens in the federation cache, the token request URL and credential, and the value of every environment variable whose name says credential, such as `CI_REVIEWER_GITHUB_TOKEN`, `DEPOT_TOKEN`, `DEPOT_CACHE_TOKEN` and `ACTIONS_RUNTIME_TOKEN`. Values shorter than 8 characters are not scanned for.

The scan is a net, not a wall. A value that is wrapped over lines, reversed or encoded again passes. The wall is in front of it: the model has no tool at all, and the environment of the SDK holds none of those values. git does not get them either: its environment is built from nothing.

## The account table

`scripts/ci-reviewer/accounts.json` holds the accounts, their credits and their caps. The runner reads the copy of the checkout, which is `main`'s.

- **Every row ships disabled,** and its four federation ids ship empty. An empty federation id is unmapped, and unmapped wins over disabled.
- **To enable an account,** Fronk fills its four ids and sets `enabled` to true. Do not invent those ids. That change must also edit the two tests that pin the table as shipped: `the shipped account table spends nothing` in `scripts/ci-reviewer/runner.test.mjs`, and `CI reviewer v2: every account ships disabled` in `scripts/ci-workflows.test.mjs`. Both files are founder-locked, so switching an account on is always a change the founder sees.
- **Edits that need no test change:** one-line edits for credits, caps, priority and dates take effect at the next paid run after the merge. A typo only skips that account.
- **The credits.** BH1 and BH2 use `use_until` `2026-12-02T17:00:00Z`. GOGOCASH uses `use_until` `2026-12-12T17:00:00Z`, which is 13 December 2026 00:00 ICT. A credit whose `use_until` equals the current time is expired. The cursor row stays not wired.
- **Before any paid review,** Fronk checks the GoGoCash Console. Use the December 2026 Startups credit. Never use the April 2027 credit. The service account belongs to the workspace `ci-review`. The monthly spend limit stays below the Startups balance.

## Federation

The credential module returns `env` and `cleanup`. `env` holds the five federation names, `HOME`, and `CLAUDE_CODE_FEDERATION_CACHE_DIR`. The token file is refreshed every 60 seconds. `cleanup` deletes that directory and runs on every exit path. It waits at most 5 seconds for a refresh in flight. The request-token names stay inside the credential module.

A paid review whose token request is missing prints `NO VERDICT (no credentials)`. An HTTP 401 from the token exchange prints `NO VERDICT (no access)`. The response body is never printed. Any other token-exchange failure prints `NO VERDICT (error: oidc)` and the error message is not printed. A token request that gets no answer in 10 seconds is such a failure.

An identity token can be exchanged once. The CLI stores each Claude token it gets in the cache folder. The credential module checks that folder every second. When a file there is new or changed, the token in the file is spent, and the module mints the next one at once. It does not start such a mint sooner than 5 seconds after the mint before it. One such mint runs at a time. This matters after a 401 from the API: the CLI then exchanges again at once, and it finds a token it can still exchange.

Two limits remain. The next token is in the file about 1 to 6 seconds after an exchange, and a second exchange before that still reads the spent token and fails. The check also depends on the pinned CLI writing its cache file, which was seen on macOS and read in the Linux binary, not run on a Depot runner. In both cases the review ends with an error line at its true cost, and a new dispatch starts clean.

## The SDK install

The review job installs `@anthropic-ai/claude-agent-sdk@0.3.325` in a temp folder outside the checkout, with `--ignore-scripts`, `--omit=peer` and `--legacy-peer-deps`. The SDK names three peers by open range and loads none of them. Without those two flags npm adds about 100 packages, and a range can resolve to a package published the same day. With them the folder holds two packages: the SDK and the one platform package for the runner. Both are pinned to `0.3.325`, published on 13 November 2026.

The runner then reads what is on disk. Any package besides the SDK and its platform packages, or any other version, ends the run with `NO VERDICT (error: sdk)` before the SDK is loaded. That includes a package nested inside one of them: anything named `node_modules` in a package folder, at any depth, is refused, and so is a link. The runner removes the install folder and the npm home when the review ends.

To move the pin, change `SDK_VERSION` in `scripts/ci-reviewer/sdk-options.mjs` to a version at least 7 days old.

## Tests

- **The reviewer's own tests** are `scripts/ci-reviewer/*.test.mjs`. They need no install.
- **The contract** is in `scripts/ci-workflows.test.mjs`, in the tests named `CI reviewer v2: ...`. It pins the workflow file: the trigger, each job's grants, the two checkouts, the steps and what each one is given, the paid switch, and four digests of the text. Several tests run a step's own script, against a stand-in or against `main`'s real module with the network refused.
- **Where they run.** The contract file starts the reviewer's own tests in a run of their own, so both run together: in the `workflow contract · drift guard` job when a file of the reviewer or of `.depot/` changes, in `trivy · filesystem` on every pull request, and in the pre-push gate.
- **After an edit of the workflow,** read the edit against the named tests, then update the four digests in the same pull request. The digest test prints each new value next to the old one.

## What is not proven

- **No paid run was made.** Nothing here was run against the real SDK or the model. The cost bounds are computed from the documented limits.
- **Depot.** The dispatch path of the workflow has not run on Depot: the file is not on `main` yet. Two things rest on Depot behaving as GitHub does: a job without `id-token: write` gets no token request credential, and a job that ends red still hands its outputs to the next job (the redacted line depends on that).
- **The severity net** is a net, as described above.
