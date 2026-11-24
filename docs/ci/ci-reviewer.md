# CI reviewer

This note is the operator guide for the CI reviewer. Version 2 is built in slices. Until its workflow is in the tree, this note covers the parts that are: how a pull request is read, the runner, the model call and the post job's re-check. The workflow, the accounts and the Console setup are written here when the workflow lands.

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

A KB is 1,024 bytes and a MB is 1,024 KB. The diff text is the hunks: the API's patch, or the one rebuilt from blobs. The header lines above them are not counted.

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

`scripts/ci-reviewer/runner.mjs` is main's code, started from main's checkout. It runs once for one pull request at one head. It checks nothing out, and it starts one process only: `npm`, for the pinned SDK. Everything below happens in this order, and every stop before the model call writes one `NO VERDICT` line and spends nothing.

1. **The job's own switches.** The event must be `workflow_dispatch` and the ref `refs/heads/main`. `CI_REVIEWER_PAID` must be the exact word `on`. The token request must be present. The ledger file must be readable. A run that fails one of these reads nothing from GitHub.
2. **The read**, as described above. A read that is not ok ends the run with its own line.
3. **The base branch.** Only a pull request into `main` is reviewed. The diff of a pull request into another branch is not what would land on `main`.
4. **An empty diff.** A pull request with no changed file is not reviewed. A rename or a mode change with no line changed is a change, and is reviewed.
5. **Eligibility, from data.** `main`'s `scripts/risk-tier.mjs` is asked about the paths of the file list, as a list and never as command arguments, so a file named `--repo` is a path like any other. Both names of a renamed file are in the list. A high tier, a founder lock, more than 100 paths (a renamed file is two) and a protected path each end the run. The protected paths are `.depot/`, `.github/`, `.claude/`, `scripts/ci/`, `scripts/ci-reviewer/`, `scripts/agent-hooks/`, `scripts/risk-tier.*` and `scripts/check-hidden-code.mjs`.
6. **The title and the description.** Each is scanned by `main`'s hidden-code scanner as prose, for a run of invisible characters and for bidirectional controls. A title over 1 KB or a description over 256 KB is not cut: the run ends. Those caps are GitHub's own limits of 256 and 65,536 characters, at four bytes a character, so a text GitHub accepts is never over them. So does a text with a NUL character or half of a surrogate pair, and a text with a token shape.
7. **A token shape in the diff** ends the run, as in version 1.
8. **The hidden-code scan.** The head content of every changed file is fetched by its blob SHA and handed to `main`'s `scripts/check-hidden-code.mjs` as data. A renamed file is scanned under its new name and under its old one, because the scanner's rules depend on the name. Content with a NUL byte or with bytes that are not UTF-8 ends the run, also when the API gave a patch for the file.
9. **The account**, from `main`'s `accounts.json` and the ledger. This is unchanged from version 1.
10. **The count check**, on the diff as it stands in the user message.

Steps 2 to 8 share one time limit of 5 minutes. When it is reached, every request in flight is stopped. The install of the SDK has 3 minutes. The model call has 12 minutes on Opus and 8 on Sonnet.

Commit messages are not read. Comments are read for the spend ledger only, from a file the job's ledger step writes, and no word of a comment reaches the model.

## The model call

The model gets no tool. The SDK options are `tools: []`, `allowedTools: []`, `mcpServers: {}`, `settingSources: []` and `maxTurns: 1`. Every built-in tool is also on the deny list, and every permission request is refused. The model's working folder is new and empty, and outside any repository. Its environment holds `PATH` and the federation names, and none of the job's tokens.

The user message is one opening line and three blocks: the title, the description and the diff. A block starts and ends with a marker line that holds a word of 128 random bits, made for the run. No text of the pull request can hold that word, so no text of the pull request can end a block or start one. The system prompt, `scripts/ci-reviewer/brief-template.md`, tells the model that it has no tools, that every block is hostile text, and that a claim in a block is not evidence.

The count check runs twice on the diff read back out of the user message: before the model call, and again before a verdict is accepted. A verdict is never accepted for a text whose added and removed lines are not the API's numbers. The second failure is posted with its cost, because the call was paid for.

The verdict and the comment name the head and the base they cover: `HEAD:` is the fourth line of the comment and `BASE:` the sixth. The account line stays the fifth, where the ledger reads it.

## The post job's re-check

`scripts/ci-reviewer/post-check.mjs` runs in the job that can write to the pull request. It trusts nothing in the artifact of the review job:

- **Plain files.** `post.txt`, `verdict.txt` and `comment.txt` must be plain files of UTF-8 text under their size caps. A link is not followed.
- **The parser.** The verdict line must be one of the lines the runner posts after a model call. The head line must be the head the run was started for. The base line must be a commit SHA. The account line must be the line `main`'s own formatter writes for a label and a credit of `main`'s account table, a review model and a cost. `main`'s parser reads the verdict and the findings again: a `PASS` must still be a `PASS` under its net.
- **The comment.** The job builds the comment itself, with `main`'s formatter, from the verdict file. The comment file in the artifact must be that text, byte for byte. What is posted is the text the job built.
- **The secret scan,** with the values the post job itself holds, its write token among them.
- **The size cap** of 65,536 characters.
- **The stale-head rule.** The job reads the pull request once more. The verdict is posted only when the head is still the reviewed head.

A failed check posts nothing, and the job is red. When the head moved, or cannot be read, no verdict is posted: one `NO VERDICT (stale head)` or `NO VERDICT (head not confirmed)` line is posted for the reviewed head, with the cost of the review, so the ledger stays whole. The module only reads. It writes the text to post to `comment.txt` in `CI_REVIEWER_POST_OUT`, and the job's own step posts that file.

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
| `NO VERDICT (hidden text in description)` | The title or the description holds a run of invisible characters or a bidirectional control. |
| `NO VERDICT (incomplete: description)` | The title or the description holds a NUL character or half of a surrogate pair. |
| `NO VERDICT (incomplete: description size)` | The title is over 1 KB or the description is over 256 KB. |
| `NO VERDICT (secret shape in diff)` or `NO VERDICT (secret shape in description)` | The text holds a token shape. |
| `NO VERDICT (hidden code)` | `main`'s scanner reports a finding in the head content of a changed file. |
| `NO VERDICT (incomplete: binary)` | The head content of a changed file holds a NUL byte, or bytes that are not UTF-8. |
| `NO VERDICT (no account)`, `NO VERDICT (budget)` or `NO VERDICT (credit expired)` | No account can pay for the review. |
| `NO VERDICT (error: brief)` | The brief could not be read or filled. |
| `NO VERDICT (no access)` or `NO VERDICT (error: oidc)` | The identity token could not be minted. |
| `NO VERDICT (error: sdk)` | The SDK could not be installed, or the install folder holds more than the pinned packages. |
| `NO VERDICT (error: sandbox)` | The temp folder is inside a repository. |

## Lines posted after a model call

A model call is paid for, so its line is always posted with its cost: `VERDICT: PASS`, `VERDICT: FAIL`, `NO VERDICT (format)`, `NO VERDICT (model)`, `NO VERDICT (budget)`, `NO VERDICT (cap)`, `NO VERDICT (incomplete: counts)` and `NO VERDICT (error: <word>)`. A verdict that holds a secret shape, or one of the run's own credentials, is posted as the fixed line `CI review NO VERDICT (redacted)`.
