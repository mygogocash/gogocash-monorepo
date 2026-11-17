# A transaction guard needs a backstop

- Lesson: A guard that matches statement text always misses a form (tagged templates, comments, multi-statement strings, nested transactions). Back it with a check of the transaction's own state, such as now() before and after, so a bypass ends in a rejected run.
- Why: In #6621, five forms passed the text guard and committed partial writes.
- Source: #6408 N1 (from #6621's re-check)
