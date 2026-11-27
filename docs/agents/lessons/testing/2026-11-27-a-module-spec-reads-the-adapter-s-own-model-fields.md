# A module spec that guards @InjectModel tokens reads the adapter's own fields

- Lesson: To prove an adapter's `@InjectModel` tokens are not crossed, register one distinct stub per model and read each one back from the adapter's own field (`adapter.termsAcceptanceModel`), as `ops-alert.module.spec.ts` does. Reading `moduleRef.get(getModelToken(...))` proves nothing: the testing module answers the stub registered for that token whatever the decorators ask for.
- Why: #6925's registration module spec read each token back from the testing module and passed with the TermsAcceptance and TermsDecision tokens swapped (mutant X1). Only the DI-wired e2e, which runs nightly, failed. In production the swap would write acceptances into `terms_decisions`.
- Source: #6925
