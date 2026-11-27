# Probe cross-folder specs importing non-spec helpers that read local fixtures

- Lesson: A planner rule that restricts local reads under a reader's folder to the same module folder misses specs in other folders that import that helper; audit by listing non-spec helpers using `join(__dirname, ...)` and the specs importing them.
- Why: In #6871, `resend-webhook.test-support.ts` reads its own `__fixtures__` while a spec in `src/email` imports the module.
- Source: #6871 (6871-7194c5e-r2.md), 23 Nov 2026
