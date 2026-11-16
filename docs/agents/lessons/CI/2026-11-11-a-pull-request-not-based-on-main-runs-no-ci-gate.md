# A pull request not based on main runs no CI gate

- Lesson: For a stack, run the full gate locally on every slice before pushing, and report CI as "not run (base is not main)". An empty check list is neither green nor red. Changing the trigger is a Depot workflow edit, which stays with the founder.
- Why: `.depot/workflows/ci.yml` and `devsecops.yml` trigger on pull requests into main, and on pushes to main. In the 25-PR stack of 11 Nov (#6204 through #6228) only #6204, based on main, ran the CI gate (26 runs). The other 24 ran nothing except Docker cache, which triggers on any PR that touches `packages/**` or `apps/admin/package.json`.
- Source: #6204
