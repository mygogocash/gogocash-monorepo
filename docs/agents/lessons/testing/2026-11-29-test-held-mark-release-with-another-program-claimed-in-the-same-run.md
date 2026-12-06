# Test held-mark release with another program claimed in the same run

- Lesson: Exercise release separately from claim. Store another program with the same held currency change and mark timestamp before the target. Test each half of the currency pair with its own same-time release attempt.
- Why: A single run can claim multiple programs at the same instant. A release that drops the program ID can clear another program's mark, and one that drops a currency predicate can clear a different change's mark. Both passed the shared contract on MongoDB and the stand-in until those rows were present.
- Source: #6896, fix round 2 (M1)
