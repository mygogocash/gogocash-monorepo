# Call one port method per model in a module wiring spec

- Lesson: A wiring spec that gives each `@InjectModel` token its own labelled stub must call one port method per model and compare which label answered each call. Checking two models leaves the other tokens free to cross, and PR CI runs no MongoDB spec that would catch it.
- Why: On #6891 mutant R5 (the detection and activation tokens swapped in the adapter's constructor) passed every spec that PR CI runs, because the module spec reached only the merchant and offer stubs.
- Source: #6891 fix round 2
