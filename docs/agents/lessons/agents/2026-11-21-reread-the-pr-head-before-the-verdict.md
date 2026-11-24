# Re-read the PR head before writing the verdict

- Lesson: A review brief pins one head SHA and the builder can push while the review runs. Run `gh pr view <n> --json headRefOid` or `git ls-remote` before the verdict and name any move at the top. If the move is a merge of main, compare with `git merge-tree --write-tree <old head> <main>`: only the hand-resolved files may differ, and those are the lines to read.
- Why: On #6833 the head moved from 4daaaf1 to a1a4ec1 mid-review and the body still named 4daaaf1921. On #6837 the head moved to merge 0988019172 and only scripts/lint-model-injection.mjs differed from git's own auto-merge.
- Source: #6833 and #6837 (head moved mid-review), 21 Nov 2026
