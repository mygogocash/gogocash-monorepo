# Mutate an unmoved session-to-token bridge to null and pin live tokens

- Lesson: When a Part keeps a session-to-token bridge (`mongoTokenFor`) for a transaction it has not moved yet, mutate the bridge to return `null` and pin that its calls reach the adapter with a live token via a real-MongoDB spy or command-log `autocommit`.
- Why: On #6964, mutant R1 (`commitToken -> null`) passed all 370 tests; only the non-CI step-4 probe caught the two commit-path reads leaving the transaction.
- Source: #6964 (`notes/reviews/6964-5c962a8.md`)
