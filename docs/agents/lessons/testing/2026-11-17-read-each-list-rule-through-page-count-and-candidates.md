# Read each list rule through the page, the count and the candidate read together

- Lesson: When a port serves a list from one query, its page, its count and any narrow candidate read send one filter. Write the contract's rule tests through one helper that reads all three and asserts they hold the same ids. Then a decoy and a branch row for a rule kill the mutant that drops the rule in any of the three, and a count that disagrees with its page fails by name.
- Why: #6463 Part 10's `findAll` counts after it has paged, ranked and presented, and the dedupe reads its candidates before the page. A helper `holds(query)` runs `findPage`, `countMatching` and `findMarketDedupeCandidates` for each rule test. Mutants that made only the count ignore the excluded ids, or only the candidates ignore the search, failed named tests, and no rule needed a second copy of its decoys.
- Source: #6463 Part 10
