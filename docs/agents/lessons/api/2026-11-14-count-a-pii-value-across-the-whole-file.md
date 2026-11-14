# Prove a PII scrub by counting the value across the whole file

- Lesson: When a plan names the line that holds a real member id or email, load that value from `git show <ref>:<path>` into a shell variable, count the lines holding it across the whole file before and after (print counts and paths only, never the value) and stop only at zero; the same value also hides in env-var defaults, fixtures and sample output.
- Why: In #3935 Part 1 the plan named the usage comment of `apps/api/scripts/audit-user-cashback-963.mjs`, but the same id and email were also hard-coded as the script's `USER_ID` and `EMAIL` defaults, so editing only the named line would have left both values in the file while the PR claimed none remained.
- Source: #3935 (Part 1)
