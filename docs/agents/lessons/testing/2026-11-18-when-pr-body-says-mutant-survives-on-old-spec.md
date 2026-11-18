# When a PR body says a mutant "survives on the old spec files"

- Lesson: When a PR body says a mutant "survives on the old spec files", run it against every old spec file the body names and quote the count of tests that ran; a count taken from two of the five files made O01 look alive.
- Why: #6753's body says O01 survives "(67 of 67)" and counts 8 survivors on "the five spec files of c01e018", but the old service spec kills O01 (1 failed of 108).
- Source: #6753 ([6753-ce64683])
