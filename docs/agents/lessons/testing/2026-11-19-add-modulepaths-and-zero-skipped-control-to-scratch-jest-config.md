# Add modulePaths and a zero-skipped control to scratch Jest mutant configs

- Lesson: When swapping files through a scratch Jest config in a mutant harness, set `modulePaths` to the repo `node_modules` and require an unmutated baseline control that passes all N tests with 0 skipped.
- Why: Missing `@nestjs/common` imports or skipped MongoDB suites otherwise report zero test failures and masquerade as kills or passes.
- Source: #6798 (6798-06b7836-firstpass)
