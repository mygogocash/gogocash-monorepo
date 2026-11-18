# Fix a carried review finding at the sites and tests it named

- Lesson: When a brief says a Part must fix an earlier review's findings, fix each finding first at the exact sites and tests it names, and rerun that review's own mutants against those tests. Only then apply its pattern to the Part's new code. A pattern applied only to the new sites leaves the named ones open, and the PR text then claims a fix the named tests do not show.
- Why: #6784 (#6462 Part 5) applied #6773's L-2 (a write refused inside its run) and L-3 (a barrier at the pending read) to its seven new sites and its new races, but not to the quarantine and release sites and race tests #6773 named. Its review found MX3 and MX4 (the write failure swallowed inside the run) surviving every Part spec, and MX5 and MX6 (a lost attempt) failing the unchanged race tests in only 6 and 4 of 7 runs, and rated it Medium (M-1).
- Source: #6784 (fix round 1)
