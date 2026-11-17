# Quote plan values, and run the merge only inside the gate

- Lesson: Shell-quote every value in a sourced merge plan (`printf %q`). Run the merge only inside `if gate-check; then`, never as `A check | grep; merge`.
- Why: GitHub will merge a PR that is behind main, because this private repo is on a plan without branch protection (the protection API returns 403 "Upgrade to GitHub Pro"). Combined CI is what covers the final tree. On 14 Nov a batch of #6323, #6319 and #6324 merged on one CI run and the squash trees matched the merge-tree simulation. An unquoted space-separated PR list is dropped when the plan file is sourced, and a check piped to grep still runs the merge when the check fails.
- Source: #6323
