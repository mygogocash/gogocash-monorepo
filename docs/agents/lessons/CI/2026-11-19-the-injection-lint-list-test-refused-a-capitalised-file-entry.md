# The injection lint's list test refused a capitalised file entry that the lint itself accepts

- Lesson: Before listing one source file in `MODULES_BEHIND_THE_LAYER` (`scripts/lint-model-injection.mjs`), run `node --test scripts/lint-model-injection.test.mjs` as well as the lint. Its "the repository passes with its own list" test checked each entry against a path pattern whose file part allowed only lowercase names, while the lint accepted `point/tasksService.ts` (`ok (35 module(s) behind the layer)`). Widen only the file part to allow capitals, keep folders lowercase, and pin the traversal and absolute cases (`point/../tasksService.ts`, `/admin/scope`).
- Why: In #6403 Part 2b-2 the Plan listed `point/tasksService.ts` alone (a legacy camelCase file); the lint passed, and only its own unit test failed (133 of 134).
- Source: #6817 (#6403 Part 2b-2: `scripts/lint-model-injection.test.mjs`)
