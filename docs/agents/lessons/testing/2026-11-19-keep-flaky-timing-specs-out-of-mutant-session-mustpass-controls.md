# Keep specs with known timing flakes out of mutant session mustPass controls

- Lesson: Exclude specs with known timing flakes from a mutant session `mustPass` control, run them as a separate control, and check every reported kill against the flake signature.
- Why: A timing flake aborted the `#6800` MongoDB session control and `M6`'s only MongoDB "kill" was the same flake; a mutant that cannot reach a test is not killed by it.
- Source: #6800 (6800-61d7358)
