# Keep scratch old services outside apps/api/src during lint-model-injection mutants

- Lesson: Store scratch copies of an old service outside `apps/api/src`, or delete them before running `lint-model-injection` mutants.
- Why: On `#6665`, a scratch `support-inbox-notes.service.old.ts` containing `@InjectModel(` made the linter fail unconditionally on mutants `M33`, `M37`, and `M38` until moved out and rerun.
- Source: #6665
