# A recorded step sets its clock before it seeds

- Lesson: Give every recorded step its own test. Set that step's clock, then seed, then act. Restore `process.env` at the start of the test and again after any step that changes it. Prove it by running the step alone (`jest --testNamePattern <name>$`).
- Why: A step buried in a group test cannot be selected, and a clock set once for the file makes a later step's timestamps depend on which steps ran first. A `NODE_ENV` left on `production` turns the next compensating registration into a 503. The registration recordings failed review on both until each step owned its clock and its environment.
- Source: #6403
