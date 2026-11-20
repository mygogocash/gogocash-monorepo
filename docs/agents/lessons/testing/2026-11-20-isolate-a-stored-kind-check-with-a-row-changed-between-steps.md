# Isolate a check on a stored row's kind with a row changed between steps

- Lesson: When a service refuses a stored run or preview of another kind (`existing.operation !== spec.operation` and `preview.kind !== kind` in `AdminMoneyOperationsService`), a step that sends one route's request id or preview token to another route also differs in params, so the params check refuses first and a mutant that drops the kind check survives. Make the stored row through the route, change only its kind between steps (the `between` option of the money-operations spec), or insert a row with the request's exact params and another kind, and record the refusal.
- Why: #6405 Part 1: mutants MO34, MO35 and G01 survived every step whose stored row a route made, and died only on steps 103b, 113b and 243b, whose stored row differs from the request in its kind alone.
- Source: #6405 Part 1
