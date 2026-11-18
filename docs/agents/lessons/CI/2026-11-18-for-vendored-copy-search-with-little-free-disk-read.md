# For a vendored-copy search with little free disk

- Lesson: For a vendored-copy search with little free disk, read npm tarballs from ~/.npm/_cacache by the lockfile integrity (content-v2/sha512/<hex> path, gunzip and parse tar in memory) instead of running npm ci.
- Why: The Mac Studio had 13 GiB free (99%) during the #6781 review, and 2,787 of 3,035 lockfile tarballs were already cached.
- Source: #6781 ([6781-f65abc6])
