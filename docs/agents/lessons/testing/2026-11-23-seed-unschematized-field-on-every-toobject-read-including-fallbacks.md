# Seed an unschematized field in every toObject() exact-row contract test including fallbacks

- Lesson: When a port returns rows via `toObject()`, seed a stored field that the Mongoose schema omits in every read's exact-row contract test, including legacy or fallback reads.
- Why: In #6868, the legacy read's exact-row behavior was unpinned, so a mutant dropping a stored `target` passed all 1,000 PR tests until a reviewer probe on `main` caught it.
- Source: #6868 (6868-738f356.md), 23 Nov 2026
