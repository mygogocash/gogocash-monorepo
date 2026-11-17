# Copy apps/api/node_modules alongside root node_modules before test:mongo

- Lesson: When seeding a fresh worktree from a donor checkout before running `test:mongo`, copy `apps/api/node_modules` alongside the root `node_modules`.
- Why: In `#6686`, copying only the root `node_modules` left Jest unable to resolve `@opentelemetry/auto-instrumentations-node` for the offer and ads module graphs.
- Source: #6686
