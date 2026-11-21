# Clone admin node_modules before the first vitest

- Lesson: Clone `apps/admin/node_modules` from the donor before the first vitest run in a review worktree, or delete a stray `apps/admin/node_modules/.vite` first.
- Why: On #6862 a vitest run before the copy created `apps/admin/node_modules/.vite`, so BSD `cp -c -R` nested the clone as `node_modules/node_modules` and vitest could not find `@testing-library/jest-dom/vitest`.
- Source: #6862 (admin vitest), 21 Nov 2026
