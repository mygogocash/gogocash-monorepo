# Test whole-tree checks on the merge result before merging

- Lesson: Before merging a PR whose new test scans the whole `apps/api` tree (such as the `mongo-specs` planner check), run its test file on `git merge-tree --write-tree origin/main <head>` extracted into a scratch folder, or give it an update round onto current `main`.
- Why: On #6871, PR CI ran green before #6874 added four `useIdentityApp` specs, so path-overlap checks and PR CI missed the conflict and `main` turned red until #6959 fixed forward.
- Source: #6871, #6874, #6959 (coordinator inbox, `notes/main-red-2026-11-23-0836.md`)
