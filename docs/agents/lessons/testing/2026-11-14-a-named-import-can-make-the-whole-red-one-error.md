# A named import can make the whole red one error

- Lesson: For a red run that proves the behavior, copy scripts/ plus apps/app/eas.json to a scratch directory outside the worktree, append only the missing export to the old validator, and run there. The worktree stays clean.
- Why: On 14 Nov 2026 an ESM named import of resolveBuildProfileEnv, which the old validator lacks, made node --test report tests 1, fail 1 (SyntaxError at link) and no test body ran. The copy run was 29 tests, 24 pass, 5 fail, all Missing expected exception.
- Source: #6305
