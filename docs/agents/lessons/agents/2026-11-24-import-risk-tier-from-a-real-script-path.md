# Import scripts/risk-tier.mjs from a real script path, never node -e

- Lesson: Invoke or import `scripts/risk-tier.mjs` from a real script file path or CLI invocation rather than `node --input-type=module -e`.
- Why: Evaluating inline code via `node --input-type=module -e` leaves `process.argv[1]` undefined, causing `pathToFileURL(process.argv[1])` at `scripts/risk-tier.mjs:413` to throw.
- Source: #6986 (`notes/reviews/6986-fcf6337-firstpass.md`)
