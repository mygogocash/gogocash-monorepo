# A clean minimatch entry does not patch glob 13 or later, which inlines its own

- Lesson: To clear a minimatch advisory, move glob to a release whose inlined minimatch has the fix (read its `dist/*/index.min.js`), not only the minimatch copies in package-lock.json.
- Why: glob 13 and 14 load minimatch from their own bundle, so forcing minimatch 11 under glob 13 clears Dependabot and `npm audit` while the vulnerable code keeps running, and glob 10 under a forced minimatch 11 returns [] for every pattern without an error.
- Source: Dependabot #196 (GHSA-g3hv-75wg-m249)
