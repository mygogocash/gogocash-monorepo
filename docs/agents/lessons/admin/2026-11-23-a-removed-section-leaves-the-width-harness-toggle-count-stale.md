# A removed page section leaves the width harness's toggle count stale while CI stays green

- Lesson: when an admin change adds or removes a section, toggle or radiogroup on a route, run `git grep -n "<route>" -- apps/admin/e2e` and update that route's row in the same PR: the `PAGES` table in `apps/admin/e2e/width-harness/phone-top.spec.ts` counts `main [role="radiogroup"]` per route. Without a browser, prove the new count in the page's own vitest test: a temporary `expect(screen.getAllByRole("radiogroup")).toHaveLength(n)` passes at the new count and fails at the old one; restore the test file after.
- Why: on #6834 step 3 the Product access page went from two "who can use it" radiogroups to one. Every vitest pin was updated and GitHub was green, but `phone-top.spec.ts` still said `toggles: 2`. The width harness is not in CI (`apps/admin/playwright.width.config.ts`), so only a review grep outside `src` found it.
- Source: #6938
