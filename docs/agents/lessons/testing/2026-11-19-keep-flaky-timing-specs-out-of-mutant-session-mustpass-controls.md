# Keep specs with known timing flakes out of mutant session mustPass controls

- Lesson: Exclude specs with known timing flakes from a mutant session `mustPass` control, run them as a separate control, and check every reported kill against the flake signature.
- Why: A timing flake aborted the `#6800` MongoDB session control and produced a false kill on `M6` even though `M6` could not reach that test.
- Source: #6800 (6800-61d7358)
