# Write some mutants from the rules, not from the tests

- Lesson: After the mutants that follow the tests, write a batch from the rules the guide states, without looking at the tests. A survivor is either a rule with no test or a clause another clause already covers: add the test, or remove the clause.
- Why: The builder's 437 mutants were all killed, and 13 of the reviewer's 122 from the rules survived. Four were rules the guide stated and no test would have noticed losing, such as a line that belongs to no hunk and the blob of an added file.
- Source: the CI reviewer v2 build, the successor of #6969: review round 1 of 25 Nov 2026 (Mythos on 3e5aaa4470), finding L1
