# Ensure every Lesson path named in a PR body exists in that PR diff

- Lesson: Verify that every lesson file path cited in a PR body actually ships in that PR's own diff, because `npm run check:lessons:strict` validates only existing files.
- Why: PR #6895's body named a lesson file that actually shipped in the stacked PR #6896, leaving the path missing on #6895.
- Source: #6895 (6895-796270f.md), 23 Nov 2026
