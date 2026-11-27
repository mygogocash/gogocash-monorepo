# Seed refs/remotes/origin/main in scratch repos for hook-env merge controls

- Lesson: Seed `refs/remotes/origin/main` in the scratch repository before running a hook-environment control for `prove-inventory-merge.mjs`.
- Why: Without `refs/remotes/origin/main`, the leaky control aborts on its first `git merge-base HEAD origin/main`, writes nothing, and proves nothing.
- Source: #6982 (`notes/reviews/6982-c3ec5f3-firstpass.md`)
