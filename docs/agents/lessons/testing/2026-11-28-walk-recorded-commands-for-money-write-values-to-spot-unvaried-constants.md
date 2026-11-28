# Walk recorded effects.commands for money-write values to spot unvaried constants

- Lesson: Walk every recording's `effects.commands` for the values a money write stores; if every recorded step writes the same constant, that field is unpinned against hardcoding.
- Why: On `#6896`, all 22 `cap_currency` writes in PR A's 75 recordings stored `"THB"`, so hardcoding `"THB"` survived every test.
- Source: #6896 (`notes/reviews/6896-8aaf7d5.md`)
