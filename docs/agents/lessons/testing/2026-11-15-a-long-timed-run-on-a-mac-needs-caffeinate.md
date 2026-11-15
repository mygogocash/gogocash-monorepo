# A long timed run on a Mac needs caffeinate, or an idle sleep shows up as a gap in the numbers

- Lesson: Hold a Mac awake for the whole of any long local run that times something (`caffeinate -is -w <pid>`, or inside the run script `caffeinate -is -w "$$" &`), and when a run shows a stall with no cause on the server, read `pmset -g log` for "Entering Sleep state" before blaming the service. A Mac on mains power still goes into idle sleep while background processes run.
- Why: In the S0.3 restart test the writer's commits stopped for 43.9 s with no Neon operation in that window. The Mac's power log showed an idle sleep of 32 s starting two seconds before the stall, and the restarter's timer fired 21.8 s late in the same window. In the second run, held awake, the longest gap was 2.2 s.
- Source: #6342 (`spikes/neon-restart-test/run.sh`, `spikes/neon-restart-test/RESULTS.md`)
