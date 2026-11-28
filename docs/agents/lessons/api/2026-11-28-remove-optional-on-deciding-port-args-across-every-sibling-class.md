# Remove @Optional() from deciding port parameters on every sibling class and test re-provision

- Lesson: When removing `@Optional()` from branch-deciding port parameters in a constructor with a positional fallback, update every sibling class (such as scanners as well as services) and probe a module that imports the owner module and re-provides the class.
- Why: On `#6929`'s re-check, `QuestProvisionalScoreService` was fixed while the point-gap scanner still kept `@Optional()` on every parameter; when imported and re-provided, it read the exported service as its lease model and returned with no store call.
- Source: #6929 (`notes/reviews/6929-e41f6ea.md`)
