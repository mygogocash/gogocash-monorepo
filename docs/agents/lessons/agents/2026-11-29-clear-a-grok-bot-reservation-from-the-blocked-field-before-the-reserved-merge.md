# Clear a Grok Bot reservation from the row's blocked field before the reserved PR's merge

- Lesson: A Grok Bot reservation lives in the row's blocked field, which `merge-run.sh` reads as a hold: clear it right before the merge of the reserved row's PR.
- Why: #7128's merge run stopped once on it (28 Nov).
- Source: #7128 (`notes/lessons-inbox.md`)
