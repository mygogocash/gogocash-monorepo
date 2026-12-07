# Release and join the paused run when the winner of a forced race fails

- Lesson: A forced-conflict test that parks a losing run on a barrier wraps everything after the park in `try`/`finally`: the `finally` opens the barrier and awaits the loser (swallowing its own rejection), so the winner's or an assertion's failure is the one reported and no run is left paused inside its transaction when teardown drops the database.
- Why: On #8032 the barrier was opened only after the winner's assertion, so a failing winner threw first and left the loser waiting forever, with unfinished work running into `afterAll`.
- Source: #8032 fix round 2
