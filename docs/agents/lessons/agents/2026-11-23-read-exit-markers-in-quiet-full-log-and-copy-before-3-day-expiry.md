# Read phase exit markers from quiet full log and copy it before 3-day deletion

- Lesson: `quiet` prints only summary lines, so a phase script's own marker line (`PHASE2_EXIT=0`) never reaches the launch log. Read the marker from `quiet`'s named full log and copy that log beside the launch log because `quiet` deletes logs after 3 days.
- Why: In #6846 fix round 3, a check grepping the launch log for `PHASE2_EXIT=0` failed on a clean run because `quiet` suppressed it.
- Source: #6846 (coordinator inbox), 21 Nov 2026
