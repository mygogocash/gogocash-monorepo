# Dry-run mutant anchors for count 1 using function signatures and whole calls

- Lesson: Dry-run every mutant anchor and verify match count equals 1 before running any job: include the enclosing function signature or whole call/options object and scope to the method region so doc comments or repeated helpers never cause double matches.
- Why: In #6873 (`admin.service.ts` `$lookup`), #6874 (`admin-role.service.ts` `.findOne`), and #6883 (adapter doc comments), bare anchors matched twice and either mutated another method or were skipped.
- Source: #6873, #6874, #6883 (6873-ec343af.md, 6874-d0a2ca1.md, 6883-4f729bc.md), 23 Nov 2026
