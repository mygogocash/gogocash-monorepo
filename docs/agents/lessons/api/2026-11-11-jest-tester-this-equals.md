# Jest equality testers already receive equals as this.equals

- Lesson: A Jest `addEqualityTesters` function is called with `this.equals`. Use that instead of importing `equals` from `@jest/expect-utils`. That package is transitive through `jest` and is not a workspace dependency. Knip reports it as an unlisted dependency, and the pre-push hook fails the push on that report. Do not add the package, and do not change the lockfile, to silence that report.
- Why: The sanitizeFilter follow-up needs the tester so `toEqual` ignores the enumerable `mongoose.trusted` symbol. The first version imported `@jest/expect-utils` directly. Pre-push knip rejected the push. `this.equals` is the same function Jest binds in `@jest/expect-utils` `eq`.
- Source: follow-up to #6147
