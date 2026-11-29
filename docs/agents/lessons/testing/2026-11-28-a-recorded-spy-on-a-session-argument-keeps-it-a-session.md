# A recorded spy that writes through a method's session argument keeps that argument a session

- Lesson: Before a move hands a session-taking method the run's token (`TransactionPort.run`), look for recorded steps that spy on that method and write through its argument (`collection.updateOne(filter, update, { session })`). A token in that place is refused by the raw driver, so the step's commands and rows change, and the recorded spec may not be edited beyond constructor wiring. Keep handing the method `mongoSessionOf(tx)` under a named lint exception that names the step, until the method takes the token in its own Part.
- Why: #6968's step 51 spies on `QuestProvisionalScoreService.applyPreparedInSession` and steals the job's lease inside the transaction through the session it was given. #6403 Part 5 moved the worker's drain onto `TransactionPort.run` and kept that hand-over as the worker's one named exception; all 32 of #6968's steps replay unedited.
- Source: #6403 (Part 5, PR B)
