# Re-read the head and merge with match-head-commit

- Lesson: The founder merged the same pull requests on GitHub while a guarded merge was in flight, and the merge of #6186 found that pull request already merged.
- Why: Re-read the pull request state and head, merge with `--match-head-commit`, and update a branch with the update-branch API plus `expected_head_sha`. A draft the founder did not mark ready still needs his words, as on #6191 and #3528.
- Source: #6186
