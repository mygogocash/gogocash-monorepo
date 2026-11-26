# A case-insensitive grep for a short product word matches `isPending`

- Lesson: inventory a removed product with `git grep -i -w` or its full name (`gogospend`), never `-i spend`; `spend` is inside `isPending` (`i`, `s`, `Pend`), so every TanStack Query `isPending` read counts as a hit.
- Why: the first count of files naming Spend in `apps/admin` was mostly `isPending` calls, which made one test file look like 500 pins and hid how small the real surface was.
- Source: #6834 (step 3)
