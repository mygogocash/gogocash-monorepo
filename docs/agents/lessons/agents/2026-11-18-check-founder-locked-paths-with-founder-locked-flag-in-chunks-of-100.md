# Check founder-locked paths with --founder-locked in chunks of 100 above the 100-file cap

- Lesson: For the merge lock, quote `risk-tier.mjs --founder-locked` (the plain tier's `Founder-locked path hit: no` leaves out the `.depot/**` glob), and when a PR has more than 100 paths (`FOUNDER_LOCKED_FILE_CAP`, `too-many-files`), check every path from `git diff --name-only` with `main`'s copy of `risk-tier.mjs` in chunks of 100 and record it in the merge note.
- Why: On `#6699`, the plain tier and `--founder-locked` disagreed on `.depot/` files by design; the founder-lock check also fails closed above 100 paths against a paged API list, which hit `#6742` (222 paths, mostly recordings).
- Source: #6699 ([6699-527c259]), #6742 (coordinator inbox 17 Nov 2026)
