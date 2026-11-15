# A scan whose first match matters sorts its files

- Lesson: When a repository scan gives an exception (or anything else) to the first file that matches, sort the file list (`listFiles(dir).sort()`). Then name test fixtures so that the file the mutant would wrongly pick is scanned first, for example `a-other.service.ts` before `ad-double-reversal.ts`. Add one more case whose answer does not depend on the order at all: an exception in a file with nothing to excuse, next to two other files that need it.
- Why: `fs.readdirSync` returns names sorted on APFS, but in the order of a hash on Linux file systems such as ext4, and directories recurse before their sibling files. In #6567 the exception's own file happened to be scanned first, so a mutant that let an exception excuse a code anywhere in its module survived, and the result also depended on the machine.
- Source: #6557 Q2 review (`scripts/lint-model-injection.mjs`, `scripts/lint-model-injection.test.mjs`), follow-up to #6567
