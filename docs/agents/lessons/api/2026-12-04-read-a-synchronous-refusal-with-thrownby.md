# Read a synchronous refusal with thrownBy

- Lesson: To check the error a guard throws synchronously, read it with `thrownBy(() => call())` from `src/test-support/thrown-by.ts` and assert on the result. Never put a test's only `expect` inside a `catch`: when the call returns instead of throwing, such a test passes with no assertion run. `thrownBy` fails when the call returns, and says so when it returns a promise, so a refusal that became asynchronous fails the test too.
- Why: `phone-change-proof.spec.ts` checked the 429 status only inside `catch`: when that call returned instead of throwing, the test passed without checking any status. oxlint's `no-floating-promises` flagged the bare `canActivate` call, because the guards are typed `boolean | Promise<boolean>`. Seven such try/catch reads in five specs moved to `thrownBy`.
- Source: #7420 (Part 5b, area 2)
