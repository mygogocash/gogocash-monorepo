# A Playwright result older than the edit is stale

- Lesson: A Playwright result older than the last source edit does not prove the current tree.
- Why: Compare `apps/admin/test-results` mtimes with the sources before treating a green result as current.
- Source: #5710
