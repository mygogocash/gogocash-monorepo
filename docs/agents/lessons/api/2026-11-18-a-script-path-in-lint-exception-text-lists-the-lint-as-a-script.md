# A script path in a lint exception's text makes the lint a listed script

- Lesson: Do not write a script's file path (`apps/api/scripts/<name>.ts`) into a `why` of `scripts/lint-model-injection.mjs`, or anywhere else in a file under `scripts/`. Name the script in words. Run `npm test -w gogocash-api -- --no-cache src/audit` after any edit to the lint list.
- Why: The script inventory scan reads a file that names a listed script as a file that runs it. When #6401 Part 10a named the kept legacy manifest resolver by its path in the two `#6423` exceptions, the lint and its test file joined the scan as a writing script, and `src/audit/script-inventory.spec.ts` failed 2 of 503 ("the committed list has every script the scan finds" and "no script proposed for retirement ... has gained a caller"). The lint's own tests and `lint:ci` stayed green.
- Source: #6401 (Part 10a, `scripts/lint-model-injection.mjs`, `apps/api/src/audit/script-inventory.spec.ts`)
