# Drop the command log in every replay helper, and prove it with a control on a suite of each

- Lesson: A commands-dropped replay must drop `effects.commands` in every replay helper (`recorded-service-call.ts` and `recorded-response.ts`); prove it with a projection-only control on a suite of each.
- Why: On #6896 the involve-admin suite failed the control until the drop was added to `recorded-response.ts`.
- Source: #6896 (`notes/reviews/6896-378549a-firstpass.md`)
