# Pin a review's base to its merge-base SHA at the start, never the shared origin/main ref

- Lesson: At the start of a review, read `git merge-base HEAD origin/main` once and diff or restore against explicit SHAs, never the ref name `origin/main`, and re-read `origin/main` before making any claim about current `main`.
- Why: In the shared clone `origin/main` is one ref across every worktree, so another session's fetch moves it mid-review—shifting `origin/main` during the `#6753` re-check, `#6765` (adding 4 files to `git diff origin/main HEAD`), `#6770`, and `#6784`.
- Source: #6753 ([6753-ce64683]), #6765 ([6765-b737938]), #6770 ([6770-b04dc17]), #6784 ([6784-963d5eb-firstpass])
