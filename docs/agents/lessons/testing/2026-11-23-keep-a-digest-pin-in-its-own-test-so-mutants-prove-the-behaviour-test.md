# Keep a digest pin in its own test, so mutants still prove the behaviour test

- Lesson: When a test pins a block of text by its hash and also checks how that text behaves, put the hash in a separate named test. Then read the mutant table per test: each behaviour mutant must turn the behaviour test red, not only the hash test.
- Why: A hash goes red on any edit. In one shared test it fails first and hides every other assertion, so all mutants look killed even when the behaviour assertions check nothing.
- Source: #6969 (round 3 mutant run), 23 Nov 2026
