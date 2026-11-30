# Turn rejected positive seeds into assertion failures

- Lesson: For a positive schema test used in mutation evidence, catch the insert's SQLSTATE and assert it is absent before reading the row back.
- Why: A #7228 sort-order mutant raised an uncaught `22P02`, so the failure did not reach the behavior assertion.
- Source: #7228
