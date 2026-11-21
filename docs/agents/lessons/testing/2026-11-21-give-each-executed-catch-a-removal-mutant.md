# Give each executed catch a removal mutant

- Lesson: List every catch handler a spec set executes with a Babel coverage run plus an AST walk of `CatchClause` nodes whose body statements ran, and give each a removal mutant.
- Why: On #6843 the PR's table named 10 of the 19 handlers the five specs execute; a table built from the moved files misses handlers in shared adapters the path runs.
- Source: #6843 (catch handlers), 21 Nov 2026
