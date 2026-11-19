# Count log-mutant kills in recorded failure steps only where no sibling read races

- Lesson: Count log-mutant kills in recorded 500 failure steps only on steps free of concurrent sibling-read races.
- Why: A log written by a sibling read after an injected rejection can land after the 500 response is captured, causing `#6804` LA-i log mutants to vary between 32 and 34 failures across steps 49 and 50.
- Source: #6804 (6804-ef1ec6c)
