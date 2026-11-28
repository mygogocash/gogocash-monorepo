# api-route-inventory.spec.ts resolves AppModule provider dependencies in PR CI

- Lesson: Expect `src/audit/api-route-inventory.spec.ts` in PR CI to fail if a provider is dropped from any module imported by `AppModule`, regardless of narrower comments in `saved.module.spec`.
- Why: On `#6908`, mutants `X2b` and `D1` failed PR CI via `api-route-inventory.spec.ts` because it boots and resolves `AppModule` provider dependencies.
- Source: #6908 (`notes/reviews/6908-430caf2.md`)
