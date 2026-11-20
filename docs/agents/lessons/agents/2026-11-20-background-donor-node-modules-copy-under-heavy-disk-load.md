# Run donor node_modules cp -c -R with longer timeout or in background under disk load

- Lesson: When other jobs are loading the disk, run `cp -c -R` of the donor `node_modules` in the background (or with a 600,000 ms timeout) and wait for completion rather than letting a 300 s default cut it off.
- Why: On #6817, copying donor `node_modules` took 23 s idle but over 5 minutes beside a running sweep, hitting the 300 s default and leaving the tree half built.
- Source: #6817 (6817-dd462ee-firstpass)
