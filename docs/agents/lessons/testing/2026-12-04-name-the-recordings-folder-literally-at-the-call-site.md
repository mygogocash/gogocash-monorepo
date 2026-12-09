# Name the recordings folder as a string literal at the call site

- Lesson: a recorded real-MongoDB spec names its recordings folder as a string literal where it uses it: `useAdminSlice('admin-money-b', ...)` and `path.join(__dirname, '..', 'test-support', 'recorded', 'admin-money-b', ...)`. Do not hoist the name into a `const NAME = '...'` and pass the constant. The mongo-specs planner binds a folder to a spec by reading text (a `use...(` call with a string first argument, the path `test-support/recorded/<name>`, or the segments `'recorded', '<name>'`), so a constant binds nothing.
- Why: #7539 (#6405 Part 31b) passed its own review, then failed `scripts/ci-workflows.test.mjs` ("every recordings folder is bound to a real-MongoDB spec at a call site", unbound `['admin-money-b']`) once main carried that check. The head predated it; the spec used `NAME` at both sites.
- Source: #7539 (#6405 Part 31b, fix round 1), `apps/api/src/admin/admin-money-b.recorded.mongo.spec.ts`
