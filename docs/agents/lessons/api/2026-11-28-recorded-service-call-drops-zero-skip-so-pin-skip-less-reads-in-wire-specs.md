# recorded-service-call drops zero skip, so pin skip-less reads routed through paged methods in wire specs

- Lesson: Compare skip-less reads routed through a paged `.skip(0)` method in the wire spec rather than relying on `recorded-service-call` alone.
- Why: `.skip(0)` is sent on the MongoDB wire, yet `recorded-service-call` drops a zero skip (`#6908` coverage read `P1`), hiding the wire change.
- Source: #6908 (`notes/reviews/6908-430caf2.md`)
