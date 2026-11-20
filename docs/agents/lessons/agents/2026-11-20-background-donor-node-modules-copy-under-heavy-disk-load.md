# Run donor node_modules cp -c -R with longer timeout or in background under disk load

- Lesson: When other jobs are loading the disk, run `cp -c -R` of the donor `node_modules` with `run_in_background` (or `timeout 600000`).
- Why: On #6817, the clone took 23 s idle and over 5 minutes beside a running sweep; the Bash tool moved the clone to the background at its 300 s default and the tree looked half built.
- Source: #6817 (6817-dd462ee-firstpass)
