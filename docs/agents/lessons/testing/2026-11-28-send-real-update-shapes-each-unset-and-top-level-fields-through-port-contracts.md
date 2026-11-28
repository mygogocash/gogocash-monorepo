# Send the service's real update document shapes through the port contract

- Lesson: Send every real update document shape the service produces—including `$addToSet` with `$each`, top-level fields beside `$unset`, and `$unset` of a missing field—through the port contract.
- Why: `#6926`'s stand-in stored `{ $each: [...] }` as a single array element and dropped top-level fields beside `$unset`, and neither shape had been tested in the contract.
- Source: #6926 (`notes/reviews/6926-5300523.md`)
