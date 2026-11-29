# Grep for consumers of a move Part's new port before judging its contract

- Lesson: Before grading a move Part's port contract, grep the codebase for consumers injecting the new port token.
- Why: On `#6896`, `AffiliateCataloguePort` was provided in `AffiliateModule` and injected nowhere, so crossed model tokens and a removed provider still passed every spec.
- Source: #6896 (`notes/reviews/6896-8aaf7d5.md`)
