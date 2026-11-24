# Measure a path rule on real file lists before promising its share

- Lesson: Before a rule that turns pull requests away by path is agreed, run it over the file lists of a real day of pull requests and report the count with the numbers of the pull requests.
- Why: The narrow recorded-suites rule was expected to leave move-only migration pull requests eligible. On the 33 pull requests of 23 Nov, four move-only ones (#6944, #6945, #6960, #6975) each change one or two recorded specs, so the rule turns them away too. Only the count showed it.
- Source: the CI reviewer v2 build of 24 Nov 2026, the successor of #6969 (slice 3, decision 1)
