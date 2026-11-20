# Grep sibling apps for parity tests before reviewing an apps/api-only PR

- Lesson: Before reviewing a PR editing `apps/api`, grep `apps/admin` and sibling apps for the edited file paths, and replay any parity test's string assertions with a small script when CI skips non-API jobs.
- Why: On #6828, `adminV2MembersQuest.contract-parity.test.ts` reads `admin-gogopass.service.ts` as text while `admin · tests` was `SKIPPED` on the API-only diff.
- Source: #6828 (6828-ea54168-firstpass)
