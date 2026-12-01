# Pin hydrated port reads with legacy rows

- Lesson: Seed raw rows with missing defaulted fields and values that need casting. Compare the full hydrated result on both contract legs, including projected reads.
- Why: A raw read can pass fixtures that already match the schema. Account erasure can lose a queued login when a stored string reaches the service without being cast to an array.
- Source: #7330.
