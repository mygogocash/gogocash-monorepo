# Evaluate the adapter's filter in fake stand-ins instead of hardcoding domain filters

- Lesson: Have fake stand-ins evaluate the filter the adapter sends rather than applying hardcoded domain filters inside the fake.
- Why: A fake that applies its own filter lets a dropped filter pass in CI — on `#6897`, `involve-mint-quota.port.contract.fake.spec.ts:12` hardcoded the Xtra exclusion, leaving 10 of 12 quota adapter mutants without a CI-run killer.
- Source: #6897 (`notes/reviews/6897-edb9119.md`)
