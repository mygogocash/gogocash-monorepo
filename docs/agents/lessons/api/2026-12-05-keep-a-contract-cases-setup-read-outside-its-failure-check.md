# Keep a contract case's setup read outside its failure check

- Lesson: In a port contract case that expects a rejection (`failureOf(() => ...)`), make the setup reads (the read that hands the method its input) before `failureOf`, never inside its callback. A setup read inside it turns a throwing stub's error into the expected rejection, so the case passes on RED for the wrong reason, and later it passes for any adapter whose read throws.
- Why: #6405 Part Q1b, PR B. On the RED run against the throwing adapter, "countWrongAttempt › refuses a stored code the store's checks fail" passed, because `failureOf(async () => h.port().countWrongAttempt(await readCode()))` caught the stub's error from `findCode`. Moving `readCode()` before `failureOf` made the case fail on RED, as every other port case did.
- Source: #6405 Part Q1b, PR B
