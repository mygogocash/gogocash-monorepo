# Verify userContentEdits and id definitions when trimming a PR body near 65,536 chars

- Lesson: When trimming a PR body near GitHub's 65,536-character cap by replacing a collapsed table with a link to edit history, verify via GraphQL `userContentEdits` that an earlier revision holds every row and state where any remaining referenced mutant IDs are defined.
- Why: In #6846 fix round 3, a pre-push review found dangling decoy mutant IDs and a "lesson below" pointer left behind after trimming the table.
- Source: #6846 (coordinator inbox), 21 Nov 2026
