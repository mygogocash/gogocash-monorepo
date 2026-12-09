# A redesign page whose heading differs from its menu label fails the agent-contract sweep

- Lesson: when a redesign page's `PageHeader` title is not word for word the label of its menu line (the page "Unclaimed orders" under the menu line "Unclaimed"), add the route to `HEADING_OVERRIDES` in `apps/admin/src/redesign/testing/pageTitles.ts` in the same PR, with a one-line comment saying why the two differ. Run `npx vitest run src/redesign/testing/agentContract.sweep.test.tsx` in `apps/admin` before pushing: the heading check lives in that sweep, not in the page's own folder or in `src/config`.
- Why: building Unclaimed orders, every test in `src/redesign/unclaimed` passed, and only the agent-contract sweep went red because the heading did not match the menu label. Running the page's folder alone would have pushed a red CI.
- Source: Unclaimed orders redesign page PR (branch `claude/project-thread-d2cyt7`)
