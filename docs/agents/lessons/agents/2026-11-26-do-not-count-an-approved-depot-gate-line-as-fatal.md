# Do not count an approved .depot gate line as fatal

- Lesson: After the founder-lock gate has approved a pull request, do not treat a `FAIL .depot/...` line as a second fatal. Those single-path lines are already the approved set.
- Why: #7008's merge session stopped at gate rc=1 because `merge-run.sh` counted `.depot` lines as fatal after `GATECODE_GO` and `GATECODE_ALLOWED`. Those lines are now excluded from that count.
- Source: #7008 (`notes/lessons-inbox.md`)
