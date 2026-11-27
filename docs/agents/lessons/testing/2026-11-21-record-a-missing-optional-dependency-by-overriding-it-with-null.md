# Record a missing @Optional() dependency by overriding its provider with null

- Lesson: To record what a controller does without an `@Optional()` dependency while booting its real module, override that provider with `null` (`overrideProvider(X).useValue(null)`; the admin slice's `providers: [[X, null]]`). Nest injects the null, the `if (!this.x)` branches run, and the module file stays as it is, so a later Part that rewires the module replays the recording unedited. A test-only module that leaves the provider out would have to be rewired by that Part.
- Why: `AdminActivityModule` always imports the scope module, so the controller's no-scope branches (the list reads as head office, the export answers 403) could not be reached otherwise. #6402 Part 2 records them in `admin-activity-without-scope.recorded.mongo.spec.ts`.
- Source: #6402 Part 2
