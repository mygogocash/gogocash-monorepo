# npm run --dry-run still executes the script, and BSD head -0 errors

- Lesson: Never pass `--dry-run` to `npm run <script>` expecting a no-op, never rely on BSD `head -0` to print nothing, and never leave probe lines inside a check script.
- Why: On npm 11.20.0, `npm run typecheck --dry-run | head -0` still ran a typecheck while `head -0` errored (`#6906` re-check).
- Source: #6906 (`notes/reviews/6906-e11cf93.md`)
