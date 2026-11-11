# `npm run check:links` reads git's index, so a new untracked page is never checked

- Lesson: When a change adds a markdown file, do not read a green `npm run check:links` as covering it: the script lists files with `git ls-files`, so a file that is not staged is skipped. Run the same function on the new file (`findRelativeLinks` in `scripts/knowledge/links.mjs`, each target resolved against the file's folder), or stage the file first. `npm run knowledge:validate` does walk the `knowledge/` folder, so a new concept there is checked either way.
- Why: A run on this change said "633 markdown files, no broken links" while the two new pages were not among them. A broken link in a new design-guide page would have failed first in CI, after the push.
- Source: #5708 (S20)
