# CI reviewer

This note is the operator guide for the CI reviewer. Version 2 is built in slices. Until its workflow is in the tree, this note covers only the part that is: how a pull request is read, and why a read ends in `NO VERDICT`. The runner, the workflow, the accounts and the posted comment are written here when they land.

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
