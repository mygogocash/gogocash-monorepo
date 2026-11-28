# Verify a final Part adds its MODULES_BEHIND_THE_LAYER entry with a re-injection probe

- Lesson: When `main` comments or earlier Part bodies say a Part registers the folder behind the layer, verify its diff adds the `MODULES_BEHIND_THE_LAYER` entry and named exceptions, and prove coverage with an in-place listing probe plus an `@InjectModel` re-injection mutant.
- Why: On `#7126` (`#6402` Part 39), moving the folder's last calls without adding the `MODULES_BEHIND_THE_LAYER` entry left re-injected `@InjectModel` passing `lint:ci` and all 17 CI-run suites.
- Source: #7126 (`notes/reviews/7126-c1a5019.md`)
