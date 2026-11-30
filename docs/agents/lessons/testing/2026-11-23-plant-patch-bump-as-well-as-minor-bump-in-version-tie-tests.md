# Plant both a patch bump and a minor bump in version-tie tests

- Lesson: A version-tie test must plant a patch-level bump in addition to a minor-level bump so a guard comparing only `major.minor` cannot survive.
- Why: In #6845 re-check 3, the pin test planted only `2.73.0`, letting mutant R6 (comparing `major.minor`) pass.
- Source: #6845 (6845-69ecc06-r4.md), 23 Nov 2026
