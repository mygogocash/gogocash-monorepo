# A matching lockfile hash is not a complete install

- Lesson: An equal lockfile hash does not mean a complete install: the main checkout matched `origin/main` byte for byte, but an earlier install had no `@gogocash/customer-web-worker` link and was missing about 100 dev entries, including Stryker.
- Why: Walk `package-lock.json` packages against `node_modules/.package-lock.json`. Cloning from that stale checkout made the delivery-scripts stage fail two `scripts/mutation-changed.test.mjs` fit checks with `Cannot find module '@stryker-mutator/core/package.json'`, which is the environment, and the fix is `npm ci` in that worktree with npm 12.0.1.
- Source: #6579
