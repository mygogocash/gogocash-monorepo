# Compare the donor node_modules package-lock.json with head's before review runs

- Lesson: Run `cmp` on the `node_modules` donor's `package-lock.json` against the PR head's `package-lock.json` before a review run, and report any difference in the verdict.
- Why: On #6820, the `main-current` donor lockfile still held `kysely 0.29.8`, which the head's lockfile (matching `main`) lacked.
- Source: #6820 (6820-292d307-firstpass)
