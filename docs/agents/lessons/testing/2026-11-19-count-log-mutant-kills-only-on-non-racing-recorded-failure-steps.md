# Count log-mutant kills in recorded failure steps only where no sibling read races

- Lesson: Count log-mutant kills in recorded 500 failure steps only on steps free of concurrent sibling-read races.
- Why: A log written by a sibling read after an injected rejection can land after the 500 response is captured; in `#6804`, LA-i log mutants failed 32 to 34 recorded steps across two sweeps, with the difference always being steps 49 and 50.
- Source: #6804 (6804-ef1ec6c)
