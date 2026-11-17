# npm install re-sorts the root devDependencies

- Lesson: After `npm install --save-dev --save-exact <pkg>` with the pinned npm 12.0.1, diff `package.json` before committing. npm rewrites the whole `devDependencies` object in sorted order, so out-of-order keys already on main (`morgan` before `mongoose`) move too. Put main's file back and add only the new line by hand; the lockfile's root entry is unaffected.
- Why: A dependency PR that must add exactly one line showed three changed lines in `package.json` until main's order was restored.
- Source: #6767 (task 1, the codemod)
