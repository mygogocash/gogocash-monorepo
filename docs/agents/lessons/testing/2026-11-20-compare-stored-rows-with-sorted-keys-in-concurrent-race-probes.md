# Compare stored rows with sorted keys in concurrent main-against-head race probes

- Lesson: In a main-against-head race probe, sort document keys before comparing stored rows, because `$set` adds fields in the order concurrent writes land.
- Why: On #6815, key-order differences across concurrent `$set` writes caused 12 false differences in a three-stamp race.
- Source: #6815 (6815-6f34642). See also [in-full-command-probe-compare-sent-commands-in-their](./2026-11-18-in-full-command-probe-compare-sent-commands-in-their.md).
